import { appendNoteText, mergeNoteInk, type NoteInk } from "../../shared/noteInk";
import { isOneField } from "../../shared/vault";
import { commentTime, getHighlight, getHighlightRaw, listAllHighlights, mutateHighlight, type Highlight } from "../storage/db";
import { canIntegrateComment, integrateComment, integrateDeletedVoice, integrateLegacyInk, voiceInComment } from "../../shared/commentIntegration";
import { filterDeletedBlocks, removeVaultInk, restoreVaultInk, withoutLegacyInk, withoutNoteInk, withoutNoteStrokes, type InkUndo, type UndoableInk } from "../../shared/inkDeletion";
import { recognise } from "../ink/Ink";

export const COMMENT_CHANGED = "vellum:comment";
export type CommentChange = { item: Highlight; inkDeleted?: boolean; added?: string; seq?: number; integrated?: Integration };
type Integration = { seq: number; before: Highlight; after: Highlight; noteAt?: number; legacyOnly?: boolean };

type Addition = { seq: number; text: string };
const integrations = new Map<string, Integration[]>();
const additions = new Map<string, Addition[]>();
let sequence = 0;

export type CommentEditor = { id: string; seen: number; integratedSeen: number };
const editors = new Set<CommentEditor>();

export const commentOf = (item: Highlight): string => (isOneField(item) ? item.text : item.note) || "";

function emit(change: CommentChange) {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent<CommentChange>(COMMENT_CHANGED, { detail: change }));
}

function appendMissing(text: string, addition: string): string {
  const clean = addition.trim();
  return !clean || text.split("\n").some((line) => line.trim() === clean) ? text : appendNoteText(text, clean);
}

/** Apply transcript integrations that this editor has not seen yet to its unsaved draft. */
export function integrateDraft(id: string, draft: string, seen: number, until = Infinity): string {
  let text = draft;
  for (const integration of integrations.get(id) || []) {
    if (integration.seq <= seen || integration.seq > until) continue;
    if (integration.legacyOnly) {
      if (text === commentOf(integration.before)) text = commentOf(integration.after);
      else {
        const previous = commentOf(integration.before);
        const after = commentOf(integration.after);
        const oldLines = new Set(previous.split("\n").map((line) => line.trim()));
        const added = after.split("\n").filter((line) => line.trim() && !oldLines.has(line.trim())).join("\n");
        text = appendMissing(text, added);
      }
      continue;
    }
    if (text === (integration.before.note || "")) {
      text = integration.after.note || "";
      continue;
    }
    const projected = integrateComment({
      ...integration.before,
      note: text,
      commentTimeline: undefined,
    }, integration.noteAt);
    if (projected) text = projected.note || "";
  }
  return text;
}

function recordIntegration(id: string, before: Highlight, after: Highlight, noteAt?: number, legacyOnly?: boolean): Integration {
  const integration = { seq: ++sequence, before, after, noteAt, legacyOnly };
  integrations.set(id, [...(integrations.get(id) || []), integration]);
  return integration;
}

/** Move older voice and handwriting transcripts into one editable comment. */
export async function combineComment(id: string): Promise<Highlight | undefined> {
  const current = await getHighlight(id);
  if (!current || !integrateComment(current)) return current;
  const at = await commentTime(id);
  let integration: Integration | undefined;
  const row = await mutateHighlight(id, (latest) => {
    const next = integrateComment(latest, at);
    integration = next ? { seq: 0, before: latest, after: next, noteAt: at } : undefined;
    return next;
  });
  if (row && integration) {
    const recorded = recordIntegration(id, integration.before, row, at);
    emit({ item: row, integrated: recorded });
  }
  return row;
}

