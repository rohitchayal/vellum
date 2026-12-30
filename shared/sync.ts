import { mergeNoteInk, type NoteInk } from "./noteInk";
import { applyInkDeletions, mergeInkDeletions, type InkDeletions } from "./inkDeletion";
import type { Ink } from "./ink";
import type { VoiceNote } from "./vault";
/**
 * Sync model shared by the server and the browser.
 *
 * Every synced thing (a book's metadata and reading position, a Vault entry, the reading settings) is a
 * record: { kind, id, f } where f maps a field name to [value, t]. t is the time of the write in ms
 * (the writing device's clock, corrected by the server's). Merging two copies keeps, per field, the value
 * with the larger t; on an exact tie the stored value stays.
 * `null` is "this field is gone". A deleted entry is the field `deleted: true` (a tombstone), never a removed row.
 */

/** `figure-ink`: Pencil/finger ink drawn on one figure of a book (one record per figure). */
/** `margin-ink`: one handwritten note written in margin mode, anchored to a line of the book. */
/** `page`: a tag page (#tag / [[page]]): its written blocks and the order of the note cards placed on it. */
export type Kind = "book" | "highlight" | "settings" | "figure-ink" | "margin-ink" | "page" | "question";
export const KINDS: Kind[] = ["book", "highlight", "settings", "figure-ink", "margin-ink", "page", "question"];

export type FieldWrite = [value: unknown, t: number];
export type Fields = Record<string, FieldWrite>;
export type Change = { kind: Kind; id: string; f: Fields };
export type SyncRecord = Change & { seq: number };

export function isKind(value: unknown): value is Kind {
  return typeof value === "string" && (KINDS as string[]).includes(value);
}

/** A newer write wins. On an exact tie the value already stored stays (the server is the one place writes are ordered, so replicas converge on what it holds). */
function wins(incoming: FieldWrite, current: FieldWrite | undefined): boolean {
  if (!current) return true;
  return incoming[1] > current[1];
}

/** Merge incoming field writes into what is stored. Returns the merged fields and whether anything changed. */
export function mergeFields(current: Fields, incoming: Fields): { merged: Fields; changed: boolean } {
  const merged: Fields = { ...current };
  let changed = false;
  for (const [name, write] of Object.entries(incoming)) {
    if (wins(write, current[name]) && JSON.stringify(write) !== JSON.stringify(current[name])) {
      merged[name] = write;
      changed = true;
    }
  }
  const was = current.noteInk;
  const incomingInk = incoming.noteInk;
  if (was && incomingInk) {
    const a = Array.isArray(was[0]) ? was[0] as NoteInk[] : [];
    const b = Array.isArray(incomingInk[0]) ? incomingInk[0] as NoteInk[] : [];
    if (a.length || b.length) {
      const same = (x: unknown, y: unknown) => JSON.stringify(x ?? []) === JSON.stringify(y ?? []);
      const union = mergeNoteInk(a, b);
      let next: FieldWrite;
      if (same(a, b)) next = merged.noteInk;
      else if (same(union, a)) {
        // The incoming copy is missing ink. Keep ours, and send ours back if the incoming write would win.
        next = wins(incomingInk, was) ? [was[0], incomingInk[1] + 1] : was;
      } else if (same(union, b)) next = [incomingInk[0], Math.max(was[1], incomingInk[1])];
      else next = [union, Math.max(was[1], incomingInk[1]) + 1];
      merged.noteInk = next;
      if (JSON.stringify(next) !== JSON.stringify(was)) changed = true;
    }
  }
  const deletedA = current.inkDeleted?.[0] as InkDeletions | null | undefined;
  const deletedB = incoming.inkDeleted?.[0] as InkDeletions | null | undefined;
  if (deletedA || deletedB) {
    const equal = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
    const deleted = mergeInkDeletions(deletedA, deletedB);
    const ta = current.inkDeleted?.[1] ?? 0;
    const tb = incoming.inkDeleted?.[1] ?? 0;
    let tomb: FieldWrite;
    if (current.inkDeleted && equal(deleted, deletedA)) {
      tomb = incoming.inkDeleted && tb >= ta && !equal(deletedB, deletedA) ? [deleted, tb + 1] : current.inkDeleted;
    } else if (incoming.inkDeleted && equal(deleted, deletedB)) {
      tomb = [deleted, Math.max(ta, tb)];
    } else {
      tomb = [deleted, Math.max(ta, tb) + 1];
    }
    merged.inkDeleted = tomb;
    if (!equal(tomb, current.inkDeleted)) changed = true;

    const before = {
      ink: (merged.ink?.[0] || undefined) as Ink | undefined,
      noteInk: Array.isArray(merged.noteInk?.[0]) ? merged.noteInk![0] as NoteInk[] : undefined,
      voice: (merged.voice?.[0] || undefined) as VoiceNote | undefined,
      inkDeleted: deleted,
    };
    const after = applyInkDeletions(before, deleted);
    for (const name of ["ink", "noteInk", "voice"] as const) {
      if (equal(before[name], after[name])) continue;
      const t = Math.max(ta, tb, current[name]?.[1] ?? 0, incoming[name]?.[1] ?? 0);
      merged[name] = [after[name] ?? null, t + 1];
      changed = true;
    }
  }
  return { merged, changed };
}

/** Field writes that turn `before` into `after`, stamped t. Keys that disappeared become null. `id` is the record key, not a field. */
export function diffFields(before: Record<string, unknown> | undefined, after: Record<string, unknown>, t: number): Fields {
  const out: Fields = {};
  const keys = new Set([...Object.keys(before || {}), ...Object.keys(after)]);
  keys.delete("id");
  for (const key of keys) {
    const was = before?.[key];
    const now = after[key];
    if (now === undefined && was === undefined) continue;
    if (JSON.stringify(was ?? null) === JSON.stringify(now ?? null)) continue;
    out[key] = [now === undefined ? null : now, t];
  }
  return out;
}

/** The plain object a record describes (fields that are null are left out). */
export function materialize<T = Record<string, unknown>>(id: string, f: Fields): T {
  const out: Record<string, unknown> = { id };
  for (const [name, [value]] of Object.entries(f)) if (value !== null && value !== undefined) out[name] = value;
  return out as T;
}

export const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]{0,40}$/;
export const ID_NAME = /^[A-Za-z0-9._:-]{1,128}$/;
export const FILE_NAME = /^[A-Za-z0-9._-]{1,80}$/;
