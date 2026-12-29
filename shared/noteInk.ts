import type { Ink } from "./ink";

/** One stretch of Apple Pencil writing inside a comment. Separate from ink on the book page. */
export type NoteInk = Ink & {
  id: string;
  /** The comment was closed, so the writing can be transcribed. */
  closed?: boolean;
  /** The transcription was added to the comment. Editing that comment never changes this ink. */
  transcribed?: boolean;
};

const prefix = (a: string[], b: string[]) => a.length <= b.length && a.every((s, i) => s === b[i]);

function mergeBlock(a: NoteInk, b: NoteInk): NoteInk {
  let strokes: string[];
  if (prefix(a.strokes, b.strokes)) strokes = b.strokes;
  else if (prefix(b.strokes, a.strokes)) strokes = a.strokes;
  else {
    // Divergent copies: keep every stroke from both.
    strokes = [...a.strokes];
    const counts = new Map<string, number>();
    for (const s of a.strokes) counts.set(s, (counts.get(s) || 0) + 1);
    for (const s of b.strokes) {
      const n = counts.get(s) || 0;
      if (n) counts.set(s, n - 1);
      else strokes.push(s);
    }
  }
  const newer = (b.updatedAt || b.createdAt) >= (a.updatedAt || a.createdAt) ? b : a;
  const out: NoteInk = { ...a, ...newer, strokes, w: Math.max(a.w || 0, b.w || 0), h: Math.max(a.h || 0, b.h || 0) };
  if (a.closed || b.closed) out.closed = true;
  if (a.transcribed || b.transcribed) out.transcribed = true;
  const text = newer.text || a.text || b.text;
  if (text) out.text = text;
  return out;
}

/** Note handwriting is append-only: a stale copy, a missing field or another device never removes a stroke. */
export function mergeNoteInk(a: NoteInk[] | undefined | null, b: NoteInk[] | undefined | null): NoteInk[] {
  const out: NoteInk[] = Array.isArray(a) ? [...a] : [];
  for (const block of Array.isArray(b) ? b : []) {
    if (!block || !block.id || !Array.isArray(block.strokes)) continue;
    const i = out.findIndex((x) => x.id === block.id);
    if (i < 0) out.push(block);
    else out[i] = mergeBlock(out[i], block);
  }
  return out.map((x, i) => ({ x, i })).sort((p, q) => p.x.createdAt - q.x.createdAt || p.i - q.i).map(({ x }) => x);
}

/** Append transcribed words without changing what was already written. */
export function appendNoteText(before: string | undefined, addition: string): string {
  const add = addition.trim();
  if (!add) return before || "";
  const base = (before || "").trimEnd();
  return base ? `${base}\n${add}` : add;
}
