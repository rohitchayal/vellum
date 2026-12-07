import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { boundSurrounding, contextWindow, LATER_AFTER, NEEDS_LATER, systemPrompt, userPrompt } from "../shared/prompts";

/**
 * Spoiler-safe answers (ERE-32): an AI answer only ever sees text up to the reader's position. These tests run the real
 * server code against a fake Gemini on a port of its own and look at what actually reaches "Gemini".
 */

const BEFORE = "Mónica arrived at the clinic on a grey Tuesday and Alina waited by the window. ";
const SEL = "Mónica";
const LATER = "Over the next weeks Mónica becomes an experienced guide in navigating childhood disabilities. SPOILER-ENDING-MARKER";
const CHAPTER = `${BEFORE}${SEL}${LATER}`;
const start = BEFORE.length;
const end = start + SEL.length;

let fake: Server;
let companionResponse: (raw: unknown) => Response;
type Upstream = { system: string; prompt: string };
let seen: Upstream[] = [];
let script: string[][] = [];

beforeAll(async () => {
  fake = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      const parsed = JSON.parse(body || "{}");
      seen.push({ system: parsed.systemInstruction?.parts?.[0]?.text || "", prompt: parsed.contents?.[0]?.parts?.[0]?.text || "" });
      const parts = script.shift() || ["Mónica is a woman who has just arrived at the clinic, so far."];
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const text of parts) res.write(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: "" }] } }], usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 12 } })}\n\n`);
      res.end();
    });
  });
  await new Promise<void>((done) => fake.listen(0, "127.0.0.1", done));
  process.env.VELLUM_GEMINI_ORIGIN = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
  process.env.VELLUM_GEMINI_API_KEY = "fake-test-key";
  process.env.GEMINI_API_KEY = "";
  process.env.VELLUM_ANSWER_CACHE = "1";
  ({ companionResponse } = await import("../server/gemini"));
});

afterAll(() => new Promise<void>((done) => { fake.close(() => done()); fake.closeAllConnections?.(); }));
beforeEach(() => { seen = []; script = []; });

async function events(response: Response): Promise<Record<string, unknown>[]> {
  const text = await response.text();
  return text.split("\n\n").map((part) => part.split("\n").find((line) => line.startsWith("data:"))).filter((line): line is string => Boolean(line)).map((line) => JSON.parse(line.slice(5)));
}
const answerOf = (list: Record<string, unknown>[]) => list.map((item) => String(item.delta || "")).join("");

// A fresh chapter title per request keeps an earlier test's cached answer from standing in for the upstream call.
let serial = 0;
function request(over: Record<string, unknown> = {}) {
  return {
    intent: "meaning", bookTitle: "Still Born", bookAuthor: "Guadalupe Nettel", chapterTitle: `XIV-${serial++}`, selectedText: SEL,
    surroundingText: contextWindow(CHAPTER, start, end), canAskLater: true, ...over,
  };
}

describe("what is sent", () => {
  it("the default window ends at the selection and Show anyway adds what follows", () => {
    const bounded = contextWindow(CHAPTER, start, end);
    expect(bounded.endsWith(`⟦${SEL}⟧`)).toBe(true);
    expect(bounded).not.toContain("SPOILER-ENDING-MARKER");
    expect(bounded).not.toContain("experienced guide");
    const later = contextWindow(CHAPTER, start, end, 2500, LATER_AFTER);
    expect(later).toContain("experienced guide");
  });

  it("book text that happens to contain the marker characters cannot move the bound", () => {
    const window = contextWindow("before ⟧ ⟦ word after", 12, 16);
    expect(window.indexOf("⟧")).toBe(window.lastIndexOf("⟧"));
  });

  it("the prompt drops anything after the marker even if a client sends it", () => {
    const hostile = contextWindow(CHAPTER, start, end, 5200, LATER_AFTER);
    const prompt = userPrompt({ intent: "explain", bookTitle: "B", bookAuthor: "A", chapterTitle: "C", selectedText: SEL, surroundingText: hostile });
    expect(prompt).toContain(`⟦${SEL}⟧`);
    expect(prompt).not.toContain("SPOILER-ENDING-MARKER");
    expect(prompt).not.toContain("experienced guide");
    expect(boundSurrounding("no marker here, only later text", false)).toBe("");
  });

  it("reaches Gemini without a word after the selection, even from a client that sends it", async () => {
    for (const surroundingText of [contextWindow(CHAPTER, start, end), contextWindow(CHAPTER, start, end, 5200, LATER_AFTER)]) {
      seen = [];
      const list = await events(companionResponse(request({ surroundingText, selectedText: SEL, question: undefined, intent: "explain" })));
      expect(list.at(-1)?.done).toBe(true);
      expect(seen).toHaveLength(1);
      const sent = `${seen[0].system}\n${seen[0].prompt}`;
      expect(sent).toContain("Mónica arrived at the clinic");
      expect(sent).not.toContain("SPOILER-ENDING-MARKER");
      expect(sent).not.toContain("experienced guide");
      expect(sent).not.toContain("navigating childhood disabilities");
    }
  });

  it("forbids the model's own memory of the book and any foreshadowing", async () => {
    await events(companionResponse(request({ intent: "freeform", question: "Who is Mónica?" })));
    const system = seen[0].system;
    expect(system).toContain("SPOILER RULE");
    expect(system).toMatch(/Do not use anything you remember about this book/);
    expect(system).toMatch(/Never speculate about, hint at or foreshadow/);
    expect(seen[0].prompt).toMatch(/the reader has read nothing after it/);
  });

  it("follow-ups, character questions and chat are bounded the same way", async () => {
    for (const intent of ["followup", "freeform", "why", "learn", "author-intent", "example"]) {
      seen = [];
      await events(companionResponse(request({ intent, question: "who is she?", history: [{ q: "Meaning", a: "A woman at the clinic." }], surroundingText: contextWindow(CHAPTER, start, end, 5200, LATER_AFTER) })));
      expect(`${seen[0].system}${seen[0].prompt}`, intent).not.toContain("SPOILER-ENDING-MARKER");
    }
  });

  it("with no selection the window ends where the reader's page ends", async () => {
    const atPage = BEFORE.length;
    await events(companionResponse(request({ intent: "freeform", selectedText: "", question: "What is happening?", surroundingText: contextWindow(CHAPTER, atPage, atPage, 5200, LATER_AFTER) })));
    expect(seen[0].prompt).not.toContain("SPOILER-ENDING-MARKER");
    expect(seen[0].prompt).toContain("⟦⟧");
  });
});

describe("the spoiler warning", () => {
  it("answers with a needsLater flag, and no text, when the earlier text cannot answer", async () => {
    script = [["NEEDS_", "LATER_TEXT"]];
    const list = await events(companionResponse(request({ intent: "freeform", question: "What happens to Alina at the end?" })));
    expect(answerOf(list)).toBe("");
    const done = list.at(-1)!;
    expect(done.needsLater).toBe(true);
    expect(done.done).toBe(true);
    expect(seen[0].system).toContain(NEEDS_LATER);
  });

  it("does not hold back a normal answer that starts like the flag", async () => {
    script = [["N", "ot much is said about her yet; ", "she has just arrived."]];
    const list = await events(companionResponse(request({ intent: "explain", selectedText: "She", surroundingText: "She just arrived ⟦She⟧" })));
    expect(answerOf(list)).toBe("Not much is said about her yet; she has just arrived.");
    expect(list.some((item) => item.needsLater)).toBe(false);
  });

  it("only asks for the flag from clients that can show the warning, and never for word lookups", async () => {
    await events(companionResponse(request({ intent: "explain", canAskLater: false })));
    expect(seen[0].system).not.toContain(NEEDS_LATER);
    seen = [];
    await events(companionResponse(request({ intent: "meaning", dictionary: "a name", surroundingText: "Mónica arrived ⟦Mónica⟧" })));
    expect(seen[0].system).not.toContain(NEEDS_LATER);
    expect(systemPrompt({ canAskLater: true, intent: "synonyms" })).not.toContain(NEEDS_LATER);
    expect(systemPrompt({ canAskLater: true, intent: "explain" })).toContain(NEEDS_LATER);
  });

  it("Show anyway sends the later text, says so to the model, and does not reuse the bounded answer", async () => {
    script = [["NEEDS_LATER_TEXT"], ["She later becomes a guide for Alina."]];
    const bounded = request({ intent: "freeform", question: "Who does Mónica become?" });
    const first = await events(companionResponse(bounded));
    expect(first.at(-1)?.needsLater).toBe(true);
    const later = await events(companionResponse({ ...bounded, allowLater: true, surroundingText: contextWindow(CHAPTER, start, end, 2500, LATER_AFTER) }));
    expect(answerOf(later)).toBe("She later becomes a guide for Alina.");
    expect(later.some((item) => item.needsLater)).toBe(false);
    expect(seen).toHaveLength(2);
    expect(seen[1].prompt).toContain("experienced guide");
    expect(seen[1].system).toMatch(/chosen to see spoilers/);
    expect(seen[1].system).not.toContain(NEEDS_LATER);
  });

  it("a bounded request cannot be switched to later text by a stray flag value", async () => {
    await events(companionResponse(request({ intent: "explain", allowLater: "true", surroundingText: contextWindow(CHAPTER, start, end, 5200, LATER_AFTER) })));
    expect(seen[0].prompt).not.toContain("SPOILER-ENDING-MARKER");
  });
});

describe("cache", () => {
  it("is keyed by the position bound: a later position is asked again, the same one is not", async () => {
    const early = request({ chapterTitle: "cache-a", intent: "explain", surroundingText: "Mónica arrived. ⟦Mónica⟧", selectedText: "Mónica", question: undefined });
    const late = request({ chapterTitle: "cache-a", intent: "explain", surroundingText: "Mónica arrived. She stayed a month. ⟦Mónica⟧", selectedText: "Mónica", question: undefined });
    script = [["First answer."], ["Second answer."]];
    expect(answerOf(await events(companionResponse(early)))).toBe("First answer.");
    expect(answerOf(await events(companionResponse(late)))).toBe("Second answer.");
    expect(seen).toHaveLength(2);
    expect(answerOf(await events(companionResponse(early)))).toBe("First answer.");
    expect(seen).toHaveLength(2);
  });

  it("remembers that the earlier text could not answer, and keeps Show anyway apart", async () => {
    const asked = request({ chapterTitle: "cache-b", intent: "freeform", question: "How does it end, exactly?" });
    script = [["NEEDS_LATER_TEXT"], ["It ends in the clinic."]];
    expect((await events(companionResponse(asked))).at(-1)?.needsLater).toBe(true);
    const again = await events(companionResponse(asked));
    expect(again.at(-1)?.needsLater).toBe(true);
    expect(again.at(-1)?.cached).toBe(true);
    expect(seen).toHaveLength(1);
    const forced = await events(companionResponse({ ...asked, allowLater: true }));
    expect(answerOf(forced)).toBe("It ends in the clinic.");
    expect(seen).toHaveLength(2);
  });
});
