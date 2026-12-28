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
  /**
   * Spoiler safety. By default the passage ends at the selection (the reader's position) and nothing after it is
   * ever sent. `allowLater` is the reader's explicit "Show anyway": the passage then also carries text after the
   * selection. `canAskLater` says this client can show the spoiler warning, so the model may answer with the
   * NEEDS_LATER_TEXT sentinel instead of guessing (older clients never get it).
   */
  allowLater?: boolean;
  canAskLater?: boolean;
  /** Meaning: the offline dictionary line already shown, so the model adds only the nuance. */
  dictionary?: string;
  /** The reader's own comment on this saved highlight, when there is one. */
  note?: string;
  /** Follow-up: earlier questions and answers about this selection (at most MAX_TURNS). */
  history?: { q: string; a: string }[];
};

export const MAX_TURNS = 3;

/** Summarise one finished chapter, once, so later taps can carry it cheaply. */
export type SummaryRequest = {
  bookTitle: string;
  bookAuthor: string;
  chapterTitle: string;
  chapterText: string;
  previous?: string;
};

export const WINDOW_BEFORE = 5200; // characters, roughly 900 words, all of it before the reader's position
/** After "Show anyway" only: the text after the selection, and a shorter look back so the passage stays under SURROUNDING_MAX. */
export const LATER_BEFORE = 2500;
export const LATER_AFTER = 6000; // characters, roughly 1000 words
/** What the model says (and nothing else) when the earlier text cannot answer the question. */
export const NEEDS_LATER = "NEEDS_LATER_TEXT";
export const LEXICAL: Intent[] = ["meaning", "sentence", "synonyms"];
export const SURROUNDING_MAX = 10_000;
export const STORY_MAX = 2400;
export const SUMMARY_SOURCE_MAX = 24_000; // about 4k words of a chapter

// Round 2 tuning: each chip has its own job and length, so answers stop
// repeating each other and stay short enough to read inline.
const TASK: Record<Intent, string> = {
  meaning: "Define the selected word or short phrase as it is used here, in one or two short sentences (under 35 words). Start with the meaning itself. If it is a person's name or a place, say who or what it is only as far as the text given shows, and if it has not said much, say so plainly.",
  sentence: "Use the selected word in one plain sentence a reader would understand.",
  synonyms: "Give up to four synonyms that could stand in for the selected word here, comma-separated, then nothing else.",
  "author-intent": "Say the author's point or subtext in the selected text and why it matters here. Two or three sentences, under 60 words. Do not paraphrase or retell the passage, and do not stretch to themes the given text does not show.",
  explain: "Explain the selected passage in plain English, as to a smart 14-year-old. Two or three short sentences, under 60 words.",
  learn: "Give outside historical, cultural, or conceptual background that the text takes for granted but does not explain. Tie that background to the selected text. Write exactly two short parts: start with 'Background:' for the outside knowledge (one or two sentences, well-established facts only), then 'In the text:' with one sentence tying it to this passage. Under 70 words in total.",
  why: "Say why this passage matters in the book, in under 50 words.",
  example: "Give one concrete, vivid, everyday scenario that shows the idea in action — a mini-story, not an explanation. Start with 'Picture this:' or 'Say you…'. One to three sentences, under 60 words, grounded in the selected passage. Do not restate or paraphrase the idea as a general claim; show a specific person in a specific moment. This must be clearly different from a simple explanation.",
  freeform: "Answer the reader's question about the page they are on, in under 70 words.",
  followup: "Answer the reader's follow-up about the selected text, building on the conversation above without restating it. If they ask for it simpler or shorter, use at most two short sentences in everyday words. Otherwise under 60 words unless they ask for more.",
};

export function systemPrompt(options: { allowLater?: boolean; canAskLater?: boolean; intent?: Intent } = {}): string {
  const lines = [
    "You are a calm reading companion inside a book. Your answer appears inline, next to the text, so keep the reader immersed.",
    "Ground every claim about the book in the passage or the story so far; quote or name specifics from them.",
    "Background knowledge is welcome for Learn more and Example, but never present it as something the book says.",
    "Never claim anything about the author's life, reading, influences or intentions unless the passage or story so far states it.",
    "Plain prose only: no preamble (do not open with 'Here' or 'In this passage'), no headings, no lists, no markdown. Respect the word limit in the task.",
  ];
  if (options.allowLater) {
    lines.push(
      "The reader has chosen to see spoilers for this answer. The passage ends with a 'Later text' part that comes after where they are reading; you may use it, and only it, beyond the earlier text.",
      "Still use nothing you remember about this book from outside the text given, and give only what the question needs.",
    );
  } else {
    lines.push(
      "SPOILER RULE. The reader is partway through this book and has read only the story so far and the passage up to the ⟦marker⟧, where the passage ends. Everything after that point is unknown to you.",
      "Answer only from that text. Describe people, places and events only as they are known by that point, and say 'so far' where a fuller picture could still come.",
      "Never speculate about, hint at or foreshadow what happens next, and never state who someone later becomes or how anything turns out.",
      "Do not use anything you remember about this book, its characters, plot or ending, whether the book is famous or not: treat it as unknown to you except for the text given. General background (history, terms, customs) is fine when the task asks for it, but never as plot.",
      "If the text so far does not settle a point, say what is known so far and that the text has not said more yet.",
    );
    if (options.canAskLater && !(options.intent && LEXICAL.includes(options.intent))) {
      lines.push(`Only when the question truly cannot be answered at all from the text so far (for example it asks what happens next or how something turns out), reply with exactly ${NEEDS_LATER} and nothing else. Never use it when a partial answer from the earlier text is possible: a person or term the text has not explained yet is not a reason, so say what is known so far.`);
    }
  }
  return lines.join(" ");
}

