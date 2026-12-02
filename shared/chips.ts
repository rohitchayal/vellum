export type Intent =
  | "meaning"
  | "sentence"
  | "synonyms"
  | "author-intent"
  | "explain"
  | "learn"
  | "why"
  | "example"
  | "freeform"
  | "followup";

export type Chip = { id: Intent; label: string };

// A few ready-made questions. Nothing is asked until one is tapped.
const WORD: Chip[] = [
  { id: "meaning", label: "Meaning" },
  { id: "synonyms", label: "Synonyms" },
];

const PASSAGE: Chip[] = [
  { id: "author-intent", label: "What is the author saying?" },
  { id: "explain", label: "Explain simply" },
  { id: "learn", label: "Learn more" },
  { id: "example", label: "Example" },
];

export const INTENTS: Intent[] = ["meaning", "sentence", "synonyms", "author-intent", "explain", "learn", "why", "example", "freeform", "followup"];

export function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

export function chipsFor(text: string): Chip[] {
  return wordCount(text) <= 1 ? WORD : PASSAGE;
}

export function isLocalIntent(intent: Intent): boolean {
  return intent === "meaning" || intent === "sentence" || intent === "synonyms";
}
