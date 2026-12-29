// @vitest-environment node
import "fake-indexeddb/auto";
import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../server/store";
import { VectorStore } from "../server/meaning";
import { TagSuggestionWorker, type ClusterNamer } from "../server/tagSuggestions";
import { normalize, quantize } from "../shared/meaning";
import { diffFields, materialize, type Kind } from "../shared/sync";
import { allPages, linkedIds, newPage, type PageRecord } from "../shared/tagPages";
import {
  confirmSuggestion, isSuggestedPage, pendingTags, planSuggestions, removeSuggestion,
  type SuggestionItem,
} from "../shared/tagSuggestions";

const axis = (n: number) => normalize(Array.from({ length: 8 }, (_, i) => i === n ? 1 : 0));
const note = (id: string, fields: Partial<SuggestionItem> = {}): SuggestionItem => ({ id, bookId: "book", text: "Passage " + id, ...fields });

const cleanup: (() => void)[] = [];
afterEach(() => { for (const fn of cleanup.splice(0).reverse()) fn(); });

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "vellum-tags-"));
  const store = new Store(dir);
  const vectors = new VectorStore(dir);
  cleanup.push(() => { store.close(); vectors.db.close(); rmSync(dir, { recursive: true, force: true }); });
  function add(item: SuggestionItem, vector: Float32Array) {
    store.apply([{ kind: "highlight", id: item.id, f: diffFields(undefined, item as never, 100) }]);
    vectors.put([{ id: item.id, h: "fake", v: quantize(vector) }]);
  }
  function read<T>(kind: Kind, id: string): T {
    const row = store.all().find((r) => r.kind === kind && r.id === id)!;
    return materialize<T>(id, row.f);
  }
  function save(item: SuggestionItem, before: SuggestionItem) {
    store.apply([{ kind: "highlight", id: item.id, f: diffFields(before as never, item as never, Date.now() + 10) }]);
  }
  return { store, vectors, add, read, save };
}

