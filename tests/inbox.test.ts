import { describe, expect, it } from "vitest";
import { classify, inboxCard, linkLabel } from "../shared/inbox";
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
    expect(a).toMatchObject({ bookId: INBOX_ID, kind: "quote", chapterTitle: "Quote", text: "Attention is generosity.\n\n#attention" });
    expect(a.note).toBeUndefined();
    const [inbox] = groupBySource([a, b, c]);
    expect(inbox).toMatchObject({ id: INBOX_ID, title: "Inbox", kind: "inbox" });
    expect(inbox.items.map((item) => item.id)).toEqual(["i3", "i2", "i1"]);
    const md = sourceMarkdown(inbox, "https://v.example");
    expect(md).toContain("- Margins are a conversation");
    expect(md).toContain("- [On Slow Reading](https://example.com/slow)");
    expect(md).toContain("- > Attention is generosity.\n  - Source: Simone Weil\n  - #attention");
    expect(md).not.toContain("Open in Vellum");
    expect(md).not.toContain("source:");
  });
});

describe("linkLabel", () => {
  it("keeps a real page title", () => {
    expect(linkLabel("The Quiet Art of Attention", "https://example.com/a")).toBe("The Quiet Art of Attention");
  });
  it("turns a bare address into a domain and a short path", () => {
    const url = `https://www.quora.com/${"What-are-the-habits-of-people-who-learn-Math-".repeat(5)}Dispatch?share=a925b6ee&srid=uWRk6`;
    const label = linkLabel(url, url);
    expect(label.startsWith("quora.com/What-are-the-habits")).toBe(true);
    expect(label.endsWith("…")).toBe(true);
    expect(label.length).toBeLessThanOrEqual(60);
    expect(label).not.toContain("share=");
  });
  it("shows just the domain for a home page", () => {
    expect(linkLabel("https://www.example.com/")).toBe("example.com");
  });
});

describe("linkLabel, server fallback titles", () => {
  it("shortens a host/path title the server made for a page that would not load", () => {
    const title = `quora.com/${"What-are-the-habits-of-people-who-learn-Math-".repeat(4)}Dispatch`;
    const label = linkLabel(title, `https://www.${title}?share=1`);
    expect(label.startsWith("quora.com/What-are")).toBe(true);
    expect(label.length).toBeLessThanOrEqual(60);
  });
});
