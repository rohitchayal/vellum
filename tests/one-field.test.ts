import { describe, expect, it } from "vitest";
import { inboxCard, readCapture } from "../shared/inbox";
import { isOneField, mergeOneField, tagsOf, writing, INBOX_ID } from "../shared/vault";
import { connections, linkWorld, linksOf } from "../shared/links";

const old = (over: Record<string, unknown> = {}) => ({ id: "n1", bookId: INBOX_ID, kind: "idea", text: "Slow reading", note: "see [[Attention]] #slow", createdAt: 1, updatedAt: 1, ...over }) as never as Parameters<typeof mergeOneField>[0];

describe("one-field notes", () => {
  it("knows which cards are one field", () => {
    expect(isOneField({ bookId: INBOX_ID, kind: "idea" })).toBe(true);
    expect(isOneField({ bookId: INBOX_ID, kind: "quote" })).toBe(true);
    expect(isOneField({ bookId: INBOX_ID, kind: "link" })).toBe(false);
    expect(isOneField({ bookId: "book-1", kind: undefined })).toBe(false);
  });

  it("reads #tags and [[links]] from the body of a one-field note, and from comments elsewhere", () => {
    expect(tagsOf(...writing({ bookId: INBOX_ID, kind: "idea", text: "Close reading #attention\nmore [[Weil]]" }))).toEqual(["attention"]);
    expect(linksOf(...writing({ bookId: INBOX_ID, kind: "quote", text: "x [[Weil]]" }))).toEqual(["Weil"]);
    // A book passage's own words never count as tags; its comment does.
    expect(tagsOf(...writing({ bookId: "b", text: "a #hash in a book", note: "#mine" }))).toEqual(["mine"]);
  });

  it("merges an old comment into the body: text, blank line, comment; nothing lost; runs once", () => {
    const merged = mergeOneField(old(), 50)!;
    expect(merged.text).toBe("Slow reading\n\nsee [[Attention]] #slow");
    expect(merged.note).toBeUndefined();
    expect(merged.updatedAt).toBe(50);
    expect(mergeOneField(merged)).toBeNull();
    // A device that merged already and synced the text: the same comment is not added twice.
    expect(mergeOneField(old({ text: "Slow reading\n\nsee [[Attention]] #slow" }))!.text).toBe("Slow reading\n\nsee [[Attention]] #slow");
  });

  it("leaves links, photos, voice, book passages and purged cards alone", () => {
    expect(mergeOneField(old({ kind: "link" }))).toBeNull();
    expect(mergeOneField(old({ kind: "image" }))).toBeNull();
    expect(mergeOneField(old({ bookId: "book-1" }))).toBeNull();
    expect(mergeOneField(old({ purged: true }))).toBeNull();
    // A quote read from a photo keeps its caption as a comment.
    expect(mergeOneField(old({ kind: "quote", image: "img-1" }))).toBeNull();
    // Cards in the Bin are merged too, so restoring one shows everything.
    expect(mergeOneField(old({ deleted: true }))!.text).toContain("#slow");
    // An empty comment is just dropped.
    expect(mergeOneField(old({ note: "  " }))!.text).toBe("Slow reading");
    expect(mergeOneField(old({ note: undefined }))).toBeNull();
  });

  it("new ideas and quotes keep everything in one field (the iPhone Shortcut still sends a comment)", () => {
    const idea = inboxCard({ kind: "idea", text: "A thought", note: "#later" }, "a", 1);
    expect(idea.text).toBe("A thought\n\n#later");
    expect(idea.note).toBeUndefined();
    const link = inboxCard({ kind: "link", text: "Title", url: "https://example.com", note: "#read" }, "b", 1);
    expect(link.note).toBe("#read");
  });

  it("reads the one capture field", () => {
    expect(readCapture("")).toBeNull();
    expect(readCapture("https://example.com/a\nworth it #web")).toEqual({ kind: "link", url: "https://example.com/a", note: "worth it #web" });
    expect(readCapture("just a thought\nand another line #x")).toEqual({ kind: "idea", text: "just a thought\nand another line #x" });
    expect(readCapture("“Attention is the rarest form of generosity.” — Simone Weil\n\nwhy it matters #attention", true)).toEqual({
      kind: "quote", text: "Attention is the rarest form of generosity.\n\nwhy it matters #attention", attribution: "Simone Weil",
    });
  });

  it("[[links]] in a one-field body connect cards", () => {
    const cards = [
      { id: "a", bookId: INBOX_ID, kind: "idea", text: "Attention and care", createdAt: 1 },
      { id: "b", bookId: INBOX_ID, kind: "idea", text: "more on [[Attention and care]] #care", createdAt: 2 },
    ];
    expect(connections(cards as never).get("a")?.length).toBeGreaterThan(0);
    expect(linkWorld(cards as never).tags.map((t) => t.tag)).toEqual(["care"]);
  });
});