describe("hashtag suggestions", () => {
  it("matches untagged highlights to existing tags, deterministically, with at most two suggestions", () => {
    const items = [
      note("a", { note: "#habits" }), note("b", { note: "#routines" }), note("c", { note: "#discipline" }),
      note("d", { note: "#cooking" }),
      note("match"), note("unrelated"), note("deleted", { deleted: true }),
    ];
    const vectors = new Map([
      ["a", axis(0)], ["b", axis(0)], ["c", axis(0)], ["d", axis(1)],
      ["match", axis(0)], ["unrelated", axis(2)], ["deleted", axis(0)],
    ]);
    const original = structuredClone(items);
    const plan = planSuggestions({ items, pages: [], vectors });
    expect(plan.assignments.get("match")?.map((s) => s.tag)).toEqual(["discipline", "habits"]);
    expect(plan.assignments.has("unrelated")).toBe(false);
    expect(plan.assignments.has("deleted")).toBe(false);
    expect(plan.assignments.has("a")).toBe(false);
    expect(plan.clusters).toEqual([]);
    const reversed = planSuggestions({ items: [...items].reverse(), pages: [], vectors });
    expect([...reversed.assignments]).toEqual([...plan.assignments]);
    expect(items).toEqual(original);
  });

  it("ignores status tags when deciding whether a highlight is untagged, without suggesting status tags", () => {
    const items = [
      note("tagged", { note: "#mental-models" }),
      note("other", { note: "#todo" }),
      note("waiting", { note: "Revisit this #todo" }),
      note("already-topic", { note: "#todo #insight" }),
      note("dismissed", { note: "#TODO", handledTagSuggestions: ["mental-models"] }),
    ];
    const vectors = new Map(items.map((item) => [item.id, axis(0)]));
    vectors.set("already-topic", axis(6));
    const plan = planSuggestions({ items, pages: [], vectors });
    expect(plan.assignments.get("waiting")?.map((s) => s.tag)).toEqual(["mental-models"]);
    expect(plan.assignments.get("other")?.map((s) => s.tag)).toEqual(["mental-models"]);
    expect(plan.assignments.has("already-topic")).toBe(false);
    expect(plan.assignments.has("dismissed")).toBe(false);
    const waiting = { ...items[2], suggestedTags: plan.assignments.get("waiting") };
    expect({ ...waiting, ...confirmSuggestion(waiting, "mental-models")! }.note).toBe("Revisit this #todo\n#mental-models");

    const clustered = [note("x", { note: "#todo" }), note("y"), note("z", { tags: ["question"] })];
    expect(planSuggestions({ items: clustered, pages: [], vectors: new Map(clustered.map((item) => [item.id, axis(4)])) }).clusters).toEqual([["x", "y", "z"]]);
  });

  it("requires several similar unmatched highlights before proposing a new tag", () => {
    const items = [note("x"), note("y"), note("z"), note("other")];
    const vectors = new Map([["x", axis(3)], ["y", axis(3)], ["z", axis(3)], ["other", axis(4)]]);
    expect(planSuggestions({ items: items.slice(0, 2), pages: [], vectors }).clusters).toEqual([]);
    expect(planSuggestions({ items, pages: [], vectors }).clusters).toEqual([["x", "y", "z"]]);
  });

  it("confirms into the existing writing, preserves comments, and remembers removals", () => {
    const item = note("a", { note: "My comment, unchanged.  ", suggestedTags: [{ tag: "habits", score: .9 }, { tag: "routines", score: .8 }] });
    const confirmed = { ...item, ...confirmSuggestion(item, "habits")! };
    expect(confirmed.note).toBe("My comment, unchanged.  \n#habits");
    expect(confirmed.text).toBe(item.text);
    expect([...linkedIds([confirmed], newPage("habits"))]).toEqual(["a"]);
    const removed = { ...confirmed, ...removeSuggestion(confirmed, "routines") };
    expect(pendingTags(removed)).toEqual([]);
    expect(removed.note).toBe(confirmed.note);
    // Even if a stale sync restores the suggestion field, the reader's decisions still win.
    expect(pendingTags({ ...removed, note: "Edited comment", suggestedTags: item.suggestedTags })).toEqual([]);

    const idea = note("i", { bookId: "inbox", kind: "idea", text: "An idea", suggestedTags: [{ tag: "habits", score: .9 }] });
    expect({ ...idea, ...confirmSuggestion(idea, "habits")! }.text).toBe("An idea\n#habits");
    expect(confirmSuggestion(idea, "missing")).toBeNull();
  });

  it("stores one permanent cluster name, syncs it, and never brings back a removed suggestion", async () => {
    const f = fixture();
    const comment = "Keep this comment exactly.";
    for (const id of ["c1", "c2", "c3"]) f.add(note(id, { note: comment, updatedAt: 50 }), axis(2));
    let calls = 0;
    const namer: ClusterNamer = async () => { calls++; return { name: "sleep", existing: null }; };
    const worker = new TagSuggestionWorker(f.store, f.vectors, namer);
    cleanup.push(() => worker.stop());
    await worker.run();

    expect(calls).toBe(1);
    const first = f.read<SuggestionItem>("highlight", "c1");
    expect(first.note).toBe(comment);
    expect(first.updatedAt).toBe(50);
    expect(pendingTags(first).map((s) => s.tag)).toEqual(["sleep"]);
    const pages = () => f.store.all().filter((r) => r.kind === "page").map((r) => materialize<PageRecord>(r.id, r.f));
    expect(isSuggestedPage("sleep", [first], pages())).toBe(true);
    expect(allPages([first] as never, pages()).map((p) => p.key)).toContain("sleep");

    const removed = { ...first, ...removeSuggestion(first, "sleep") } as SuggestionItem;
    for (const k of Object.keys(removed) as (keyof SuggestionItem)[]) if (removed[k] === undefined) delete removed[k];
    f.save(removed, first);

    f.add(note("c4"), axis(2));
    const seq = f.store.seq();
    await worker.run();
    expect(f.store.seq()).toBeGreaterThan(seq);
    expect(calls).toBe(1);

    const after = f.read<SuggestionItem>("highlight", "c1");
    expect(pendingTags(after)).toEqual([]);
    expect(pendingTags(f.read<SuggestionItem>("highlight", "c4")).map((s) => s.tag)).toEqual(["sleep"]);

    const second = f.read<SuggestionItem>("highlight", "c2");
    const confirmed = { ...second, ...confirmSuggestion(second, "sleep")! } as SuggestionItem;
    for (const k of Object.keys(confirmed) as (keyof SuggestionItem)[]) if (confirmed[k] === undefined) delete confirmed[k];
    f.save(confirmed, second);
    expect(isSuggestedPage("sleep", [confirmed], pages())).toBe(false);

    const stable = f.store.seq();
    await worker.run();
    expect(f.store.seq()).toBe(stable);
  });

  it("reuses an existing tag when the AI identifies a synonym", async () => {
    const f = fixture();
    f.add(note("tagged", { note: "#sleep" }), axis(0));
    for (const id of ["x1", "x2", "x3"]) f.add(note(id), axis(5));
    const worker = new TagSuggestionWorker(f.store, f.vectors, async () => ({ name: "rest", existing: "sleep" }));
    cleanup.push(() => worker.stop());
    await worker.run();
    expect(pendingTags(f.read<SuggestionItem>("highlight", "x1")).map((s) => s.tag)).toEqual(["sleep"]);
    const pages = f.store.all().filter((r) => r.kind === "page").map((r) => materialize<PageRecord>(r.id, r.f));
    expect(pages.map((p) => p.key)).toEqual(["sleep"]);
    expect(isSuggestedPage("sleep", f.store.all().filter((r) => r.kind === "highlight").map((r) => materialize<SuggestionItem>(r.id, r.f)), pages)).toBe(false);
  });
});


describe("local suggestion storage", () => {
  it("keeps suggestions through stale saves, confirms the latest comment, and follows page renames", async () => {
    const db = await import("../src/storage/db");
    const base: import("../src/storage/db").Highlight = {
      id: "local-suggestion", bookId: "book", spineIndex: 0, start: 0, end: 1, chapterTitle: "", createdAt: 1,
      text: "A passage", note: "Original comment",
    };
    await db.putHighlight(base);
    const f = diffFields(undefined, { suggestedTags: [{ tag: "sleep", score: .9 }] }, Date.now());
    await db.applyRemote([{ kind: "highlight", id: base.id, f, seq: 1 }]);
    await db.putHighlight({ ...base, note: "Newer comment from another screen" });
    expect((await db.getHighlight(base.id))?.suggestedTags?.map((s) => s.tag)).toEqual(["sleep"]);

    await db.putPage({ ...newPage("rest"), });
    await db.renameTagPage("sleep", "rest");
    expect((await db.getHighlight(base.id))?.suggestedTags?.map((s) => s.tag)).toEqual(["rest"]);

    const confirmed = await db.resolveTagSuggestion(base.id, "rest", "confirm");
    expect(confirmed?.note).toBe("Newer comment from another screen\n#rest");
    expect(confirmed?.suggestedTags).toBeUndefined();
    expect((await db.outboxItems()).some((row) => row.type === "record" && row.id === base.id && row.f.handledTagSuggestions)).toBe(true);
  });
});
