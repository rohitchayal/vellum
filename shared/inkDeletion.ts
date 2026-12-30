import { decodeStroke, encodeStroke, type Ink } from "./ink";
import { inkFingerprint } from "./inkTranscription";
import type { NoteInk } from "./noteInk";
import type { VoiceNote } from "./vault";

/** Permanent records of handwriting the reader deleted. They only grow, so stale copies cannot restore it. */
/** A Vault deletion that can be reversed by its own Undo. A later deletion gets a new id. */
export type VaultInkRemoval = { id: string; rev: number; blockId?: string; legacy?: string[]; voice?: string; movedText?: string };
export type InkRestore = { id: string; noteInk?: NoteInk; order?: string[]; ink?: Ink; voice?: VoiceNote };

export type InkDeletions = {
  blocks?: string[];
  strokes?: Record<string, string[]>;
  legacy?: string[];
  removals?: VaultInkRemoval[];
  restores?: InkRestore[];
};

function unionById<T extends { id: string }>(a: T[] | undefined, b: T[] | undefined): T[] {
  const out = new Map<string, T>();
  for (const item of [...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])]) {
    if (item && typeof item.id === "string" && !out.has(item.id)) out.set(item.id, item);
  }
  return [...out.values()].sort((p, q) => p.id < q.id ? -1 : p.id > q.id ? 1 : 0);
}

type InkRecord = { voice?: VoiceNote; ink?: Ink; noteInk?: NoteInk[]; inkDeleted?: InkDeletions; purged?: boolean };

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
  const removals = unionById(x.removals, y.removals);
  const restores = unionById(x.restores, y.restores);
  if (removals.length) out.removals = removals;
  if (restores.length) out.restores = restores;
  return out;
}

function activeRemovals(deleted: InkDeletions): VaultInkRemoval[] {
  const restored = new Set((deleted.restores || []).map((r) => r.id));
  return (deleted.removals || []).filter((r) => !restored.has(r.id));
}

function legacyKeysFor(ink: Ink): string[] {
  return ["f:" + inkFingerprint(ink), ...ink.strokes.map(legacyShape)];
}

/** Margin conversion regenerates its preview relative to a new bounding box. Recognise the same stroke after translation. */
export function legacyShape(encoded: string): string {
  const p = decodeStroke(encoded);
  if (!p.length) return encoded;
  const [x, y] = p[0];
  return "s:" + inkFingerprint({ strokes: [encodeStroke(p.map((q) => [q[0] - x, q[1] - y, 0.5] as typeof q))] });
}

