import { describe, expect, it } from "vitest";
import { decodeStroke, encodeStroke, inkBounds, simplify, strokePath, type InkPoint } from "../shared/ink";
import { MAX_TURNS, userPrompt, type CompanionRequest } from "../shared/prompts";
import { sourceMarkdown, tagsOf, groupBySource, type VaultItem } from "../shared/vault";
import { createIndex, docOf, markParts, parseQuery, search, snippet } from "../src/vault/search";
import { DEFAULT_ROUTES, parseRoutes } from "../server/gemini";

describe("ink encoding", () => {
  it("round-trips strokes at half-pixel precision with 16 pressure steps", () => {
    const stroke: InkPoint[] = [[10, 20, 0.5], [12.4, 21.1, 0.62], [30.25, -4.75, 1], [-8, 3, 0]];
    const back = decodeStroke(encodeStroke(stroke));
    expect(back).toHaveLength(stroke.length);
    back.forEach(([x, y, p], i) => {
      expect(Math.abs(x - stroke[i][0])).toBeLessThanOrEqual(0.25);
      expect(Math.abs(y - stroke[i][1])).toBeLessThanOrEqual(0.25);
      expect(Math.abs(p - stroke[i][2])).toBeLessThanOrEqual(1 / 30);
    });
  });
  it("is compact: a 200-point stroke stays well under 1 KB", () => {
    const stroke: InkPoint[] = Array.from({ length: 200 }, (_, i) => [100 + i * 1.5, 50 + Math.sin(i / 8) * 12, 0.4 + (i % 10) / 40]);
    expect(encodeStroke(stroke).length).toBeLessThan(1000);
    expect(encodeStroke(stroke)).toMatch(/^[A-Za-z0-9_-]+$/);
  });
  it("simplify drops points closer than the threshold but keeps ends", () => {
    const dense: InkPoint[] = Array.from({ length: 50 }, (_, i) => [i * 0.2, 0, 0.5]);
    const thin = simplify(dense);
    expect(thin.length).toBeLessThan(15);
    expect(thin[0]).toEqual(dense[0]);
    expect(thin[thin.length - 1]).toEqual(dense[dense.length - 1]);
  });
  it("bounds and paths", () => {
    const ink = { strokes: [encodeStroke([[0, 0, 0.5], [10, 20, 0.5]]), encodeStroke([[30, 5, 0.5], [40, 6, 0.5]])] };
    expect(inkBounds(ink)).toEqual({ x: 0, y: 0, w: 40, h: 20 });
    expect(strokePath(decodeStroke(ink.strokes[0]))).toMatch(/^M/);
  });
});

describe("tags and queries", () => {
  it("finds #tags in comments and handwriting, lower-cased and unique", () => {
    expect(tagsOf("Irony here #Irony #money", "#money and #été", undefined)).toEqual(["irony", "money", "été"]);
    expect(tagsOf("email me@x.com, issue#4")).toEqual([]);
  });
  it("splits #tags from free text", () => {
    expect(parseQuery("money #Marriage  #class")).toEqual({ text: "money", tags: ["marriage", "class"] });
    expect(parseQuery("#irony")).toEqual({ text: "", tags: ["irony"] });
  });
  it("marks whole words that start with a matched term", () => {
    const parts = markParts("Fortune favours the fortunate.", ["fortun"]);
    expect(parts.filter((p) => p.hit).map((p) => p.text)).toEqual(["Fortune", "fortunate"]);
    expect(markParts("plain", [])).toEqual([{ text: "plain", hit: false }]);
  });
  it("snippets centre on the first match", () => {
    const text = `${"a ".repeat(200)}needle ${"b ".repeat(200)}`;
    const cut = snippet(text, ["needle"], 60);
    expect(cut).toContain("needle");
    expect(cut.startsWith("…")).toBe(true);
  });
});

const base = (over: Partial<VaultItem>): VaultItem => ({ id: "x", bookId: "b", spineIndex: 0, start: 0, end: 5, text: "", chapterTitle: "Chapter 1", createdAt: 0, ...over });

