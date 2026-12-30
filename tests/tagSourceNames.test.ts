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
import { allPages, newPage, type PageRecord } from "../shared/tagPages";
import { librarySources, sourceTagIndex } from "../shared/sourceTags";
import {
  canReceiveSuggestions, confirmedTags, makeCluster, pendingTags,
  type SuggestionItem,
} from "../shared/tagSuggestions";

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


describe("source names as tags", () => {
  const library = [
    { title: "Stoner", author: "John Williams" },
    { title: "The Psychology of Money", author: "Morgan Housel" },
    { title: "Shoe Dog: A Memoir by the Creator of Nike", author: "Phil Knight" },
    { title: "A Gentleman in Moscow", author: "Amor Towles" },
    { title: "Poor Charlie's Almanack", author: "Charles T. Munger" },
    { title: "How to network like a diplomat (even if you're not an extrovert)", author: "psychologytoday.com" },
    { title: "What leaving home costs", author: "Donella H. Meadows [Donella H. Meadows], Another Writer" },
  ];

  it("blocks titles, structural short forms and authors as whole names", () => {
    const check = sourceTagIndex(library);
    for (const tag of [
      "stoner", "#Stoner", "stOnEr", "stoners", "stoner-book", "john-williams", "williams",
      "stoner-by-john-williams", "psychology-of-money", "psychology-money",
      "shoe-dog", "shoedog", "gentleman-in-moscow", "poor-charlies-almanack", "morgan-housel",
      "how-to-network-like-a-diplomat", "donella-meadows", "meadows", "another-writer",
    ]) expect(check(tag), tag).toBe(true);
  });

  it("allows topics that only share words with a title or author", () => {
    const check = sourceTagIndex(library);
    for (const tag of [
      "money", "psychology", "financial-psychology", "money-habits", "networking",
      "solitude", "dog", "moscow", "meadow", "com", "psycholog", "writing",
    ]) expect(check(tag), tag).toBe(false);
    expect(sourceTagIndex([])("stoner")).toBe(false);
  });

  it("derives sources from the current library and from passages whose book was removed", () => {
    const books = [
      { id: "a", title: "Current Book", author: "Alice Current" },
      { id: "b", title: "Removed Book", author: "Bob Removed", deleted: true },
      { id: "c", title: "Gone Book", author: "Carl Gone", deleted: true },
      { id: "d", title: "Kept Passages", author: "Dana Kept", deleted: true },
    ];
    const check = sourceTagIndex(librarySources(books, [
      { bookId: "d" },
      { bookId: "missing", sourceTitle: "Standalone Article", sourceAuthor: "Eve Standalone" },
      { bookId: "inbox", sourceKind: "inbox", sourceTitle: "Inbox" },
    ]));
    for (const tag of ["current-book", "kept-passages", "kept", "standalone-article", "standalone"]) expect(check(tag), tag).toBe(true);
    for (const tag of ["removed-book", "gone-book", "inbox"]) expect(check(tag), tag).toBe(false);
  });

  function setup() {
    const f = fixture();
    const bg = background();
    bg.items.forEach((item) => f.add(item, bg.vectors.get(item.id)!));
    f.put("book", { id: "book", title: "Stoner", author: "John Williams" });
    return f;
  }

  it("withdraws old AI suggestions and pages, leaves notes eligible, and preserves the reader's own tags", async () => {
    const f = setup();
    const ids = ["a", "b", "c"];
    for (const id of ids) f.add(note(id, { note: "Original comment", suggestedTags: [{ tag: "stoner", score: .9 }], updatedAt: 50 }), vec(11));
    const manual = note("manual", { note: "#shoe-dog", tags: ["john-williams"] });
    const confirmed = note("confirmed", { note: "#rework", handledTagSuggestions: ["rework"], suggestedTags: [{ tag: "rework", score: .9 }] });
    f.put("book", { id: "other", title: "Shoe Dog", author: "Phil Knight" });
    f.put("book", { id: "third", title: "ReWork", author: "Jason Fried" });
    f.add(manual, vec(1));
    f.add(confirmed, vec(2));
    const vectors = new Map(ids.map((id) => [id, vec(11)]));
    const suggested = { ...newPage("stoner", 100), suggestedTag: true, tagClusters: [makeCluster("old", ids, vectors)] };
    const userPage = newPage("williams", 100);
    const written = { ...newPage("knight", 100), suggestedTag: true, body: [{ t: "b" as const, id: "x", text: "My writing" }] };
    const confirmedPage = { ...newPage("rework", 100), suggestedTag: true };
    for (const page of [suggested, userPage, written, confirmedPage]) f.put("page", page);

    await f.worker({ name: null }).run();
    for (const id of ids) {
      const item = f.read<SuggestionItem>("highlight", id);
      expect(item.suggestedTags).toBeUndefined();
      expect(item.handledTagSuggestions).toBeUndefined();
      expect(item.note).toBe("Original comment");
      expect(item.updatedAt).toBe(50);
    }
    // Without another stored suggestion, these notes are eligible for a real topic.
    const replacement = { ...f.read<SuggestionItem>("highlight", "a"), suggestedTags: undefined };
    expect(canReceiveSuggestions(replacement)).toBe(true);
    expect(f.read<PageRecord>("page", suggested.id).deleted).toBe(true);
    for (const page of [userPage, written, confirmedPage]) expect(f.read<PageRecord>("page", page.id)).toEqual(page);
    expect([...confirmedTags(f.read<SuggestionItem>("highlight", "manual"))].sort()).toEqual(["john-williams", "shoe-dog"]);
    const preserved = f.read<SuggestionItem>("highlight", "confirmed");
    expect(preserved.note).toBe(confirmed.note);
    expect(preserved.handledTagSuggestions).toEqual(confirmed.handledTagSuggestions);
    expect([...confirmedTags(preserved)]).toEqual(["rework"]);
    expect(allPages(ids.map((id) => f.read<SuggestionItem>("highlight", id)), f.pages()).map((p) => p.key)).not.toContain("stoner");
  });

  it("renames a withdrawn group in the same response and sends library sources to the namer", async () => {
    const f = setup();
    for (const id of ["a", "b", "c"]) f.add(note(id, { suggestedTags: [{ tag: "stoner", score: .9 }] }), vec(11));
    f.put("page", { ...newPage("stoner", 100), suggestedTag: true });
    f.add(note("manual", { note: "#john-williams" }), vec(1));
    const requests: ClusterNameRequest[] = [];
    const w = new TagSuggestionWorker(f.store, f.vectors, async (request) => {
      requests.push(request);
      return { name: "stoner", existing: null, alternative: "quiet-perseverance" };
    });
    cleanup.push(() => w.stop());
    await w.run();
    await w.run();
    expect(requests).toHaveLength(1);
    expect(requests[0].sources).toEqual([{ title: "Stoner", author: "John Williams" }]);
    expect(requests[0].existing.map((e) => e.tag)).not.toContain("john-williams");
    for (const id of ["a", "b", "c"]) expect(pendingTags(f.read<SuggestionItem>("highlight", id)).map((s) => s.tag)).toEqual(["quiet-perseverance"]);
  });

  it.each<ClusterName>([
    { name: "john-williams" },
    { name: "stoner", alternative: "williams" },
    { name: null, existing: "stoner", alternative: "general" },
    { name: "Stoner", alternative: "reels" },
  ])("declines a group once when no alternative fits: %j", async (answer) => {
    const f = setup();
    for (const id of ["a", "b", "c"]) f.add(note(id), vec(11));
    f.add(note("manual", { note: "#stoner" }), vec(1));
    const seen: string[][] = [];
    await f.worker(answer, seen).run();
    await f.worker(answer, seen).run();
    expect(seen).toHaveLength(1);
    for (const id of ["a", "b", "c"]) expect(f.read<SuggestionItem>("highlight", id).suggestedTags).toBeUndefined();
    expect(f.pages()).toEqual([]);
  });

  it("checks books added while the AI is answering", async () => {
    const f = setup();
    for (const id of ["a", "b", "c"]) f.add(note(id), vec(11));
    const w = new TagSuggestionWorker(f.store, f.vectors, async () => {
      f.put("book", { id: "new", title: "New Novel", author: "New Author" });
      return { name: "new-novel", alternative: "quiet-perseverance" };
    });
    cleanup.push(() => w.stop());
    await w.run();
    expect(pendingTags(f.read<SuggestionItem>("highlight", "a")).map((s) => s.tag)).toEqual(["quiet-perseverance"]);
  });

  it("still suggests a topic that shares a word with a title", async () => {
    const f = setup();
    f.put("book", { id: "money", title: "The Psychology of Money", author: "Morgan Housel" });
    for (const id of ["a", "b", "c"]) f.add(note(id), vec(11));
    await f.worker({ name: "money" }).run();
    expect(pendingTags(f.read<SuggestionItem>("highlight", "a")).map((s) => s.tag)).toEqual(["money"]);
  });
});
