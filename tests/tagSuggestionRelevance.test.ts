import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../server/store";
import { VectorStore } from "../server/meaning";
import { TagSuggestionWorker, type ClusterName } from "../server/tagSuggestions";
import { normalize, quantize } from "../shared/meaning";
import { diffFields, materialize, type Kind } from "../shared/sync";
import { allPages, newPage, type PageRecord } from "../shared/tagPages";
import {
  analyzeTags, confirmedTags, hasTopicDecisions, isCatchAllTag, isManualTag, isSuggestedPage,
  isUntagged, makeCluster, pendingTags, planSuggestions, type SuggestionItem,
} from "../shared/tagSuggestions";

// A common component makes unrelated notes fairly similar, as in the real vault.
const vec = (axis: number, common = 0.8) => normalize(Array.from({ length: 12 }, (_, i) =>
  i === 0 ? common : i === axis ? Math.sqrt(1 - common * common) : 0));
const note = (id: string, fields: Partial<SuggestionItem> = {}): SuggestionItem => ({ id, bookId: "book", text: "Passage " + id, ...fields });

const cleanup: (() => void)[] = [];
afterEach(() => { for (const fn of cleanup.splice(0).reverse()) fn(); });

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "vellum-tag-relevance-"));
  const store = new Store(dir);
  const vectors = new VectorStore(dir);
  cleanup.push(() => { store.close(); vectors.db.close(); rmSync(dir, { recursive: true, force: true }); });
  function add(item: SuggestionItem, vector: Float32Array) {
    store.apply([{ kind: "highlight", id: item.id, f: diffFields(undefined, item as never, 100) }]);
    vectors.put([{ id: item.id, h: "fake", v: quantize(vector) }]);
  }
  function put(kind: Kind, value: { id: string }) {
    store.apply([{ kind, id: value.id, f: diffFields(undefined, value as never, 100) }]);
  }
  function read<T>(kind: Kind, id: string): T {
    const row = store.all().find((r) => r.kind === kind && r.id === id)!;
    return materialize<T>(id, row.f);
  }
  function save(item: SuggestionItem) {
    const before = read<SuggestionItem>("highlight", item.id);
    store.apply([{ kind: "highlight", id: item.id, f: diffFields(before as never, item as never, Date.now() + 10) }]);
  }
  function worker(answer: ClusterName, seen?: string[][]) {
    const w = new TagSuggestionWorker(store, vectors, async (request) => {
      seen?.push(request.existing.map((e) => e.tag));
      return answer;
    });
    cleanup.push(() => w.stop());
    return w;
  }
  const pages = () => store.all().filter((r) => r.kind === "page").map((r) => materialize<PageRecord>(r.id, r.f));
  return { store, vectors, add, put, read, save, worker, pages };
}

function background() {
  const items: SuggestionItem[] = [];
  const vectors = new Map<string, Float32Array>();
  for (let axis = 1; axis <= 10; axis++) {
    for (let n = 0; n < 2; n++) {
      const id = "bg-" + axis + "-" + n;
      // Already handled topic: these notes only establish the vault's general similarity.
      items.push(note(id, { handledTagSuggestions: ["previous-topic"] }));
      vectors.set(id, vec(axis));
    }
  }
  return { items, vectors };
}

