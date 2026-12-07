import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { contextWindow, estimateTokens, plainAnswer, userPrompt } from "../shared/prompts";
import { cfiFor, fileName, groupBySource, locateQuote, quoteContext, sourceMarkdown, vaultMarkdownFiles, type VaultItem } from "../shared/vault";
import { extractArticle, isChallengeResponse, isPrivate } from "../server/article";
import { DEFAULT_ROUTES, parseRoutes } from "../server/gemini";

const TEXT = "It is a truth universally acknowledged, that a single man in possession of a good fortune, must be in want of a wife. Later, another truth universally acknowledged appears.";

function item(over: Partial<VaultItem> = {}): VaultItem {
  const start = TEXT.indexOf("truth universally acknowledged");
  return {
    id: "h1",
    bookId: "b1",
    spineIndex: 0,
    start,
    end: start + 30,
    text: "truth universally acknowledged",
    chapterTitle: "Chapter 1",
    createdAt: Date.UTC(2026, 11, 2),
    ...quoteContext(TEXT, start, start + 30),
    ...over,
  };
}

describe("vault anchoring", () => {
  it("keeps exact offsets when they still hold the quote", () => {
    expect(locateQuote(TEXT, item())).toEqual({ start: 8, end: 38 });
  });

  it("re-finds the right occurrence from its context when offsets drift", () => {
    const second = TEXT.lastIndexOf("truth universally acknowledged");
    const kept = item({ start: second, end: second + 30, ...quoteContext(TEXT, second, second + 30) });
    const shifted = `Preface added later. ${TEXT}`;
    expect(locateQuote(shifted, kept)).toEqual({ start: second + 21, end: second + 51 });
  });

  it("tolerates whitespace changes and returns null when the passage is gone", () => {
    const spaced = TEXT.replace("universally acknowledged,", "universally\n  acknowledged,");
    expect(locateQuote(spaced, item({ start: 0, end: 0 }))?.start).toBe(8);
    expect(locateQuote("nothing here", item())).toBeNull();
  });

  it("writes a CFI-style locator", () => {
    expect(cfiFor(2, 10, 20)).toBe("epubcfi(/6/6!/4,:10,:20)");
  });
});

describe("markdown export", () => {
  const items = [
    item({ note: "Austen opens with irony.\nSecond line.", answer: { intent: "explain", label: "Explain simply", text: "People assume rich single men want wives." } }),
    item({ id: "h2", bookId: "a1", sourceTitle: "The Quiet Art of Attention", sourceAuthor: "Ada Marlow", sourceKind: "article", url: "https://example.com/a", chapterTitle: "The Quiet Art of Attention", createdAt: Date.UTC(2026, 11, 3) }),
  ];
  const titles = new Map([["b1", { title: "Pride and Prejudice", author: "Jane Austen", kind: "book" as const }]]);

  it("groups by source, newest first", () => {
    const sources = groupBySource(items, titles);
    expect(sources.map((source) => source.title)).toEqual(["The Quiet Art of Attention", "Pride and Prejudice"]);
    expect(sources[0].kind).toBe("article");
  });

  it("writes one Logseq/Obsidian page per source", () => {
    const [, book] = groupBySource(items, titles);
    const md = sourceMarkdown(book, "http://localhost:4731");
    expect(md).toMatch(/^---\ntitle: "Pride and Prejudice"\nauthor: "Jane Austen"\ntype: book/);
    expect(md).toContain("- > truth universally acknowledged");
    expect(md).toContain("  - Location: Chapter 1 · epubcfi(/6/2!/4,:8,:38)");
    expect(md).toContain("  - [Open in Vellum](http://localhost:4731/read/b1?hl=h1)");
    expect(md).toContain("  - Note: Austen opens with irony.\n    Second line.");
    expect(md).toContain("  - Explain simply: People assume rich single men want wives.");
    expect(md).toContain("  - Saved: [[2026-12-02]]");
    const files = vaultMarkdownFiles(groupBySource(items, titles), "http://x");
    expect(Object.keys(files).sort()).toEqual(["Pride and Prejudice.md", "The Quiet Art of Attention.md"]);
    expect(files["The Quiet Art of Attention.md"]).toContain('url: "https://example.com/a"');
    expect(fileName("A/B: C?")).toBe("A B C.md");
  });
});

describe("companion context", () => {
  it("marks the selection inside a bounded window", () => {
    const long = `${"a ".repeat(6000)}TARGET${" b".repeat(6000)}`;
    const at = long.indexOf("TARGET");
    const window = contextWindow(long, at, at + 6);
    expect(window).toContain("⟦TARGET⟧");
    expect(window.length).toBeLessThan(9_000);
    const prompt = userPrompt({ intent: "example", bookTitle: "B", bookAuthor: "A", chapterTitle: "C", selectedText: "TARGET", surroundingText: window, storySoFar: "Chapter 1: things happened." });
    expect(prompt).toContain("Story so far");
    expect(prompt).toContain("mini-story, not an explanation");
    expect(estimateTokens(prompt)).toBeLessThan(2_600);
  });
});

