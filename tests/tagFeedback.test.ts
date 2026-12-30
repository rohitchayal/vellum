// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../server/store";
import { VectorStore } from "../server/meaning";
import { TagSuggestionWorker, type ClusterName, type ClusterNameRequest } from "../server/tagSuggestions";
import { decodeVector } from "../shared/tagSuggestions";
import { normalize, quantize } from "../shared/meaning";
import { diffFields, materialize, type Kind } from "../shared/sync";
import { newPage, type PageRecord } from "../shared/tagPages";
import { confirmedTags, pendingTags, removeSuggestion, type SuggestionItem } from "../shared/tagSuggestions";
import { tagFeedback, timeKey } from "../shared/tagFeedback";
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


describe("learning from removed suggestions", () => {
  // x is the similarity to the tagged notes; y distinguishes the neighbourhood of the removed notes.
  const angle = (similarity: number, side = 1, other = 0) =>
    normalize([similarity, side * Math.sqrt(Math.max(0, 1 - similarity * similarity - other * other)), other]);

  function setup() {
    const f = fixture();
    const axis = angle(1);
    f.add(note("typed", { note: "#friendship" }), axis);
    f.add(note("typed2", { tags: ["friendship"] }), axis);
    f.add(note("borderline"), angle(0.73));
    f.add(note("strong"), angle(0.77));
    f.add(note("other-side"), angle(0.73, -1));
    for (let n = 0; n < 3; n++) {
      f.add(note("r" + n, { suggestedTags: [{ tag: "friendship", score: .9 }], handledTagSuggestions: undefined }), angle(0.73));
    }
    return f;
  }

  it("has a modest local effect after one removal, grows with repeated removals, and recovers after confirmation", async () => {
    const f = setup();
    const w = f.worker({ name: null });
    const vectors = () => {
      const out = new Map<string, Float32Array>();
      for (const row of f.vectors.db.prepare("SELECT id, v FROM vec").all() as { id: string; v: Uint8Array }[]) {
        out.set(row.id, decodeVector(new Uint8Array(row.v)));
      }
      return out;
    };
    const feedback = () => {
      const items = f.store.all().filter((r) => r.kind === "highlight").map((r) => materialize<SuggestionItem>(r.id, r.f));
      const times = new Map<string, number>();
      for (const row of f.store.all().filter((r) => r.kind === "highlight")) {
        const item = materialize<SuggestionItem>(row.id, row.f);
        for (const tag of item.handledTagSuggestions || []) {
          times.set(timeKey(item.id, "note", tag), row.f.handledTagSuggestions[1]);
        }
        for (const tag of confirmedTags(item)) {
          times.set(timeKey(item.id, "note", "positive:" + tag), 100);
        }
      }
      return tagFeedback({ items, pages: [], vectors: vectors(), feedbackTimes: times, baseline: 0 });
    };
    const remove = (id: string) => {
      const item = f.read<SuggestionItem>("highlight", id);
      f.save({ ...item, ...removeSuggestion(item, "friendship") });
    };
    remove("r0");
    const one = feedback().penalty("borderline", "friendship");
    expect(one).toBeGreaterThan(0);
    expect(one).toBeLessThanOrEqual(0.035);
    expect(feedback().penalty("other-side", "friendship")).toBe(0);
    expect(feedback().penalty("borderline", "another-topic")).toBe(0);

    await w.run();
    expect(pendingTags(f.read<SuggestionItem>("highlight", "borderline"))).toEqual([]);
    expect(pendingTags(f.read<SuggestionItem>("highlight", "strong")).map((s) => s.tag)).toEqual(["friendship"]);
    // The opposite-side note is unaffected by this removal; verify it separately from coherence filtering.
    expect(feedback().penalty("other-side", "friendship")).toBe(0);

    remove("r1");
    remove("r2");
    expect(feedback().penalty("borderline", "friendship")).toBeGreaterThan(one * 2);

    f.add(note("late"), angle(0.73));
    const late = f.read<SuggestionItem>("highlight", "late");
    f.save({ ...late, note: "#friendship" });
    const items = f.store.all().filter((r) => r.kind === "highlight").map((r) => materialize<SuggestionItem>(r.id, r.f));
    const times = new Map<string, number>();
    for (const row of f.store.all().filter((r) => r.kind === "highlight")) {
      const item = materialize<SuggestionItem>(row.id, row.f);
      for (const tag of item.handledTagSuggestions || []) times.set(timeKey(item.id, "note", tag), row.f.handledTagSuggestions[1]);
      for (const tag of confirmedTags(item)) times.set(timeKey(item.id, "note", "positive:" + tag), item.id === "late" ? Date.now() + 1000 : 100);
    }
    const after = tagFeedback({ items, pages: [], vectors: vectors(), feedbackTimes: times, baseline: 0 });
    expect(after.penalty("borderline", "friendship")).toBeLessThan(feedback().penalty("borderline", "friendship"));
    await w.run();
    expect(f.read<SuggestionItem>("highlight", "typed").note).toBe("#friendship");
    expect(f.read<SuggestionItem>("highlight", "typed2").tags).toEqual(["friendship"]);
  });

  it("ignores personal tags, book titles, and automatic withdrawals, and uses page dismissals", () => {
    const v = angle(1);
    const items: SuggestionItem[] = [
      note("reels", { handledTagSuggestions: ["reels", "reel", "todo", "idea1"] }),
      note("book", { handledTagSuggestions: ["stoner"] }),
      note("automatic", { suggestedTags: undefined }),
      note("candidate"),
      note("dismissed"),
    ];
    const vectors = new Map(items.map((i) => [i.id, v]));
    const check = (pages: PageRecord[]) => tagFeedback({ items, pages, vectors, isSource: (t) => t === "stoner", baseline: 0 });
    const none = check([]);
    expect(none.negativeCount).toBe(0);
    for (const tag of ["reels", "reel", "stoner", "friendship"]) expect(none.penalty("candidate", tag)).toBe(0);
    const page = { ...newPage("friendship", 100), dismissed: ["dismissed"] };
    expect(check([page]).penalty("candidate", "friendship")).toBeCloseTo(0.035);
  });

  it("uses the worker's stored decision times so a later confirmation restores a suggestion", async () => {
    const f = setup();
    for (const id of ["r0", "r1", "r2"]) {
      const item = f.read<SuggestionItem>("highlight", id);
      f.save({ ...item, suggestedTags: undefined });
    }
    const removed = f.read<SuggestionItem>("highlight", "r0");
    f.save({ ...removed, handledTagSuggestions: ["friendship"] });
    const later = f.read<SuggestionItem>("highlight", "r1");
    f.save({ ...later, note: "#friendship", handledTagSuggestions: ["friendship"] });
    await f.worker({ name: null }).run();
    expect(pendingTags(f.read<SuggestionItem>("highlight", "borderline")).map((s) => s.tag)).toEqual(["friendship"]);
  });
});