describe("personal and general-purpose tags", () => {
  it("recognizes simple variants without blocking specific topics", () => {
    for (const tag of ["#reels", "reel", "Reels", "instagram-reels", "TODO", "to-do", "to_dos", "todo-list", "done", "completed", "questions", "#idea1", "IDEA-1", "idea_1"]) {
      expect(isManualTag(tag), tag).toBe(true);
      expect(isUntagged(note("a", { tags: [tag] })), tag).toBe(true);
      expect(hasTopicDecisions(note("a", { handledTagSuggestions: [tag] })), tag).toBe(false);
    }
    for (const tag of ["general", "#Misc", "ideas", "notes", "life", "thoughts", "random-thoughts", "generalideas", "divers"]) {
      expect(isCatchAllTag(tag), tag).toBe(true);
    }
    for (const tag of ["general-relativity", "sleep", "mental-models", "idea2", "idea1-pricing", "realism", "life-cycle"]) {
      expect(isManualTag(tag) || isCatchAllTag(tag), tag).toBe(false);
    }
    expect(hasTopicDecisions(note("a", { handledTagSuggestions: ["reels", "sleep"] }))).toBe(true);
  });

  it("never matches personal working tags, and reopens highlights whose only dismissed suggestions were those tags", () => {
    const b = background();
    const items = [...b.items,
      note("r1", { note: "#reels" }),
      note("t1", { note: "#todo" }),
      note("m1", { note: "#sleep" }),
      note("m2", { note: "#sleep" }),
      note("cleared", { handledTagSuggestions: ["reels"] }),
      note("cleared2", { handledTagSuggestions: ["reel"] }),
      note("manual", { note: "#To_Do" }),
      note("dismissed", { handledTagSuggestions: ["cooking"] }),
    ];
    const vectors = new Map(b.vectors);
    for (const id of ["r1", "t1", "m1", "m2", "cleared", "cleared2", "manual", "dismissed"]) vectors.set(id, vec(1));
    const original = structuredClone(items);
    const plan = planSuggestions({ items, pages: [], vectors });
    for (const id of ["cleared", "cleared2", "manual", "r1", "t1"]) {
      expect(plan.assignments.get(id)?.map((s) => s.tag), id).toEqual(["sleep"]);
    }
    expect(plan.assignments.has("dismissed")).toBe(false);
    expect(items).toEqual(original);
  });

  it("hides forbidden pending suggestions and suggested pages, while keeping pages the reader used", () => {
    const item = note("a", { suggestedTags: [
      { tag: "reels", score: .9 }, { tag: "general", score: .9 }, { tag: "sleep", score: .8 },
    ] });
    expect(pendingTags(item).map((s) => s.tag)).toEqual(["sleep"]);
    const pages: PageRecord[] = [
      { ...newPage("todo", 1), suggestedTag: true },
      { ...newPage("ideas", 1), suggestedTag: true },
    ];
    const only = note("b", { note: "#reels", suggestedTags: [{ tag: "todo", score: .9 }, { tag: "ideas", score: .8 }] });
    const rows = allPages([item, only] as never, pages);
    expect(rows.map((r) => r.key).sort()).toEqual(["reels", "sleep"]);
    expect(rows.find((r) => r.key === "reels")?.notes).toBe(1);
    expect(isSuggestedPage("todo", [only], pages)).toBe(false);
    expect(isSuggestedPage("ideas", [only], pages)).toBe(false);
  });

  it.each([
    { name: "reels" },
    { name: "to-do" },
    { name: "general" },
    { name: "misc" },
    { name: "ideas" },
    { name: "idea1" },
    { name: "sleep", existing: "idea1" },
    { name: "notes" },
    { name: "life" },
    { name: "thoughts" },
    { name: "sleep", existing: "reels" },
  ] as ClusterName[])("creates no tag when the AI names a cluster $name / $existing", async (answer) => {
    const f = fixture();
    const manual = note("manual", { note: "Written by me #reels" });
    f.add(manual, vec(2));
    for (const id of ["x1", "x2", "x3"]) f.add(note(id, { handledTagSuggestions: ["reels"] }), vec(1));
    const seen: string[][] = [];
    const w = f.worker(answer, seen);
    await w.run();
    expect(seen.length).toBe(1);
    expect(seen[0]).not.toContain("reels");
    expect(f.pages()).toEqual([]);
    for (const id of ["x1", "x2", "x3"]) expect(f.read<SuggestionItem>("highlight", id).suggestedTags).toBeUndefined();
    expect(f.read<SuggestionItem>("highlight", "manual").note).toBe(manual.note);
    const seq = f.store.seq();
    await w.run();
    expect(seen.length).toBe(1);
    expect(f.store.seq()).toBe(seq);
  });

  it("withdraws pending idea1 suggestions through the worker and keeps the reader's typed idea1", async () => {
    const f = fixture();
    const b = background();
    b.items.forEach((item) => f.add(item, b.vectors.get(item.id)!));
    f.add(note("typed1", { note: "My own #idea1", tags: ["idea1"] }), vec(1));
    f.add(note("typed2", { note: "#idea1" }), vec(1));
    f.add(note("p1", { note: "First", suggestedTags: [{ tag: "idea1", score: .9 }] }), vec(11));
    f.add(note("p2", { note: "Second", suggestedTags: [{ tag: "idea1", score: .9 }, { tag: "sleep", score: .8 }] }), vec(10));
    f.add(note("candidate", { note: "#idea-1" }), vec(1));
    f.add(note("sleep1", { note: "#sleep" }), vec(10));
    f.add(note("sleep2", { note: "#sleep" }), vec(10));

    const w = f.worker({ name: null });
    await w.run();

    expect(f.read<SuggestionItem>("highlight", "p1").suggestedTags).toBeUndefined();
    expect(f.read<SuggestionItem>("highlight", "p2").suggestedTags).toEqual([{ tag: "sleep", score: .8 }]);
    for (const row of f.store.all().filter((r) => r.kind === "highlight")) {
      const item = materialize<SuggestionItem>(row.id, row.f).suggestedTags || [];
      expect(item.map((s) => s.tag)).not.toContain("idea1");
    }
    expect(f.read<SuggestionItem>("highlight", "typed1")).toMatchObject({ note: "My own #idea1", tags: ["idea1"] });
    expect(f.read<SuggestionItem>("highlight", "typed2").note).toBe("#idea1");
    for (const id of ["p1", "p2"]) expect(f.read<SuggestionItem>("highlight", id).handledTagSuggestions).toBeUndefined();
  });

  it("lets a previously cleared highlight receive a specific new tag from the AI", async () => {
    const f = fixture();
    for (const id of ["x1", "x2", "x3"]) f.add(note(id, { note: "#reels", handledTagSuggestions: ["reel"] }), vec(1));
    await f.worker({ name: "sleep-quality" }).run();
    for (const id of ["x1", "x2", "x3"]) {
      const item = f.read<SuggestionItem>("highlight", id);
      expect(pendingTags(item).map((s) => s.tag)).toEqual(["sleep-quality"]);
      expect(item.note).toBe("#reels");
      expect(item.handledTagSuggestions).toEqual(["reel"]);
    }
  });
});