describe("articles", () => {
  it("extracts the readable article and drops the page chrome", () => {
    const html = readFileSync("e2e/pages/article.html", "utf8");
    const article = extractArticle(html, "https://fieldnotes.example/2026/attention");
    expect(article.title).toBe("The Quiet Art of Attention");
    expect(article.html).toContain("rarest and purest form of generosity");
    expect(article.html).not.toMatch(/<script|Subscribe|Popular/);
    expect(article.html).toContain("https://fieldnotes.example/2026/images/margin.png");
    expect(article.chars).toBeGreaterThan(600);
  });

  it("refuses pages without an article", () => {
    expect(() => extractArticle("<html><body><p>Hi</p></body></html>", "https://e.example/")).toThrow(/No readable article/);
  });

  it("refuses a short browser-check page", () => {
    const html = `<!doctype html><html><head><title>A quick browser check, then you're on your way.</title></head><body>
      <h1>A quick browser check, then you're on your way.</h1>
      <p>This is an automatic process that's usually very quick. We'll be with you again soon, and the page you asked for will load as soon as this check is done.</p>
      <p>Please wait while we make sure you are not a robot. Enable JavaScript and cookies if this screen does not continue on its own. Thanks for your patience during this browser check.</p>
    </body></html>`;
    expect(() => extractArticle(html, "https://www.psychologytoday.com/us/blog/adaptation/201703/how-to-be-less-awkward-at-ending-small-talk")).toThrow(/No readable article/);
    expect(isChallengeResponse(403, { get: (name: string) => name.toLowerCase() === "cf-mitigated" ? "challenge" : null })).toBe(true);
    expect(isChallengeResponse(200, { get: () => null })).toBe(false);
    const long = `<!doctype html><html><head><title>How websites use captcha</title></head><body><article><h1>How websites use captcha</h1>${"<p>People discuss how sites verify you are human and what a captcha does in practice, at useful length. ".repeat(80)}</p></article></body></html>`;
    const article = extractArticle(long, "https://example.com/captcha-essay");
    expect(article.title).toMatch(/captcha/i);
    expect(article.chars).toBeGreaterThan(1500);
  });

  it("knows private addresses", () => {
    expect(["127.0.0.1", "10.1.2.3", "192.168.1.1", "172.20.0.1", "169.254.169.254", "::1", "::ffff:127.0.0.1"].every(isPrivate)).toBe(true);
    expect(isPrivate("93.184.216.34")).toBe(false);
  });
});

describe("gemini config", () => {
  it("prefers VELLUM_GEMINI_API_KEY, then GEMINI_API_KEY", async () => {
    const saved = { v: process.env.VELLUM_GEMINI_API_KEY, g: process.env.GEMINI_API_KEY };
    const { apiKey, keySource, DEFAULT_MODEL } = await import("../server/gemini");
    process.env.VELLUM_GEMINI_API_KEY = "v-key";
    process.env.GEMINI_API_KEY = "g-key";
    expect(apiKey()).toBe("v-key");
    expect(keySource()).toBe("VELLUM_GEMINI_API_KEY");
    delete process.env.VELLUM_GEMINI_API_KEY;
    expect(apiKey()).toBe("g-key");
    delete process.env.GEMINI_API_KEY;
    expect(keySource()).toBe("none");
    expect(DEFAULT_MODEL).toBe("gemini-3.8-flash");
    if (saved.v !== undefined) process.env.VELLUM_GEMINI_API_KEY = saved.v;
    if (saved.g !== undefined) process.env.GEMINI_API_KEY = saved.g;
  });
});

describe("plainAnswer", () => {
  it("strips markdown and openers", () => {
    expect(plainAnswer("Here, the author says *Profession* is **key**.")).toBe("The author says Profession is key.");
    expect(plainAnswer("Mr. Bennet's 2*3 rule")).toBe("Mr. Bennet's 2*3 rule");
  });
});

describe("per-chip model routing", () => {
  it("routes listed chips and falls back for the rest", () => {
    const route = parseRoutes(DEFAULT_ROUTES, { model: "gemini-3.8-flash", thinking: "LOW" });
    expect(route("meaning")).toEqual({ model: "gemini-3.5-flash-lite", thinking: "MINIMAL" });
    expect(route("learn").model).toBe("gemini-3.6-flash");
    expect(route("summary")).toEqual({ model: "gemini-3.8-flash", thinking: "LOW" });
    expect(parseRoutes("example=m-x", { model: "m", thinking: "LOW" })("example")).toEqual({ model: "m-x", thinking: "LOW" });
  });
});

import { mimeOf } from "../src/formats/epub/html";
describe("epub asset types", () => {
  it("gives blobs a type, SVG above all", () => {
    expect(mimeOf("OEBPS/Images/Fig.SVG")).toBe("image/svg+xml");
    expect(mimeOf("a/b.jpeg")).toBe("image/jpeg");
    expect(mimeOf("noext")).toBe("");
  });
});
