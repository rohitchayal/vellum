import { describe, expect, it } from "vitest";
import { classify, inboxCard } from "../shared/inbox";
import { groupBySource, sourceMarkdown, INBOX_ID } from "../shared/vault";

describe("Vault inbox", () => {
  it("tells links, quotes and ideas apart", () => {
    expect(classify("https://example.com/a?b=1")).toEqual({ kind: "link", url: "https://example.com/a?b=1" });
    expect(classify("  www.example.org/x ")).toEqual({ kind: "link", url: "https://www.example.org/x" });
    expect(classify("“Attention is the rarest form of generosity.” — Simone Weil")).toEqual({ kind: "quote", text: "Attention is the rarest form of generosity.", attribution: "Simone Weil" });
    expect(classify("Reading is thinking with someone else's head.\n— Schopenhauer", true)).toEqual({ kind: "quote", text: "Reading is thinking with someone else's head.", attribution: "Schopenhauer" });
    expect(classify("Some pasted paragraph.", true)).toEqual({ kind: "quote", text: "Some pasted paragraph." });
    expect(classify("idea: margins as a second brain")).toEqual({ kind: "idea", text: "idea: margins as a second brain" });
    expect(classify("see https://x.com and more")).toMatchObject({ kind: "idea" });
    expect(classify("   ")).toBeNull();
  });
  it("makes an inbox card that groups under Inbox and exports cleanly", () => {
    const a = inboxCard({ kind: "quote", text: "Attention is generosity.", attribution: "Simone Weil", note: "#attention" }, "i1", 1000);
    const b = inboxCard({ kind: "link", text: "On Slow Reading", url: "https://example.com/slow", siteName: "example.com", excerpt: "Why slow." }, "i2", 2000);
    const c = inboxCard({ kind: "idea", text: "Margins are a conversation" }, "i3", 3000);
    expect(a).toMatchObject({ bookId: INBOX_ID, kind: "quote", chapterTitle: "Quote", note: "#attention" });
    const [inbox] = groupBySource([a, b, c]);
    expect(inbox).toMatchObject({ id: INBOX_ID, title: "Inbox", kind: "inbox" });
    expect(inbox.items.map((item) => item.id)).toEqual(["i3", "i2", "i1"]);
    const md = sourceMarkdown(inbox, "https://v.example");
    expect(md).toContain("- Margins are a conversation");
    expect(md).toContain("- [On Slow Reading](https://example.com/slow)");
    expect(md).toContain("- > Attention is generosity.\n  - Source: Simone Weil");
    expect(md).not.toContain("Open in Vellum");
    expect(md).not.toContain("source:");
  });
});
