import type { Intent } from "./chips";

/**
 * One chip tap. Cost-efficient by design: the selection, a window of about
 * 1–2k words around it, and a short locally cached "story so far" built from
 * summaries of the chapters already read. Never the whole book.
 *
 * `contextMode` is reserved so a later "book" mode can point at a Gemini
 * cachedContents entry (keyed by bookId) for whole-book questions without
 * changing the client shape.
 */
export type CompanionRequest = {
  intent: Intent;
  bookTitle: string;
  bookAuthor: string;
  chapterTitle: string;
  selectedText: string;
  surroundingText: string;
  storySoFar?: string;
  question?: string;
  bookId?: string;
  contextMode?: "window";
};

/** Summarise one finished chapter, once, so later taps can carry it cheaply. */
export type SummaryRequest = {
  bookTitle: string;
  bookAuthor: string;
  chapterTitle: string;
  chapterText: string;
  previous?: string;
};

export const WINDOW_BEFORE = 5200; // characters, roughly 900 words
export const WINDOW_AFTER = 3600; // characters, roughly 600 words
export const SURROUNDING_MAX = 10_000;
export const STORY_MAX = 2400;
export const SUMMARY_SOURCE_MAX = 24_000; // about 4k words of a chapter

const TASK: Record<Intent, string> = {
  meaning: "Give the meaning of the selected word as it is used here.",
  sentence: "Use the selected word in one plain sentence a reader would understand.",
  synonyms: "Give up to four synonyms that could stand in for the selected word here.",
  "author-intent": "Say what the author is doing or arguing in the selected text, in the context of this book.",
  explain: "Explain the selected text in plain language.",
  learn: "Add a little context a curious reader would want, staying close to the selected text.",
  why: "Say why this passage matters in the book.",
  example: "Give one concrete, everyday example that makes the idea in the selected text clear.",
  freeform: "Answer the reader's question about the page they are on.",
};

export function systemPrompt(): string {
  return [
    "You are a calm reading companion inside a book. Your answer appears inline, next to the text, so keep the reader immersed.",
    "Answer only about the book and the passage in front of the reader.",
    "Be specific and concrete. Two to four sentences. No preamble, no 'Certainly', no headings, no markdown.",
    "Do not reveal or invent plot beyond what the passage and the story so far support.",
    "If the question cannot be answered from the passage, say what the passage itself does support.",
  ].join(" ");
}

export function userPrompt(input: CompanionRequest): string {
  const question = input.intent === "freeform" ? input.question?.trim() || "What is happening on this page?" : TASK[input.intent];
  const lines = [
    `Book: ${input.bookTitle}`,
    `Author: ${input.bookAuthor || "Unknown"}`,
    `Chapter: ${input.chapterTitle || "Unknown"}`,
  ];
  if (input.storySoFar?.trim()) lines.push(`Story so far (earlier chapters): ${clip(input.storySoFar, STORY_MAX)}`);
  lines.push(
    `Selected text: ${clip(input.selectedText, 700) || "(the page, no particular phrase)"}`,
    `Surrounding passage (the selection is marked ⟦like this⟧): ${clip(input.surroundingText, SURROUNDING_MAX)}`,
    `Task: ${question}`,
  );
  return lines.join("\n");
}

export function summarySystemPrompt(): string {
  return "You write terse running summaries of books for a reading companion. Plain prose, no markdown, no spoilers beyond the text given.";
}

export function summaryPrompt(input: SummaryRequest): string {
  return [
    `Book: ${input.bookTitle} by ${input.bookAuthor || "Unknown"}`,
    input.previous?.trim() ? `Summary before this chapter: ${clip(input.previous, STORY_MAX)}` : "",
    `Chapter: ${input.chapterTitle}`,
    `Chapter text: ${clip(input.chapterText, SUMMARY_SOURCE_MAX)}`,
    "Task: In at most 70 words, summarise what this chapter adds: key people, events, arguments, and terms a reader may ask about later.",
  ].filter(Boolean).join("\n");
}

/** Build the window around a selection inside the whole chapter's text. */
export function contextWindow(text: string, start: number, end: number, before = WINDOW_BEFORE, after = WINDOW_AFTER): string {
  const from = Math.max(0, start - before);
  const to = Math.min(text.length, end + after);
  const head = text.slice(from, start);
  const body = text.slice(start, end);
  const tail = text.slice(end, to);
  const trim = (value: string) => value.replace(/\s+/g, " ");
  return `${from > 0 ? "… " : ""}${trim(head)}⟦${trim(body)}⟧${trim(tail)}${to < text.length ? " …" : ""}`.trim();
}

/** Rough input token estimate (≈4 characters per token for English prose). */
export function estimateTokens(...parts: string[]): number {
  return Math.ceil(parts.reduce((sum, part) => sum + part.length, 0) / 4);
}

export function clip(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1).trim()}…`;
}