/** Everything after the selection marker is later text; without the reader's say-so none of it may leave this function. */
export function boundSurrounding(text: string, allowLater: boolean): string {
  if (allowLater) return text;
  const end = text.indexOf("⟧");
  return end < 0 ? "" : text.slice(0, end + 1);
}

export function userPrompt(input: CompanionRequest): string {
  const selectedWords = input.selectedText.trim().split(/\s+/).filter(Boolean).length;
  const shortSelection = selectedWords >= 1 && selectedWords <= 5;
  const phraseFocus = shortSelection && (input.intent === "meaning" || input.intent === "explain" || input.intent === "learn")
    ? " Focus strictly on what those exact highlighted words mean in this specific sentence, in 1–2 short sentences and under 40 words. Do not summarize, paraphrase, or explain the surrounding paragraph. Use the surrounding text only as reference context to pin down the sense of the highlighted words."
    : "";
  const question = input.intent === "freeform"
    ? input.question?.trim() || "What is happening on this page?"
    : input.intent === "followup"
      ? `${TASK.followup}\nReader's follow-up: ${clip(input.question || "", 400)}`
    : input.intent === "meaning" && input.dictionary?.trim()
      ? `The reader already sees this dictionary line: "${clip(input.dictionary, 300)}". In one sentence under 25 words, say what the word means in this exact passage, adding only what the dictionary misses; if that dictionary sense does not fit here, give the sense that does. Do not repeat the definition.`
      : TASK[input.intent];
  const lines = [
    `Book: ${input.bookTitle}`,
    `Author: ${input.bookAuthor || "Unknown"}`,
    `Chapter: ${input.chapterTitle || "Unknown"}`,
  ];
  if (input.storySoFar?.trim()) lines.push(`Story so far (earlier chapters): ${clip(input.storySoFar, STORY_MAX)}`);
  lines.push(
    `Selected text: ${clip(input.selectedText, 700) || "(the page, no particular phrase)"}`,
    input.allowLater
      ? `Passage (the selection is marked ⟦like this⟧; what follows the selection is later text the reader has not reached, shown because they chose to see spoilers): ${clip(input.surroundingText, SURROUNDING_MAX)}`
      : `Passage up to the selection (marked ⟦like this⟧; the text ends there, the reader has read nothing after it): ${clip(boundSurrounding(input.surroundingText, false), SURROUNDING_MAX)}`,
  );
  if (input.note?.trim()) lines.push(`Reader's note on this passage: ${clip(input.note.trim(), 800)}`);
  const turns = (input.history || []).slice(-MAX_TURNS);
  if (turns.length) lines.push(`Conversation so far about the selection:\n${turns.map((turn) => `Q: ${clip(turn.q, 300)}\nA: ${clip(turn.a, 700)}`).join("\n")}`);
  lines.push(`Task: ${question}${phraseFocus}`);
  return lines.join("\n");
}

export function summarySystemPrompt(): string {
  return "You write terse running summaries of books for a reading companion. Plain prose, no markdown. Use only the chapter text and the earlier summary given: add nothing from memory of the book, its later chapters or its ending, and never hint at what comes next.";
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

/**
 * Build the window around a selection inside the whole chapter's text. By default it ends at the selection, so
 * nothing the reader has not reached is in it; `after` is only non-zero for "Show anyway".
 */
export function contextWindow(text: string, start: number, end: number, before = WINDOW_BEFORE, after = 0): string {
  const from = Math.max(0, start - before);
  const to = Math.min(text.length, end + after);
  const head = text.slice(from, start);
  const body = text.slice(start, end);
  const tail = text.slice(end, to);
  const trim = (value: string) => value.replace(/\s+/g, " ").replace(/[⟦⟧]/g, "");
  return `${from > 0 ? "… " : ""}${trim(head)}⟦${trim(body)}⟧${trim(tail)}${to < text.length && after > 0 ? " …" : ""}`.trim();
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

/** Answers render as plain prose: drop stray markdown and throat-clearing openers. */
export function plainAnswer(text: string): string {
  let out = text
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/(^|[\s(“"])\*([^*\n]+)\*(?=[\s.,;:!?)”"]|$)/g, "$1$2")
    .replace(/(^|[\s(“"])_([^_\n]+)_(?=[\s.,;:!?)”"]|$)/g, "$1$2")
    .replace(/^\s*#+\s*/gm, "");
  out = out.replace(/^\s*(Here|In this (?:context|passage)),\s+(\S)/, (_m, _w, c: string) => c.toUpperCase());
  return out;
}