describe("vault search index", () => {
  const items = [
    base({ id: "a", text: "a single man in possession of a good fortune", note: "teasing the families #irony", answer: { intent: "explain", label: "Explain simply", text: "Austen opens with irony about ambitious families." }, thread: [{ q: "simpler?", a: "Rich newcomers are assumed to want wives." }] }),
    base({ id: "b", text: "It was a dark and stormy night", ink: { w: 10, h: 10, strokes: [], text: "lighthouse", createdAt: 0 } }),
    base({ id: "c", text: "the militia regiment arrived", chapterTitle: "Chapter VII" }),
  ];
  const index = createIndex();
  index.addAll(items.map((item) => docOf(item, "Pride and Prejudice", "Jane Austen")));
  const ids = (q: string) => search(index, q).map((hit) => hit.id);
  it("searches passage, comment, answer, follow-ups, handwriting, title and chapter", () => {
    expect(ids("fortune")).toEqual(["a"]);
    expect(ids("teasing")).toEqual(["a"]);
    expect(ids("ambitious")).toEqual(["a"]);
    expect(ids("newcomers")).toEqual(["a"]);
    expect(ids("lighthouse")).toEqual(["b"]);
    expect(ids("regiment vii")).toEqual(["c"]);
    expect(ids("prejudice").sort()).toEqual(["a", "b", "c"]);
  });
  it("matches prefixes and tolerates a typo", () => {
    expect(ids("lightho")).toEqual(["b"]);
    expect(ids("ambitous")).toEqual(["a"]);
    expect(ids("milita")).toEqual(["c"]);
  });
  it("combines words with AND", () => {
    expect(ids("stormy fortune")).toEqual([]);
  });
});

describe("follow-up prompt and models", () => {
  const request: CompanionRequest = {
    intent: "followup", bookTitle: "Pride and Prejudice", bookAuthor: "Jane Austen", chapterTitle: "Chapter 1",
    selectedText: "a single man", surroundingText: "It is a truth ⟦a single man⟧ in possession", question: "simpler?",
    history: [{ q: "one", a: "1" }, { q: "two", a: "2" }, { q: "three", a: "3" }, { q: "Explain simply", a: "Austen is ironic." }],
  };
  it("carries the passage, the last turns (capped) and the follow-up", () => {
    const prompt = userPrompt(request);
    expect(prompt).toContain("⟦a single man⟧");
    expect(prompt).toContain("Conversation so far about the selection");
    expect(prompt).toContain("Q: Explain simply\nA: Austen is ironic.");
    expect(prompt).not.toContain("Q: one");
    expect(prompt.match(/^Q: /gm)).toHaveLength(MAX_TURNS);
    expect(prompt).toContain("Reader's follow-up: simpler?");
  });
  it("routes follow-ups to 3.6-flash and handwriting OCR to flash-lite", () => {
    const route = parseRoutes(DEFAULT_ROUTES);
    expect(route("followup").model).toBe("gemini-3.6-flash");
    expect(route("ocr").model).toBe("gemini-3.5-flash-lite");
  });
});

describe("markdown export", () => {
  it("includes the comment, the labelled answer, the follow-up thread and the handwriting text", () => {
    const item = base({ id: "a", text: "a single man", note: "my comment #irony", answer: { intent: "explain", label: "Explain simply", text: "Austen is ironic." }, thread: [{ q: "simpler?", a: "Rich men need wives." }], ink: { w: 1, h: 1, strokes: ["AA"], text: "note", createdAt: 0 } });
    const [source] = groupBySource([item], new Map([["b", { title: "Pride and Prejudice", author: "Jane Austen", kind: "book" }]]));
    const md = sourceMarkdown(source, "https://vellum.test");
    expect(md).toContain("my comment #irony");
    expect(md).toContain("Explain simply");
    expect(md).toContain("Q: simpler?");
    expect(md).toContain("A: Rich men need wives.");
    expect(md).toContain("Handwritten note: note");
  });
});
