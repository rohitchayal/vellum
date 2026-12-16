import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { saveArticleBook } from "../server/capture";
import { Store } from "../server/store";
import { ensureArticleCard, existingLinkCard, migrateInboxTodos, todoCardId } from "../server/todo";

const dirs: string[] = [];
function store() {
  const dir = mkdtempSync(join(tmpdir(), "vellum-todo-"));
  dirs.push(dir);
  return new Store(dir);
}
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });
const live = (db: Store, kind: string) => db.all().filter((row) => row.kind === kind && row.f.deleted?.[0] !== true);
const article = (url: string, title = "An essay") => ({ url, title, html: "<p>" + "Words. ".repeat(200) + "</p>", chars: 1400, siteName: "Substack" });

describe("server: shared articles go to the Inbox first", () => {
  it("a saved article gets one Inbox card linked by articleId; the same URL twice makes no twin", () => {
    const db = store();
    const saved = saveArticleBook(db, article("https://x.substack.com/p/essay"));
    ensureArticleCard(db, saved.id, { title: saved.title, url: "https://x.substack.com/p/essay" }, { revive: true });
    const again = saveArticleBook(db, article("https://x.substack.com/p/essay"));
    expect(again.id).toBe(saved.id);
    ensureArticleCard(db, again.id, { title: again.title, url: "https://x.substack.com/p/essay" }, { revive: true, note: "later" });
    const cards = live(db, "highlight");
    expect(cards).toHaveLength(1);
    expect(cards[0].f.articleId?.[0]).toBe(saved.id);
    expect(cards[0].f.bookId?.[0]).toBe("inbox");
    expect(cards[0].f.note?.[0]).toBe("later");
  });
  it("a started article (5%+) gets no card: it is in the Library", () => {
    const db = store();
    const saved = saveArticleBook(db, article("https://example.com/started"));
    db.apply([{ kind: "book", id: saved.id, f: { progress: [0.3, Date.now() + 1] } }]);
    expect(ensureArticleCard(db, saved.id, { title: "x", url: "https://example.com/started" }, { revive: true })).toBeNull();
    expect(live(db, "highlight")).toHaveLength(0);
  });
  it("a plain link card already there is reused for the article", () => {
    const db = store();
    const now = Date.now();
    db.apply([{ kind: "highlight", id: "n-1", f: { bookId: ["inbox", now], kind: ["link", now], text: ["Link", now], url: ["https://example.com/a", now], createdAt: [now, now] } }]);
    const saved = saveArticleBook(db, article("https://example.com/a"));
    const made = ensureArticleCard(db, saved.id, { title: "A", url: "https://example.com/a" });
    expect(made?.id).toBe("n-1");
    expect(existingLinkCard(db, "https://example.com/a")?.articleId).toBe(saved.id);
    expect(live(db, "highlight")).toHaveLength(1);
  });
});

describe("migration (live-shaped fixture)", () => {
  it("moves articles under 5% to the Inbox, leaves started ones and books alone, and is idempotent", () => {
    const db = store();
    const unread = saveArticleBook(db, article("https://example.com/unread", "Unread essay"));
    const opened = saveArticleBook(db, article("https://example.com/opened", "Opened essay"));
    const started = saveArticleBook(db, article("https://example.com/started", "Started essay"));
    const finished = saveArticleBook(db, article("https://example.com/marked", "Marked essay"));
    const t = Date.now() + 5;
    db.apply([
      { kind: "book", id: opened.id, f: { progress: [0.03, t] } },
      { kind: "book", id: started.id, f: { progress: [0.4, t] } },
      { kind: "book", id: finished.id, f: { read: [true, t] } },
      { kind: "book", id: "b-1", f: { title: ["A book", t], kind: ["book", t], progress: [0, t] } },
      { kind: "highlight", id: "q-1", f: { bookId: ["inbox", t], kind: ["quote", t], text: ["A pasted quote", t], createdAt: [t, t] } },
      { kind: "highlight", id: "h-1", f: { bookId: ["b-1", t], text: ["A highlight", t], createdAt: [t, t] } },
    ], t);
    const before = db.all().length;
    expect(migrateInboxTodos(db)).toBe(2);
    const cards = live(db, "highlight").filter((row) => row.f.kind?.[0] === "link");
    expect(cards.map((row) => row.f.articleId?.[0]).sort()).toEqual([opened.id, unread.id].sort());
    expect(cards.map((row) => row.id).sort()).toEqual([todoCardId(opened.id), todoCardId(unread.id)].sort());
    // Additive only: nothing deleted, books untouched, the quote and the highlight still there.
    expect(db.all().length).toBe(before + 2);
    expect(live(db, "book")).toHaveLength(5);
    expect(live(db, "highlight").some((row) => row.id === "q-1")).toBe(true);
    // Idempotent: a second run (or a second server start) makes nothing.
    const seq = db.seq();
    expect(migrateInboxTodos(db)).toBe(0);
    expect(db.seq()).toBe(seq);
  });
  it("a card the reader removed is not brought back by the migration", () => {
    const db = store();
    const saved = saveArticleBook(db, article("https://example.com/gone"));
    migrateInboxTodos(db);
    const t = Date.now() + 10;
    db.apply([{ kind: "highlight", id: todoCardId(saved.id), f: { deleted: [true, t] } }], t);
    expect(migrateInboxTodos(db)).toBe(0);
    expect(live(db, "highlight")).toHaveLength(0);
  });
});