export function openCommentEditor(id: string): CommentEditor {
  const editor = { id, seen: sequence, integratedSeen: sequence };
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
export async function saveComment(editor: CommentEditor | null, id: string, value: string, oneField = false, reader = false): Promise<Highlight | undefined> {
  const seen = editor?.id === id ? editor.seen : sequence;
  const at = reader ? await commentTime(id) : undefined;
  let integration: Integration | undefined;
  const row = await mutateHighlight(id, (current) => {
    if (oneField && isOneField(current) && !value.trim()) return null;
    let text = integrateDraft(id, value, editor?.id === id ? editor.integratedSeen : sequence).trim();
    for (const a of additions.get(id) || []) if (a.seq > seen) text = appendNoteText(text, a.text);
    if (commentOf(current) === text && !(oneField && isOneField(current) && current.note)) return null;
    const next = withComment(current, text, oneField);
    if (reader) {
      const combined = integrateComment(next, at);
      if (combined) {
        integration = recordIntegration(id, next, combined, at);
        return combined;
      }
    }
    return next;
  });
  if (row && integration) emit({ item: row, integrated: integration });
  return row;
}

/** Append dictated or recognised words to the latest comment, atomically. */
export async function appendComment(
  id: string,
  text: string,
  update?: (current: Highlight) => Highlight | null,
): Promise<Highlight | undefined> {
  let addition: Addition | undefined;
  let integration: Integration | undefined;
  const at = await commentTime(id);
  const row = await mutateHighlight(id, (current) => {
    const add = text.trim();
    // Existing separate transcripts belong before anything added now.
    const combined = add ? integrateComment(current, at) : null;
    const start = combined || current;
    const base = update ? update(start) : start;
    if (!base) return null;
    if (combined) integration = recordIntegration(id, current, combined, at);
    if (add) {
      addition = { seq: ++sequence, text: add };
      additions.set(id, [...(additions.get(id) || []), addition]);
    }
    return add ? withComment(base, appendNoteText(commentOf(base), add)) : base;
  });
  if (row) {
    if (integration) emit({ item: row, integrated: integration });
    emit({ item: row, added: addition?.text, seq: addition?.seq });
  }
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
      const kept = filterDeletedBlocks([pending], stored?.inkDeleted)[0];
      if (!kept) return false;
      const saved = stored?.noteInk?.find((b) => b.id === pending.id);
      return !saved || JSON.stringify(mergeNoteInk([saved], [kept])[0]) !== JSON.stringify(saved);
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

export type HandwritingDeletion =
  | { kind: "note"; blockId: string }
  | { kind: "legacy" }
  | { kind: "strokes"; targets: { blockId: string; strokes: string[] }[] };

/** Vault handwriting is visual; its older transcription moves into the editable comment once. */
export async function combineLegacyInk(id: string): Promise<Highlight | undefined> {
  const current = await getHighlight(id);
  if (!current || !integrateLegacyInk(current)) return current;
  const at = await commentTime(id);
  let integration: Integration | undefined;
  const row = await mutateHighlight(id, (latest) => {
    const next = integrateLegacyInk(latest, at);
    integration = next ? { seq: 0, before: latest, after: next, noteAt: at, legacyOnly: true } : undefined;
    return next;
  });
  if (row && integration) {
    const recorded = recordIntegration(id, integration.before, row, at, true);
    emit({ item: row, integrated: recorded });
  }
  return row;
}

/** Vault cards keep handwriting and recording transcripts in their editable comment. */
function vaultTranscripts(item: Highlight): Highlight | null | "combine" {
  if (item.deleted || item.purged) return null;
  if (canIntegrateComment(item) && item.voice?.transcript?.trim() && !voiceInComment(item)) return "combine";
  return integrateLegacyInk(item);
}

export async function combineVaultTranscripts(id: string): Promise<Highlight | undefined> {
  const current = await getHighlight(id);
  if (!current) return current;
  const pending = vaultTranscripts(current);
  if (!pending) return current;
  return pending === "combine" ? combineComment(id) : combineLegacyInk(id);
}

/** Delete a Vault handwriting block immediately; Undo restores the saved snapshot. */
export async function deleteVaultHandwriting(id: string, target: UndoableInk): Promise<{ row: Highlight; undo?: InkUndo }> {
  let undo: InkUndo | undefined;
  let integration: Integration | undefined;
  const row = await mutateHighlight(id, (current) => {
    // Deleting the drawing must never hide its only copy of the transcription.
    let combined = target.kind === "legacy" ? integrateLegacyInk(current) : null;
    if (target.kind === "voice" && current.voice) {
      combined = integrateDeletedVoice(current, current.voice.transcript || "", current.voice.audio, current.voice.at);
    }
    const result = removeVaultInk(combined || current, target);
    undo = result.undo;
    if (combined && undo) {
      const previous = isOneField(current) || current.kind === "voice" ? current.text : current.note || "";
      const after = isOneField(combined) || combined.kind === "voice" ? combined.text : combined.note || "";
      if (previous !== after) {
        const text = target.kind === "voice" ? current.voice?.transcript.trim() : current.ink?.text?.trim();
        if (text) {
          const deleted = result.row.inkDeleted!;
          result.row.inkDeleted = { ...deleted, removals: deleted.removals!.map((r) => r.id === undo!.removalId ? { ...r, movedText: text } : r) };
        }
      }
    }
    integration = combined && result.undo ? { seq: 0, before: current, after: combined, legacyOnly: true } : undefined;
    return result.undo ? { ...result.row, updatedAt: Date.now() } : null;
  });
  if (!row) throw new Error("The note is no longer available.");
  const recovery = readRecovery();
  if (recovery[id]) {
    recovery[id] = filterDeletedBlocks(recovery[id], row.inkDeleted);
    if (!recovery[id].length) delete recovery[id];
    writeRecovery(recovery);
  }
  const pending = unsaved.get(id);
  if (pending) {
    const kept = filterDeletedBlocks(pending, row.inkDeleted);
    if (kept.length) unsaved.set(id, kept);
    else unsaved.delete(id);
  }
  if (noteOcrStatus(id) === "failed" && !row.noteInk?.some((b) => !b.transcribed)) setStatus(id, undefined);
  emit({ item: row, inkDeleted: true, ...(integration ? { integrated: recordIntegration(id, integration.before, row, integration.noteAt, true) } : {}) });
  return { row, undo };
}

const lateVoice = new Map<string, string>();

/** A transcription that finished after its recording was deleted still belongs in the comment. */
export async function keepDeletedVoiceTranscript(id: string, audio: string, transcript: string, at: number): Promise<boolean> {
  let integrated: Integration | undefined;
  let handled = false;
  const row = await mutateHighlight(id, (current) => {
    if (current.voice?.audio === audio) return null;
    const removals = (current.inkDeleted?.removals || []).filter((r) => r.voice === audio);
    if (!removals.length) return null;
    handled = true;
    for (const r of removals) lateVoice.set(r.id, transcript);
    const next = integrateDeletedVoice(current, transcript, audio, at);
    if (next === current) return null;
    integrated = { seq: 0, before: current, after: next, legacyOnly: true };
    return next;
  });
  if (row && integrated) emit({ item: row, integrated: recordIntegration(id, integrated.before, row, undefined, true) });
  return handled;
}

export async function undoVaultHandwriting(id: string, undo: InkUndo): Promise<Highlight> {
  const late = lateVoice.get(undo.removalId);
  if (undo.restore.voice && late !== undefined) {
    undo = { ...undo, restore: { ...undo.restore, voice: { ...undo.restore.voice, transcript: late, state: "done", error: undefined } } };
  }
  const row = await mutateHighlight(id, (current) => {
    const next = restoreVaultInk(current, undo);
    return next === current ? null : { ...next, updatedAt: Date.now() };
  }, { includeDeleted: true });
  if (!row) throw new Error("The note is no longer available.");
  emit({ item: row, inkDeleted: true });
  if (!row.deleted && row.noteInk?.find((b) => !b.transcribed)?.closed) void transcribeNoteInk(id);
  return row;
}

/** Delete stored handwriting and leave the comment unchanged. The deletion syncs as a permanent marker. */
export async function deleteHandwriting(id: string, target: HandwritingDeletion): Promise<Highlight | undefined> {
  const row = await mutateHighlight(id, (current) => {
    const next = target.kind === "legacy" ? withoutLegacyInk(current)
      : target.kind === "note" ? withoutNoteInk(current, target.blockId)
      : withoutNoteStrokes(current, target.targets);
    if (next === current) return null;
    return { ...next, updatedAt: Date.now() };
  });
  if (!row) throw new Error("The note is no longer available.");
  const recovery = readRecovery();
  if (recovery[id]) {
    recovery[id] = filterDeletedBlocks(recovery[id], row.inkDeleted);
    if (!recovery[id].length) delete recovery[id];
    writeRecovery(recovery);
  }
  const pending = unsaved.get(id);
  if (pending) {
    const kept = filterDeletedBlocks(pending, row.inkDeleted);
    if (kept.length) unsaved.set(id, kept);
    else unsaved.delete(id);
  }
  if (noteOcrStatus(id) === "failed" && !row.noteInk?.some((b) => !b.transcribed)) setStatus(id, undefined);
  emit({ item: row, inkDeleted: true });
  return row;
}

/** Keep a stroke synchronously when the page is being hidden. */
export function rememberNoteInk(id: string, block: NoteInk) {
  unsaved.set(id, mergeNoteInk(unsaved.get(id), [block]));
  const recovery = readRecovery();
  recovery[id] = mergeNoteInk(recovery[id], [block]);
  writeRecovery(recovery);
}

export function hasPendingNoteInk(id: string): boolean {
  return [...(unsaved.get(id) || []), ...(readRecovery()[id] || [])].some((block) => block.strokes.length > 0);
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
          // The reader may have erased or deleted some of this handwriting while it was being read.
          const latest = await getHighlight(id);
          const latestBlock = latest?.noteInk?.find((b) => b.id === block.id);
          if (latest && (!latestBlock || JSON.stringify(latestBlock.strokes) !== JSON.stringify(block.strokes))) continue;
          if (!text) {
            setStatus(id, "failed");
            return;
          }
          await appendComment(id, text, (current) => {
            const now = current.noteInk?.find((b) => b.id === block.id);
            if (!now || now.transcribed) return null;
            if (JSON.stringify(now.strokes) !== JSON.stringify(block.strokes)) return null;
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
