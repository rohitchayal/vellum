import { describe, expect, it } from "vitest";
import { articleInLibrary, DONE, inboxOrder, inVault, isTodo, isWatched, nextProgress, progressOf, shelfStage, STARTED, videoFraction, videoStage } from "../shared/todo";

const link = (id: string, extra: Record<string, unknown> = {}) => ({ id, bookId: "inbox", kind: "link" as const, url: "https://example.com/" + id, createdAt: 0, ...extra });
const video = (id: string, extra: Record<string, unknown> = {}) => link(id, { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", ...extra });

describe("Inbox to-do pile: the 5% move rule", () => {
  it("a shared link stays in the Inbox until it is 5% read or watched, then leaves it", () => {
    expect(STARTED).toBe(0.05);
    expect(isTodo(link("a"))).toBe(true);
    expect(isTodo(link("a", { progress: 0.01 }))).toBe(true); // a tap open is not a start
    expect(isTodo(link("a", { progress: 0.049 }))).toBe(true);
    expect(isTodo(link("a", { progress: 0.05 }))).toBe(false);
    expect(isTodo(video("v", { progress: 0.3 }))).toBe(false);
    // An article saved from the link counts with its own reading progress.
    expect(isTodo(link("a"), 0.06)).toBe(false);
    expect(progressOf(link("a", { progress: 0.2 }), 0.6)).toBe(0.6);
  });
  it("an untouched video is only in the Inbox; started it is Watching; at the end it is Finished", () => {
    expect(videoStage(video("v"))).toBeNull();
    expect(videoStage(video("v", { progress: 0.04 }))).toBeNull();
    expect(videoStage(video("v", { progress: 0.05 }))).toBe("watching");
    expect(videoStage(video("v", { progress: 0.99 }))).toBe("watching");
    expect(videoStage(video("v", { progress: 1 }))).toBe("finished");
    expect(videoStage(link("a", { progress: 1 }))).toBeNull(); // not a video
    expect(isWatched(video("v", { progress: 1 }))).toBe(true);
  });
  it("Mark as finished / unfinished works on videos like a book's read mark", () => {
    expect(videoStage(video("v", { progress: 0.2, read: true }))).toBe("finished");
    expect(videoStage(video("v", { progress: 1, read: false }))).toBe("watching");
    expect(isTodo(video("v", { read: true }))).toBe(false);
  });
  it("an article leaves the Inbox once opened and loaded in Vellum, and waits in Library > Unread until 5%", () => {
    const article = link("a", { articleId: "a-1" });
    expect(isTodo(article, 0.01, false)).toBe(true); // never opened: still in the Inbox
    expect(isTodo(article, 0.01, true)).toBe(false); // opened and loaded: Library > Unread
    expect(isTodo(video("v", { progress: 0.01 }), undefined, true)).toBe(true); // videos are unchanged
    expect(articleInLibrary({ kind: "article", progress: 0.01, openedAt: 5 })).toBe(true);
    expect(shelfStage({ kind: "article", progress: 0.01, openedAt: 5 })).toBe("unread");
    expect(shelfStage({ kind: "article", progress: 0.05, openedAt: 5 })).toBe("reading");
  });
  it("articles never opened stay out of the Library until 5% read", () => {
    expect(articleInLibrary({ kind: "article", progress: 0 })).toBe(false);
    expect(articleInLibrary({ kind: "article", progress: 0.04 })).toBe(false);
    expect(articleInLibrary({ kind: "article", progress: 0.05 })).toBe(true);
    expect(articleInLibrary({ kind: "article", progress: 0, read: true })).toBe(true);
    expect(articleInLibrary({ kind: "book", progress: 0 })).toBe(true);
    expect(shelfStage({ kind: "article", progress: 0.3 })).toBe("reading");
    expect(shelfStage({ kind: "article", progress: 1, read: false })).toBe("reading");
    expect(shelfStage({ kind: "book", progress: 0 })).toBe("unread");
    expect(shelfStage({ kind: "book", progress: 0.5, read: false })).toBe("unread");
  });
});

describe("the finish rule (100%: the end)", () => {
  it("finishes at the end, not at 95%", () => {
    expect(DONE).toBe(1);
    expect(shelfStage({ kind: "article", progress: 0.95 })).toBe("reading");
    expect(shelfStage({ kind: "article", progress: 0.99 })).toBe("finished"); // the last page
    expect(shelfStage({ kind: "book", progress: 0.96 })).toBe("reading");
    expect(shelfStage({ kind: "book", progress: 0.4, read: true })).toBe("finished");
  });
  it("a video is at its end within a second of its length", () => {
    expect(videoFraction(599.2, 600)).toBe(1);
    expect(videoFraction(570, 600)).toBe(0.95);
    expect(videoFraction(10, 0)).toBe(0);
  });
  it("progress only moves forward, in steps worth syncing, and always records 5% and the end", () => {
    expect(nextProgress(undefined, 0.01)).toBeNull();
    expect(nextProgress(0.04, 0.05)).toBe(0.05);
    expect(nextProgress(0.5, 0.3)).toBeNull();
    expect(nextProgress(0.99, 0.995)).toBeNull();
    expect(nextProgress(0.99, 1)).toBe(1);
  });
});

describe("Inbox order and the Vault", () => {
  it("pinned first (latest pin on top), then newest first", () => {
    const rows = [link("old", { createdAt: 1 }), link("new", { createdAt: 5 }), link("pin1", { createdAt: 2, pinnedAt: 10 }), link("pin2", { createdAt: 0, pinnedAt: 20 }), link("mid", { createdAt: 3 })];
    expect(inboxOrder(rows).map((r) => r.id)).toEqual(["pin2", "pin1", "new", "mid", "old"]);
    // Unpinning (pinnedAt 0) puts it back among the rest by date.
    expect(inboxOrder([link("a", { createdAt: 1, pinnedAt: 0 }), link("b", { createdAt: 2 })]).map((r) => r.id)).toEqual(["b", "a"]);
  });
  it("notes, quotes and photos never sit in the Inbox; they are in the Vault", () => {
    for (const kind of ["idea", "quote", "image", "voice", "file"] as const) {
      const item = { bookId: "inbox", kind, createdAt: 0 };
      expect(isTodo(item)).toBe(false);
      expect(inVault(item)).toBe(true);
    }
    expect(inVault({ bookId: "book-1", createdAt: 0 })).toBe(true);
    expect(inVault(link("a"))).toBe(false);
    expect(inVault(link("a", { note: "my take #idea" }))).toBe(true);
    expect(inVault(link("a", { deleted: true, note: "x" }))).toBe(false);
  });
});
