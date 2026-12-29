import { appendNoteText, mergeNoteInk, type NoteInk } from "../../shared/noteInk";
import { isOneField } from "../../shared/vault";
import { getHighlight, getHighlightRaw, listAllHighlights, mutateHighlight, type Highlight } from "../storage/db";
import { recognise } from "../ink/Ink";

export const COMMENT_CHANGED = "vellum:comment";
export type CommentChange = { item: Highlight; added?: string; seq?: number };

type Addition = { seq: number; text: string };
const additions = new Map<string, Addition[]>();
let sequence = 0;

export type CommentEditor = { id: string; seen: number };
const editors = new Set<CommentEditor>();

export const commentOf = (item: Highlight): string => (isOneField(item) ? item.text : item.note) || "";

function emit(change: CommentChange) {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent<CommentChange>(COMMENT_CHANGED, { detail: change }));
}

export function openCommentEditor(id: string): CommentEditor {
  const editor = { id, seen: sequence };
  editors.add(editor);
  return editor;
}

export function closeCommentEditor(editor: CommentEditor) {
  editors.delete(editor);
}

/** Take additions not yet shown in this editor; later saves must not add them again. */
export function takeAdditions(editor: CommentEditor, change: CommentChange): string[] {
  if (!change.added || change.item.id !== editor.id || change.seq === undefined || change.seq <= editor.seen) return [];
  const out = (additions.get(editor.id) || []).filter((a) => a.seq > editor.seen && a.seq <= change.seq!).map((a) => a.text);
  editor.seen = change.seq;
  return out;
}

function withComment(item: Highlight, text: string, clearOneFieldNote = false): Highlight {
  if (isOneField(item)) return { ...item, text, ...(clearOneFieldNote ? { note: undefined } : {}), updatedAt: Date.now() };
  return { ...item, note: text || undefined, updatedAt: Date.now() };
}

/** Save an editor's text, keeping any transcription that reached the stored comment after the editor last saw it. */
export async function saveComment(editor: CommentEditor | null, id: string, value: string, oneField = false): Promise<Highlight | undefined> {
  const seen = editor?.id === id ? editor.seen : sequence;
  const row = await mutateHighlight(id, (current) => {
    if (oneField && isOneField(current) && !value.trim()) return null;
    let text = value.trim();
    for (const a of additions.get(id) || []) if (a.seq > seen) text = appendNoteText(text, a.text);
    if (commentOf(current) === text && !(oneField && isOneField(current) && current.note)) return null;
    return withComment(current, text, oneField);
  });
  return row;
}

/** Append dictated or recognised words to the latest comment, atomically. */
export async function appendComment(
  id: string,
  text: string,
  update?: (current: Highlight) => Highlight | null,
): Promise<Highlight | undefined> {
  let addition: Addition | undefined;
  const row = await mutateHighlight(id, (current) => {
    const base = update ? update(current) : current;
    if (!base) return null;
    const add = text.trim();
    if (add) {
      addition = { seq: ++sequence, text: add };
      additions.set(id, [...(additions.get(id) || []), addition]);
    }
    return add ? withComment(base, appendNoteText(commentOf(base), add)) : base;
  });
  if (row) emit({ item: row, added: addition?.text, seq: addition?.seq });
  return row;
}

// A synchronous copy of strokes that have not reached IndexedDB yet. Blocks merge by id, so replaying never duplicates.
const RECOVERY = "vellum:note-ink-recovery";
type Recovery = Record<string, NoteInk[]>;

function readRecovery(): Recovery {
  try { return JSON.parse(localStorage.getItem(RECOVERY) || "{}") as Recovery; } catch { return {}; }
}

function writeRecovery(data: Recovery) {
  try {
    if (Object.keys(data).length) localStorage.setItem(RECOVERY, JSON.stringify(data));
    else localStorage.removeItem(RECOVERY);
  } catch { /* IndexedDB remains the main store. */ }
}

const unsaved = new Map<string, NoteInk[]>();

