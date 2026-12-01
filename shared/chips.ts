export type Intent =
  | "meaning"
  | "sentence"
  | "synonyms"
  | "author-intent"
  | "explain"
  | "learn"
  | "why"
  | "freeform";

export type Chip = { id: Intent; label: string };

const WORD: Chip[] = [
  { id: "meaning", label: "Meaning" },
  { id: "sentence", label: "Use in a sentence" },
  { id: "synonyms", label: "Synonyms" },
];

const PASSAGE: Chip[] = [
  { id: "author-intent", label: "What is the author trying to say?" },
  { id: "explain", label: "Explain simply" },
  { id: "learn", label: "Learn more" },
  { id: "why", label: "Why does this matter?" },
];

export function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

export function chipsFor(text: string): Chip[] {
  return wordCount(text) <= 1 ? WORD : PASSAGE;
}

export function isLocalIntent(intent: Intent): boolean {
  return intent === "meaning" || intent === "sentence" || intent === "synonyms";
}
