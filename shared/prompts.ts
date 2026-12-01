import type { Intent } from "./chips";

export type CompanionRequest = {
  intent: Intent;
  bookTitle: string;
  bookAuthor: string;
  chapterTitle: string;
  selectedText: string;
  surroundingText: string;
  question?: string;
};

const TASK: Record<Intent, string> = {
  meaning: "Give the meaning of the selected word as it is used here.",
  sentence: "Use the selected word in one plain sentence a reader would understand.",
  synonyms: "Give up to four synonyms that could stand in for the selected word here.",
  "author-intent": "Say what the author is doing in this passage, in this book.",
  explain: "Explain the passage in plain language.",
  learn: "Add a little context a curious reader would want, staying close to the passage.",
  why: "Say why this passage matters in the book.",
  freeform: "Answer the reader's question about the page they are on.",
};

export function systemPrompt(): string {
  return [
    "You are a calm reading companion inside a book.",
    "Answer only about the book and the passage in front of the reader.",
    "Be specific and concrete. Two to five sentences. No preamble, no 'Certainly', no headings.",
    "Do not invent plot that the passage and the title do not support.",
    "If the question cannot be answered from the passage, say what the passage itself does support.",
  ].join(" ");
}

export function userPrompt(input: CompanionRequest): string {
  const question = input.intent === "freeform" ? input.question?.trim() || "What is happening on this page?" : TASK[input.intent];
  return [
    `Book: ${input.bookTitle}`,
    `Author: ${input.bookAuthor || "Unknown"}`,
    `Chapter: ${input.chapterTitle || "Unknown"}`,
    `Selected text: ${clip(input.selectedText, 700) || "(the page, no particular phrase)"}`,
    `Surrounding passage: ${clip(input.surroundingText, 1800)}`,
    `Task: ${question}`,
  ].join("\n");
}

export function clip(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1).trim()}…`;
}