describe("broad tags", () => {
  it("blocks a tag whose notes are barely closer to each other than the rest of the vault", () => {
    const b = background();
    // Orthogonal deviations: two different axes have similarity 0.64; related axes here are mixed.
    const mixed = (axis: number, amount: number) => normalize(Array.from({ length: 12 }, (_, i) =>
      i === 0 ? .8 : i === 1 ? .6 * amount : i === axis ? .6 * Math.sqrt(1 - amount * amount) : 0));
    const items = [...b.items];
    const vectors = new Map(b.vectors);
    [2, 3, 4, 5].forEach((axis, n) => {
      const id = "mixed-" + n;
      items.push(note(id, { note: "#collection" }));
      vectors.set(id, mixed(axis, .55));
    });
    items.push(note("good1", { note: "#sleep" }), note("good2", { note: "#sleep" }), note("candidate", { note: "" }));
    vectors.set("good1", vec(11)); vectors.set("good2", vec(11)); vectors.set("candidate", vec(11));
    items.push(note("near-mixed"));
    vectors.set("near-mixed", mixed(6, .65));

    const analysis = analyzeTags({ items, pages: [], vectors });
    expect(analysis.tags.get("collection")?.state).toBe("broad");
    expect(analysis.tags.get("collection")?.within).toBeGreaterThan(.7);
    expect(analysis.tags.get("sleep")?.state).toBe("coherent");

    const stored = { ...newPage("collection", 1), tagClusters: [makeCluster("c", ["mixed-0", "mixed-1", "mixed-2"], vectors)] };
    const plan = planSuggestions({ items, pages: [stored], vectors });
    expect([...plan.assignments.values()].flat().map((s) => s.tag)).not.toContain("collection");
    expect(plan.assignments.get("candidate")?.map((s) => s.tag)).toEqual(["sleep"]);
  });

  it("handles tags with one or two notes", () => {
    const b = background();
    const items = [...b.items,
      note("single", { note: "#memory" }),
      note("pair1", { note: "#coupling" }), note("pair2", { note: "#coupling" }),
      note("loose1", { note: "#mixture" }), note("loose2", { note: "#mixture" }),
      note("close"), note("farther"),
    ];
    const vectors = new Map(b.vectors);
    vectors.set("single", vec(11));
    vectors.set("pair1", vec(1)); vectors.set("pair2", vec(1));
    vectors.set("loose1", vec(3)); vectors.set("loose2", vec(4));
    vectors.set("close", vec(11));

    // Mix two directions for a candidate moderately similar to the single note.
    const target = .73;
    // Solve the weight later by using a vector sharing the common component.
    const x = .8 * .8;
    const amount = (target - x) / .36;
    vectors.set("farther", normalize(Array.from({ length: 12 }, (_, i) =>
      i === 0 ? .8 : i === 11 ? .6 * amount : i === 10 ? .6 * Math.sqrt(1 - amount * amount) : 0)));

    const analysis = analyzeTags({ items, pages: [], vectors });
    expect(analysis.tags.get("memory")?.state).toBe("single");
    expect(analysis.tags.get("coupling")?.state).toBe("coherent");
    expect(analysis.tags.get("mixture")?.state).toBe("broad");
    const plan = planSuggestions({ items, pages: [], vectors });
    expect(plan.assignments.get("close")?.map((s) => s.tag)).toEqual(["memory"]);
    expect(plan.assignments.get("farther")?.map((s) => s.tag) || []).not.toContain("memory");
  });

  it("withdraws pending suggestions when a tag broadens, and preserves confirmed tags", async () => {
    const f = fixture();
    const b = background();
    b.items.forEach((item) => f.add(item, b.vectors.get(item.id)!));
    f.add(note("a", { note: "#sleep" }), vec(1));
    f.add(note("b", { note: "#sleep" }), vec(1));
    f.add(note("c"), vec(1));
    const seen: string[][] = [];
    const w = f.worker({ name: null }, seen);
    await w.run();
    expect(pendingTags(f.read<SuggestionItem>("highlight", "c")).map((s) => s.tag)).toEqual(["sleep"]);

    f.add(note("d", { note: "#sleep" }), vec(3));
    f.add(note("e", { note: "#sleep" }), vec(4));
    f.add(note("g", { note: "#sleep" }), vec(5));
    f.add(note("h"), vec(1));
    await w.run();

    expect(pendingTags(f.read<SuggestionItem>("highlight", "c")).map((s) => s.tag)).not.toContain("sleep");
    expect(pendingTags(f.read<SuggestionItem>("highlight", "h")).map((s) => s.tag)).not.toContain("sleep");
    for (const id of ["a", "b", "d", "e", "g"]) {
      expect([...confirmedTags(f.read<SuggestionItem>("highlight", id))]).toEqual(["sleep"]);
    }
  });

  it("does not let the AI naming path reuse a broad existing tag", async () => {
    const f = fixture();
    const b = background();
    b.items.forEach((item) => f.add(item, b.vectors.get(item.id)!));
        [2, 3, 4].forEach((axis) => f.add(note("broad-" + axis, { note: "#collections" }), vec(axis)));
    f.add(note("alias", { note: "#collection" }), vec(9));
    for (const id of ["x1", "x2", "x3"]) f.add(note(id), vec(11));
    const seen: string[][] = [];
    await f.worker({ name: "collections", existing: null }, seen).run();
    expect(seen.length).toBe(1);
        expect(seen[0]).not.toContain("collections");
    expect(f.pages()).toEqual([]);
    for (const id of ["x1", "x2", "x3"]) expect(f.read<SuggestionItem>("highlight", id).suggestedTags).toBeUndefined();
  });

  it("stops spreading a coherent tag when the resulting suggestions would no longer share a subject", () => {
    const b = background();
    const items = [...b.items, note("a", { note: "#sleep" }), note("b", { note: "#sleep" })];
    const vectors = new Map(b.vectors);
    vectors.set("a", vec(1)); vectors.set("b", vec(1));
    for (let axis = 2; axis <= 9; axis++) {
      const id = "candidate-" + axis;
      items.push(note(id));
      vectors.set(id, normalize(Array.from({ length: 12 }, (_, i) =>
        i === 0 ? .8 : i === 1 ? .18 : i === axis ? Math.sqrt(.36 - .18 * .18) : 0)));
    }
    const plan = planSuggestions({ items, pages: [], vectors });
    const suggested = [...plan.assignments].filter(([, rows]) => rows.some((s) => s.tag === "sleep")).map(([id]) => id);
    expect(suggested.length).toBeGreaterThan(0);
    expect(suggested.length).toBeLessThan(8);
    const group = ["a", "b", ...suggested];
    let sum = 0, pairs = 0;
    for (let i = 0; i < group.length; i++) for (let j = i + 1; j < group.length; j++) {
      sum += vectors.get(group[i])!.reduce((s, v, d) => s + v * vectors.get(group[j])![d], 0);
      pairs++;
    }
    const base = analyzeTags({ items, pages: [], vectors }).baseline!;
    expect((sum / pairs - base) / (1 - base)).toBeGreaterThanOrEqual(.29);
  });

  it("ignores stored clusters of personal working tags", () => {
    const b = background();
    const items = [...b.items, note("candidate")];
    const vectors = new Map(b.vectors);
    vectors.set("candidate", vec(1));
    const page: PageRecord = { ...newPage("reel", 1), suggestedTag: true,
      tagClusters: [makeCluster("c", ["bg-1-0", "bg-1-1"], vectors)] };
    const plan = planSuggestions({ items, pages: [page], vectors });
    expect([...plan.assignments.values()].flat().map((s) => s.tag)).not.toContain("reel");
  });
});
