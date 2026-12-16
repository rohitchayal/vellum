import { tagsOf } from "./vault";

/**
 * The writing space under a video (Rohit, 16 Dec): Logseq-style blocks.
 * - Every block starts with a hyphen at the start of a line ("-" or "•", optionally followed by a space); it is shown as a small bullet.
 * - Enter makes a normal new line inside the current block; a line without a hyphen continues the block above.
 * - Text before any hyphen (old migrated notes) becomes a block of its own, so nothing is lost.
 * No nesting or indentation.
 */
const MARK = /^[ \t]*[-•][ \t]?/;

export const isBlockStart = (line: string) => MARK.test(line);

/** The blocks of a writing space, each without its hyphen. An empty page has one empty block. */
export function parseBlocks(source: string): string[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: string[][] = [];
  for (const line of lines) {
    if (isBlockStart(line)) blocks.push([line.replace(MARK, "")]);
    else if (blocks.length) blocks[blocks.length - 1].push(line);
    else blocks.push([line]);
  }
  // Trim blank lines at the end of each block; drop blocks that are entirely empty unless it is the only one.
  const out = blocks.map((lines) => lines.join("\n").replace(/\s+$/, "").replace(/^\n+/, ""));
  const kept = out.filter((text) => text.trim());
  return kept.length ? kept : [""];
}

/** The writing-space text for stored blocks: every block on its own hyphen line. */
export function serializeBlocks(blocks: string[]): string {
  if (!blocks.length || (blocks.length === 1 && !blocks[0].trim())) return "- ";
  return blocks.map((text) => text.split("\n").map((line, i) => (i === 0 ? "- " + line : line)).join("\n")).join("\n");
}

/** Old notes (a card note, earlier video notes) as blocks: each note is parsed with the same rule. */
export function blocksFromNotes(notes: string[]): string[] {
  return notes.flatMap((note) => parseBlocks(note)).filter((text) => text.trim());
}

/** The hashtags written in one block (only that block links to those tag pages). */
export const blockTags = (text: string) => tagsOf(text);

/** Whether the text holds the /time command. */
export const hasTimeToken = (text: string) => /\/time\b/i.test(text);

/**
 * Turns the editor text into what is shown and saved: line-start hyphens become bullets, "/time" becomes the
 * current timestamp. Returns the new caret position too.
 */
export function normalizeEditor(value: string, caret: number, seconds: number, stamp: (s: number) => string): { text: string; caret: number } {
  let text = "";
  const lines = value.split("\n");
  let offset = 0;
  lines.forEach((line, index) => {
    let next = line;
    const m = /^([ \t]*)-([ \t]?)/.exec(line);
    if (m) next = m[1] + "•" + m[2] + line.slice(m[0].length);
    text += (index ? "\n" : "") + next;
    offset += line.length + 1;
  });
  let replaced = "";
  let last = 0;
  let shift = 0;
  let caretOut = caret;
  for (const match of text.matchAll(/\/time\b/gi)) {
    const at = match.index || 0;
    const stampText = stamp(seconds);
    replaced += text.slice(last, at) + stampText;
    const end = at + match[0].length;
    if (end <= caret) caretOut += stampText.length - match[0].length;
    else if (at < caret) caretOut = at + shift + stampText.length;
    shift += stampText.length - match[0].length;
    last = end;
  }
  replaced += text.slice(last);
  return { text: replaced, caret: Math.max(0, Math.min(caretOut, replaced.length)) };
}

type Existing = { id: string; text: string };
export type BlockPlan = { keep: { id: string; text: string; index: number; changed: boolean }[]; create: { text: string; index: number }[]; remove: string[] };

/**
 * How to update the stored block notes for the blocks now in the writing space:
 * blocks whose text is unchanged keep their note (id stable); changed blocks reuse the leftover notes in order;
 * extra blocks are new notes; leftover notes are removed (soft delete). Never duplicates.
 */
export function planBlocks(existing: Existing[], blocks: string[]): BlockPlan {
  const wanted = blocks.map((text, index) => ({ text, index })).filter((b) => b.text.trim());
  const free = [...existing];
  const plan: BlockPlan = { keep: [], create: [], remove: [] };
  const unmatched: { text: string; index: number }[] = [];
  for (const block of wanted) {
    const at = free.findIndex((row) => row.text === block.text);
    if (at >= 0) {
      const [row] = free.splice(at, 1);
      plan.keep.push({ id: row.id, text: block.text, index: block.index, changed: false });
    } else unmatched.push(block);
  }
  for (const block of unmatched) {
    const row = free.shift();
    if (row) plan.keep.push({ id: row.id, text: block.text, index: block.index, changed: true });
    else plan.create.push(block);
  }
  plan.remove = free.map((row) => row.id);
  return plan;
}