export async function saveNoteInk(id: string, block: NoteInk): Promise<Highlight | undefined> {
  unsaved.set(id, mergeNoteInk(unsaved.get(id), [block]));
  const recovery = readRecovery();
  recovery[id] = mergeNoteInk(recovery[id], unsaved.get(id));
  writeRecovery(recovery);
  try {
    const row = await mutateHighlight(id, (current) => ({ ...current, noteInk: mergeNoteInk(current.noteInk, [block]), updatedAt: Date.now() }), { includeDeleted: true });
    if (!row) throw new Error("The note is no longer available.");
    const stored = await getHighlightRaw(id);
    const remaining = (readRecovery()[id] || []).filter((pending) => {
      const saved = stored?.noteInk?.find((b) => b.id === pending.id);
      return !saved || JSON.stringify(mergeNoteInk([saved], [pending])[0]) !== JSON.stringify(saved);
    });
    const now = readRecovery();
    if (remaining.length) { now[id] = remaining; unsaved.set(id, remaining); }
    else { delete now[id]; unsaved.delete(id); }
    writeRecovery(now);
    emit({ item: row });
    return row;
  } catch (error) {
    retryLater();
    throw error;
  }
}

/** Keep a stroke synchronously when the page is being hidden. */
export function rememberNoteInk(id: string, block: NoteInk) {
  unsaved.set(id, mergeNoteInk(unsaved.get(id), [block]));
  const recovery = readRecovery();
  recovery[id] = mergeNoteInk(recovery[id], [block]);
  writeRecovery(recovery);
}

let retryTimer: ReturnType<typeof setTimeout> | undefined;
function retryLater() {
  if (retryTimer) return;
  retryTimer = setTimeout(() => { retryTimer = undefined; void recoverNoteInk(); }, 3000);
}

export async function recoverNoteInk() {
  const data = readRecovery();
  for (const [id, blocks] of unsaved) data[id] = mergeNoteInk(data[id], blocks);
  for (const [id, blocks] of Object.entries(data)) {
    for (const block of blocks) {
      try { await saveNoteInk(id, block); } catch { /* kept for the next retry */ }
    }
  }
}

const running = new Map<string, Promise<void>>();
const rerun = new Set<string>();
const ocrStatus = new Map<string, "reading" | "failed">();

export function noteOcrStatus(id: string) {
  return ocrStatus.get(id);
}

function setStatus(id: string, status?: "reading" | "failed") {
  if (status) ocrStatus.set(id, status);
  else ocrStatus.delete(id);
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("vellum:note-ocr", { detail: { id } }));
}

/** Close the handwriting of this editing session. Only closing starts transcription. */
export async function closeNoteInk(id: string, ids?: string[]): Promise<void> {
  const shouldClose = (b: NoteInk) => !b.closed && (!ids || ids.includes(b.id));
  try {
    const row = await mutateHighlight(id, (current) => {
      if (!current.noteInk?.some(shouldClose)) return null;
      return { ...current, noteInk: current.noteInk.map((b) => (shouldClose(b) ? { ...b, closed: true, updatedAt: Date.now() } : b)), updatedAt: Date.now() };
    }, { includeDeleted: true });
    if (row?.noteInk?.length) emit({ item: row });
  } catch {
    retryLater();
  }
  return transcribeNoteInk(id);
}

export function transcribeNoteInk(id: string): Promise<void> {
  const existing = running.get(id);
  if (existing) { rerun.add(id); return existing; }
  const job = (async () => {
    try {
      do {
        rerun.delete(id);
        while (true) {
          const item = await getHighlight(id);
          const block = item?.noteInk?.find((b) => !b.transcribed);
          if (!item || !block || !block.closed) break;
          setStatus(id, "reading");
          let text = "";
          try { text = (await recognise(block)).text.trim(); } catch { text = ""; }
          if (!text) {
            setStatus(id, "failed");
            return;
          }
          await appendComment(id, text, (current) => {
            const now = current.noteInk?.find((b) => b.id === block.id);
            if (!now || now.transcribed) return null;
            return {
              ...current,
              noteInk: current.noteInk!.map((b) => b.id === block.id ? { ...b, text, transcribed: true, updatedAt: Date.now() } : b),
              updatedAt: Date.now(),
            };
          });
        }
      } while (rerun.has(id));
      setStatus(id);
    } catch {
      setStatus(id, "failed");
    } finally {
      running.delete(id);
    }
  })();
  running.set(id, job);
  return job;
}

let watching = false;
/** Recover interrupted saves and transcribe closed handwriting after a restart or when back online. */
export function watchNoteInk() {
  if (watching || typeof window === "undefined") return;
  watching = true;
  const run = async () => {
    await recoverNoteInk();
    if (!navigator.onLine) return;
    const rows = await listAllHighlights();
    for (const row of rows) {
      const first = row.noteInk?.find((b) => !b.transcribed);
      if (first?.closed) void transcribeNoteInk(row.id);
    }
  };
  const safe = () => void run().catch(() => undefined);
  window.addEventListener("online", safe);
  window.setTimeout(safe, 1500);
}
