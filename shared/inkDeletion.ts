import { decodeStroke, encodeStroke, type Ink } from "./ink";
import { inkFingerprint } from "./inkTranscription";
import type { NoteInk } from "./noteInk";

/** Permanent records of handwriting the reader deleted. They only grow, so stale copies cannot restore it. */
export type InkDeletions = {
  blocks?: string[];
  strokes?: Record<string, string[]>;
  legacy?: string[];
};

type InkRecord = { ink?: Ink; noteInk?: NoteInk[]; inkDeleted?: InkDeletions; purged?: boolean };

const union = (a: string[] = [], b: string[] = []) => [...new Set([...a, ...b])].sort();
const list = (v: unknown): string[] => Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

export function mergeInkDeletions(a?: InkDeletions | null, b?: InkDeletions | null): InkDeletions {
  const x = a && typeof a === "object" ? a : {};
  const y = b && typeof b === "object" ? b : {};
  const out: InkDeletions = {};
  const blocks = union(list(x.blocks), list(y.blocks));
  const legacy = union(list(x.legacy), list(y.legacy));
  const strokes: Record<string, string[]> = {};
  const ids = union(Object.keys(x.strokes || {}), Object.keys(y.strokes || {}));
  for (const id of ids) strokes[id] = union(list(x.strokes?.[id]), list(y.strokes?.[id]));
  if (blocks.length) out.blocks = blocks;
  if (ids.length) out.strokes = strokes;
  if (legacy.length) out.legacy = legacy;
  return out;
}

/** Margin conversion regenerates its preview relative to a new bounding box. Recognise the same stroke after translation. */
function legacyShape(encoded: string): string {
  const p = decodeStroke(encoded);
  if (!p.length) return encoded;
  const [x, y] = p[0];
  return "s:" + inkFingerprint({ strokes: [encodeStroke(p.map((q) => [q[0] - x, q[1] - y, 0.5] as typeof q))] });
}

export function filterDeletedBlocks(blocks: NoteInk[], deleted?: InkDeletions | null): NoteInk[] {
  if (!deleted) return blocks;
  const gone = new Set(deleted.blocks || []);
  let changed = false;
  const out: NoteInk[] = [];
  for (const b of blocks) {
    if (gone.has(b.id)) { changed = true; continue; }
    const removed = deleted.strokes?.[b.id];
    if (removed?.length) {
      const set = new Set(removed);
      const strokes = b.strokes.filter((s) => !set.has(s));
      if (strokes.length !== b.strokes.length) {
        changed = true;
        if (strokes.length) out.push({ ...b, strokes });
        continue;
      }
    }
    out.push(b);
  }
  return changed ? out : blocks;
}

export function applyInkDeletions<T extends InkRecord>(row: T, deleted?: InkDeletions | null): T {
  if (!deleted || row.purged) return row;
  const out = { ...row };
  if (JSON.stringify(row.inkDeleted) !== JSON.stringify(deleted)) out.inkDeleted = deleted;
  if (Array.isArray(row.noteInk)) out.noteInk = filterDeletedBlocks(row.noteInk, deleted);
  if (row.ink?.strokes?.length && deleted.legacy?.length) {
    const legacy = new Set(deleted.legacy);
    if (legacy.has("f:" + inkFingerprint(row.ink))) {
      delete out.ink;
    } else {
      const strokes = row.ink.strokes.filter((s) => !legacy.has(legacyShape(s)));
      if (!strokes.length) delete out.ink;
      else if (strokes.length !== row.ink.strokes.length) out.ink = { ...row.ink, strokes };
    }
  }
  return out;
}

export function enforceInkDeletions<T extends InkRecord>(row: T, previous?: InkDeletions | null): void {
  if (row.purged || (!previous && !row.inkDeleted)) return;
  const clean = applyInkDeletions(row, mergeInkDeletions(previous, row.inkDeleted));
  row.inkDeleted = clean.inkDeleted;
  if (clean.ink === undefined) delete row.ink;
  else row.ink = clean.ink;
  if (clean.noteInk !== undefined) row.noteInk = clean.noteInk;
}

export function withoutNoteInk<T extends InkRecord>(row: T, blockId: string): T {
  const old = row.noteInk?.find((b) => b.id === blockId);
  if (!old) return row;
  return applyInkDeletions(row, mergeInkDeletions(row.inkDeleted, { blocks: [blockId] }));
}

export function withoutLegacyInk<T extends InkRecord>(row: T): T {
  if (!row.ink) return row;
  const legacy = ["f:" + inkFingerprint(row.ink), ...row.ink.strokes.map(legacyShape)];
  const next = applyInkDeletions(row, mergeInkDeletions(row.inkDeleted, { legacy }));
  delete next.ink;
  return next;
}

export function withoutNoteStrokes<T extends InkRecord>(row: T, targets: { blockId: string; strokes: string[] }[]): T {
  const strokes: Record<string, string[]> = {};
  const blocks: string[] = [];
  for (const target of targets) {
    const block = row.noteInk?.find((b) => b.id === target.blockId);
    if (!block || block.transcribed) continue;
    const removed = new Set([...(strokes[target.blockId] || []), ...target.strokes]);
    strokes[target.blockId] = [...removed];
    if (block.strokes.every((s) => removed.has(s))) blocks.push(target.blockId);
  }
  return applyInkDeletions(row, mergeInkDeletions(row.inkDeleted, { strokes, blocks }));
}
