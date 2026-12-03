/** Picking a passage out of the text read from a page photo or a screenshot (feature 5). */

/** Paragraphs as the model gave them (blank lines), with stray single line breaks inside a paragraph joined. */
export function paragraphsOf(text: string): string[] {
  return text
    .replace(/\r/g, "")
    .split(/\n\s*\n/)
    .map((block) => block.replace(/(\w)-\n(\w)/g, "$1$2").replace(/\s*\n\s*/g, " ").replace(/\s{2,}/g, " ").trim())
    .filter(Boolean);
}

/** The passage made of the chosen paragraphs, in reading order. */
export function passageOf(paragraphs: string[], chosen: Set<number>): string {
  return paragraphs.filter((_, index) => chosen.has(index)).join("\n\n");
}

/** A tidy quote: straight edges, no wrapping quote marks (the card draws its own). */
export function tidyQuote(text: string): string {
  const trimmed = text.replace(/\r/g, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const wrapped = trimmed.match(/^["“«]([\s\S]+)["”»]$/u);
  return (wrapped ? wrapped[1] : trimmed).trim();
}

/** "— Author, Title" (either part may be missing). */
export function sourceLine(author?: string, work?: string): string {
  return [author?.trim(), work?.trim()].filter(Boolean).join(", ");
}

/** Which part of the passage the reader selected in the box, if any: the selection wins over the whole box. */
export function selectedPart(value: string, start: number | null | undefined, end: number | null | undefined): string {
  if (start === null || start === undefined || end === null || end === undefined || end - start < 3) return value;
  return value.slice(start, end);
}
