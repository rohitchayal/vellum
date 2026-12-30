// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../server/store";
import { VectorStore } from "../server/meaning";
import { TagSuggestionWorker, type ClusterName, type ClusterNameRequest } from "../server/tagSuggestions";
import { normalize, quantize } from "../shared/meaning";
import { diffFields, materialize, type Kind } from "../shared/sync";
import { newPage, type PageRecord } from "../shared/tagPages";
import { confirmedTags, makeCluster, pendingTags, type SuggestionItem, removeSuggestion } from "../shared/tagSuggestions";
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

describe("splitting tags", () => {
  function groupVector(axis: number, n: number) {
    return normalize(Array.from({ length: 12 }, (_, i) =>
      i === 0 ? 0.7 : i === axis ? 0.7 : i === 11 ? (n % 2 ? 0.04 : -0.04) : 0));
  }
  // Use dimensions distinct from the background by replacing background with many unrelated vectors.
  function cleanSetup(tag = "organizing-work", mixed = true) {
    const f = fixture();
    for (let n = 0; n < 20; n++) {
      const axis = 1 + (n % 8);
      f.add(note("bg" + n, { handledTagSuggestions: ["previous-topic"] }), groupVector(axis, n));
    }
    const ids: string[] = [];
    for (let n = 0; n < 8; n++) {
      const id = "s" + n;
      ids.push(id);
      f.add(note(id, { suggestedTags: [{ tag, score: .9 }] }), groupVector(mixed && n >= 4 ? 10 : 9, n));
    }
    return { f, ids };
  }

  it("replaces pending suggestions once and stays stable", async () => {
    const { f, ids } = cleanSetup();
    const vectors = new Map(ids.map((id, n) => [id, groupVector(n < 4 ? 9 : 10, n)]));
    f.put("page", { ...newPage("organizing-work", 100), suggestedTag: true, tagClusters: [makeCluster("old", ids, vectors)] });
    const calls: ClusterNameRequest[] = [];
    const answer = async (request: ClusterNameRequest): Promise<ClusterName> => {
      calls.push(request);
      return { name: request.splitFrom ? (calls.filter((c) => c.splitFrom).length === 1 ? "planning-the-week" : "reviewing-progress") : null };
    };
    const w = new TagSuggestionWorker(f.store, f.vectors, answer);
    cleanup.push(() => w.stop());
    await w.run();
    expect(calls.map((c) => c.splitFrom)).toEqual(["organizing-work", "organizing-work"]);
    const result = ids.map((id) => pendingTags(f.read<SuggestionItem>("highlight", id)).map((s) => s.tag));
    expect(result).toEqual([
      ["planning-the-week"], ["planning-the-week"], ["planning-the-week"], ["planning-the-week"],
      ["reviewing-progress"], ["reviewing-progress"], ["reviewing-progress"], ["reviewing-progress"],
    ]);
    for (const id of ids) expect(f.read<SuggestionItem>("highlight", id).handledTagSuggestions).toBeUndefined();

    const first = f.read<SuggestionItem>("highlight", "s0");
    f.save({ ...first, ...removeSuggestion(first, "planning-the-week") });
    const restarted = new TagSuggestionWorker(f.store, f.vectors, answer);
    cleanup.push(() => restarted.stop());
    await restarted.run();
    expect(calls).toHaveLength(2);
    expect(pendingTags(f.read<SuggestionItem>("highlight", "s0"))).toEqual([]);
  });

  it("keeps typed and confirmed tags and adds an extra suggestion", async () => {
    const { f } = cleanSetup();
    const typed = f.read<SuggestionItem>("highlight", "s0");
    f.save({ ...typed, note: "#organizing-work", suggestedTags: undefined });
    const confirmed = f.read<SuggestionItem>("highlight", "s1");
    f.save({ ...confirmed, tags: ["organizing-work"], handledTagSuggestions: ["organizing-work"], suggestedTags: undefined });
    const removed = f.read<SuggestionItem>("highlight", "s2");
    f.save({ ...removed, suggestedTags: undefined, handledTagSuggestions: ["organizing-work"] });
    const alreadyRemoved = f.read<SuggestionItem>("highlight", "s3");
    f.save({ ...alreadyRemoved, handledTagSuggestions: ["reviewing-progress"] });

    let n = 0;
    const w = new TagSuggestionWorker(f.store, f.vectors, async () => ({ name: n++ === 0 ? "planning-the-week" : "reviewing-progress" }));
    cleanup.push(() => w.stop());
    await w.run();

    expect(f.read<SuggestionItem>("highlight", "s0").note).toBe("#organizing-work");
    expect([...confirmedTags(f.read<SuggestionItem>("highlight", "s1"))]).toEqual(["organizing-work"]);
    expect(pendingTags(f.read<SuggestionItem>("highlight", "s0"))).toEqual([{ tag: "reviewing-progress", score: expect.any(Number) }]);
    expect(pendingTags(f.read<SuggestionItem>("highlight", "s1")).map((s) => s.tag)).toEqual(["reviewing-progress"]);
    expect(pendingTags(f.read<SuggestionItem>("highlight", "s2"))).toEqual([]);
    const rejected = f.read<SuggestionItem>("highlight", "s3");
    expect(pendingTags(rejected).map((s) => s.tag)).not.toContain("reviewing-progress");
  });

  it.each(["reels", "reel", "todo", "idea1"])("never splits #%s", async (tag) => {
    const { f, ids } = cleanSetup(tag);
    for (const id of ids) {
      const item = f.read<SuggestionItem>("highlight", id);
      f.save({ ...item, tags: [tag], suggestedTags: undefined });
    }
    const splitRequests: string[] = [];
    const w = new TagSuggestionWorker(f.store, f.vectors, async (request) => {
      if (request.splitFrom) splitRequests.push(request.splitFrom);
      return { name: null };
    });
    cleanup.push(() => w.stop());
    await w.run();
    // Notes carrying only personal tags can still receive ordinary topic suggestions.
    expect(splitRequests).toEqual([]);
    expect(f.vectors.meta("tag-splits") || "{}").toBe("{}");
    for (const id of ids) expect(f.read<SuggestionItem>("highlight", id).tags).toEqual([tag]);
  });

  it("does not split a uniform tag or name anything", async () => {
    const { f } = cleanSetup("organizing-work", false);
    const calls: ClusterNameRequest[] = [];
    const w = new TagSuggestionWorker(f.store, f.vectors, async (r) => { calls.push(r); return { name: null }; });
    cleanup.push(() => w.stop());
    await w.run();
    expect(calls).toEqual([]);
  });

  it("respects the daily cap and applies naming rules", async () => {
    const { f, ids } = cleanSetup();
    f.put("book", { id: "book", title: "Stoner", author: "John Williams" });
    f.vectors.setMeta("tag-naming-day", new Date().toISOString().slice(0, 10));
    f.vectors.setMeta("tag-naming-count", "39");
    let calls = 0;
    const w = new TagSuggestionWorker(f.store, f.vectors, async () => {
      calls++;
      return calls === 1 ? { name: "stoner", alternative: "planning-the-week" } : { name: "general" };
    });
    cleanup.push(() => w.stop());
    await w.run();
    expect(calls).toBe(0);

    f.vectors.setMeta("tag-naming-count", "0");
    // Give the original tag a stored cluster with coherent seed notes.
    const vectors = new Map(ids.map((id) => [id, groupVector(9, 0)]));
    f.put("page", { ...newPage("organizing-work", 100), suggestedTag: true, tagClusters: [makeCluster("old", ids, vectors)] });
    await w.run();
    expect(f.vectors.meta("tag-naming-count")).toBe(String(calls));
    expect(calls).toBe(2);
    for (const id of ids) {
      const tags = pendingTags(f.read<SuggestionItem>("highlight", id)).map((s) => s.tag);
      expect(tags).not.toContain("stoner");
      expect(tags).not.toContain("general");
    }
    await new TagSuggestionWorker(f.store, f.vectors, async () => { calls++; return { name: null }; }).run();
    expect(calls).toBe(2);
  });
});
