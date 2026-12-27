/** Local, instant classification of a selection for the selection menu (no network). */
export type SelectionKind = "person" | "word" | "phrase" | "passage";

const clean = (word: string) => word.replace(/^[^\p{L}]+|[^\p{L}'’-]+$/gu, "");
const capitalized = (word: string) => /^\p{Lu}/u.test(word) && word !== word.toUpperCase();

export function selectionKind(text: string): SelectionKind {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "word";
  if (words.length === 1) {
    const word = clean(words[0]);
    return word.length > 1 && capitalized(word) ? "person" : "word";
  }
  if (words.length <= 3 && words.every((word) => { const c = clean(word); return c.length > 0 && capitalized(c); })) return "person";
  // 2–5 words that are not a full sentence are a short phrase.
  const sentence = /[.!?…]["'”’)]*$/.test(text.trim());
  if (words.length <= 5 && !sentence) return "phrase";
  return "passage";
}