export function filterDeletedBlocks(blocks: NoteInk[], deleted?: InkDeletions | null): NoteInk[] {
  if (!deleted) return blocks;
  const gone = new Set([...(deleted.blocks || []), ...activeRemovals(deleted).flatMap((r) => r.blockId ? [r.blockId] : [])]);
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

function insertAtOriginal(blocks: NoteInk[], block: NoteInk, order: string[] = []): NoteInk[] {
  const out = [...blocks];
  const pos = order.indexOf(block.id);
  if (pos >= 0) {
    for (const next of order.slice(pos + 1)) {
      const i = out.findIndex((b) => b.id === next);
      if (i >= 0) { out.splice(i, 0, block); return out; }
    }
    for (const prev of order.slice(0, pos).reverse()) {
      const i = out.findIndex((b) => b.id === prev);
      if (i >= 0) { out.splice(i + 1, 0, block); return out; }
    }
    out.splice(Math.min(pos, out.length), 0, block);
    return out;
  }
  out.push(block);
  return out;
}

function filterLegacy(ink: Ink | undefined, legacy: Set<string>): Ink | undefined {
  if (!ink?.strokes?.length || !legacy.size) return ink;
  if (legacy.has("f:" + inkFingerprint(ink))) return undefined;
  const strokes = ink.strokes.filter((s) => !legacy.has(legacyShape(s)));
  if (!strokes.length) return undefined;
  return strokes.length !== ink.strokes.length ? { ...ink, strokes } : ink;
}

/** Missing strokes are counted by shape, because margin conversion can translate a regenerated preview. */
function missingLegacy(current: Ink, saved: Ink): { missing: string[]; extra: string[] } {
  const difference = (a: string[], b: string[]) => {
    const counts = new Map<string, number>();
    for (const s of b) {
      const k = legacyShape(s);
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    return a.filter((s) => {
      const k = legacyShape(s);
      const n = counts.get(k) || 0;
      if (!n) return true;
      counts.set(k, n - 1);
      return false;
    });
  };
  return { missing: difference(saved.strokes, current.strokes), extra: difference(current.strokes, saved.strokes) };
}

export function applyInkDeletions<T extends InkRecord>(row: T, deleted?: InkDeletions | null): T {
  if (!deleted || row.purged) return row;
  const out = { ...row };
  if (JSON.stringify(row.inkDeleted) !== JSON.stringify(deleted)) out.inkDeleted = deleted;
  const legacy = new Set([...(deleted.legacy || []), ...activeRemovals(deleted).flatMap((r) => r.legacy || [])]);
  if (Array.isArray(row.noteInk)) out.noteInk = filterDeletedBlocks(row.noteInk, deleted);
  const remaining = filterLegacy(row.ink, legacy);
  if (remaining !== row.ink) {
    if (remaining) out.ink = remaining;
    else delete out.ink;
  }

  const revisions = new Map((deleted.removals || []).map((r) => [r.id, r.rev]));
  const restores = [...(deleted.restores || [])].sort((a, b) => (revisions.get(b.id) || 0) - (revisions.get(a.id) || 0));
  for (const restore of restores) {
    if (restore.noteInk) {
      const blocks = Array.isArray(out.noteInk) ? out.noteInk : [];
      if (!blocks.some((b) => b.id === restore.noteInk!.id)) {
        const kept = filterDeletedBlocks([restore.noteInk], deleted)[0];
        if (kept) out.noteInk = insertAtOriginal(blocks, kept, restore.order);
      }
    }
    if (restore.ink) {
      const saved = filterLegacy(restore.ink, legacy);
      if (!saved) continue;
      if (!out.ink?.strokes?.length) out.ink = saved;
      else {
        const { missing, extra } = missingLegacy(out.ink, saved);
        if (missing.length) {
          if (missing.length === saved.strokes.length && JSON.stringify(missing) === JSON.stringify(saved.strokes)) {
            out.ink = { ...saved, strokes: [...saved.strokes, ...extra] };
          } else out.ink = { ...out.ink, strokes: [...missing, ...out.ink.strokes] };
        }
      }
    }
  }
  if (out.voice && activeRemovals(deleted).some((r) => r.voice === out.voice!.audio)) delete out.voice;
  // Only the latest recording deletion can restore audio; never bring back an older, replaced recording.
  const latestVoice = [...(deleted.removals || [])].filter((r) => r.voice).sort((a, b) => b.rev - a.rev || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[0];
  if (!out.voice && latestVoice && !activeRemovals(deleted).some((r) => r.voice === latestVoice.voice)) {
    const restoredVoice = restores.find((r) => r.id === latestVoice.id)?.voice;
    if (restoredVoice) out.voice = restoredVoice;
  }
  // Note handwriting merges by creation time; ties keep the original position of a restored block.
  if (Array.isArray(out.noteInk) && deleted.restores?.length) {
    let ordered = out.noteInk;
    for (const restore of deleted.restores) {
      const id = restore.noteInk?.id;
      if (!id || !restore.order) continue;
      const i = ordered.findIndex((b) => b.id === id);
      if (i < 0) continue;
      const block = ordered[i];
      const without = ordered.filter((b) => b.id !== id);
      const candidate = insertAtOriginal(without, block, restore.order);
      if (candidate.findIndex((b) => b.id === id) !== i) ordered = candidate;
    }
    if (ordered !== out.noteInk) {
      // Never move a restored block across a block written at a different time.
      const sorted = [...ordered].sort((x, y) => x.createdAt - y.createdAt);
      if (JSON.stringify(sorted.map((b) => b.id)) !== JSON.stringify(out.noteInk.map((b) => b.id))) out.noteInk = sorted;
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
  if (clean.voice === undefined) delete row.voice;
  else row.voice = clean.voice;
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

export type UndoableInk = { kind: "note"; blockId: string } | { kind: "legacy" } | { kind: "voice" };
export type InkUndo = { removalId: string; restore: InkRestore };

function nextRevision(deleted?: InkDeletions): number {
  return 1 + Math.max(0, ...(deleted?.removals || []).map((r) => r.rev || 0));
}

/** Delete one Vault handwriting block and return the snapshot needed to undo exactly that deletion. */
export function removeVaultInk<T extends InkRecord>(row: T, target: UndoableInk): { row: T; undo?: InkUndo } {
  const id = crypto.randomUUID();
  const rev = nextRevision(row.inkDeleted);
  let removal: VaultInkRemoval;
  let restore: InkRestore;
  if (target.kind === "note") {
    const block = row.noteInk?.find((b) => b.id === target.blockId);
    if (!block) return { row };
    removal = { id, rev, blockId: block.id };
    restore = { id, noteInk: structuredClone(block), order: row.noteInk!.map((b) => b.id) };
  } else if (target.kind === "voice") {
    if (!row.voice) return { row };
    removal = { id, rev, voice: row.voice.audio };
    restore = { id, voice: structuredClone(row.voice) };
  } else {
    if (!row.ink) return { row };
    removal = { id, rev, legacy: legacyKeysFor(row.ink) };
    restore = { id, ink: structuredClone(row.ink) };
  }
  const next = applyInkDeletions(row, mergeInkDeletions(row.inkDeleted, { removals: [removal] }));
  if (target.kind === "legacy") delete next.ink;
  return { row: next, undo: { removalId: id, restore } };
}

export function restoreVaultInk<T extends InkRecord>(row: T, undo: InkUndo): T {
  if (!row.inkDeleted?.removals?.some((r) => r.id === undo.removalId)) return row;
  if (row.inkDeleted.restores?.some((r) => r.id === undo.removalId)) return row;
  return applyInkDeletions(row, mergeInkDeletions(row.inkDeleted, { restores: [undo.restore] }));
}
