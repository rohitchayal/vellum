import { selectionKind } from "./selectionKind";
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
  { id: "explain", label: "Explain simply" },
  { id: "author-intent", label: "Author's point" },
  { id: "learn", label: "Background" },
];

export const INTENTS: Intent[] = ["meaning", "sentence", "synonyms", "author-intent", "explain", "learn", "why", "example", "freeform", "followup"];

export function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

const PERSON: Chip[] = [
  { id: "freeform", label: "Who is this?" },
  { id: "meaning", label: "Meaning" },
];

const PHRASE: Chip[] = [
  { id: "meaning", label: "Meaning here" },
  { id: "learn", label: "Background" },
];

export function chipsFor(text: string): Chip[] {
  const kind = selectionKind(text);
  if (kind === "person") return PERSON;
  if (kind === "word") return WORD;
  if (kind === "phrase") return PHRASE;
  return PASSAGE;
}

export function isLocalIntent(intent: Intent): boolean {
  return intent === "meaning" || intent === "sentence" || intent === "synonyms";
}
