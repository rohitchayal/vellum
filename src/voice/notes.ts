import { duration, type VoiceNote } from "../../shared/vault";
import { getHighlight, putHighlight, type Highlight } from "../storage/db";
import { loadBytes, saveBytes } from "../storage/files";
import { canIntegrateComment } from "../../shared/commentIntegration";
import { combineComment, keepDeletedVoiceTranscript } from "../notes/comments";

/** Voice notes: the recording is kept on this device and queued for the server (sync uploads it, offline too);
 *  the transcript comes from the server (Gemini) on save, and stays editable. */
export const MAX_MS = 5 * 60_000;
export { duration };

export function extensionOf(mime: string): string {
  const base = mime.split(";")[0].trim().toLowerCase();
  if (base === "audio/mp4" || base === "audio/m4a" || base === "audio/x-m4a" || base === "audio/aac") return "m4a";
  if (base === "audio/ogg") return "ogg";
  if (base === "audio/mpeg") return "mp3";
  if (base === "audio/wav") return "wav";
  return "webm";
}

/** What the transcriber is told the file is (the browser's container, without codec details). */
export const baseMime = (mime: string) => (extensionOf(mime) === "m4a" ? "audio/mp4" : mime.split(";")[0].trim().toLowerCase() || "audio/webm");

const urls = new Map<string, string>();

/** Keep a fresh recording: on this device at once, and queued for the server. */
export async function keepRecording(cardId: string, blob: Blob, ms: number): Promise<VoiceNote> {
  const mime = baseMime(blob.type || "audio/webm");
  const audio = `voice-${Date.now().toString(36)}.${extensionOf(mime)}`;
  urls.set(`${cardId}/${audio}`, URL.createObjectURL(blob));
  await saveBytes(cardId, audio, await blob.arrayBuffer());
  return { audio, mime, ms: Math.round(ms), transcript: "", state: "transcribing", at: Date.now() };
}

/** A playable URL: this device's copy if it has one, else the server's (then kept here). */
export async function voiceUrl(cardId: string, voice: VoiceNote): Promise<string | null> {
  const key = `${cardId}/${voice.audio}`;
  const cached = urls.get(key);
  if (cached) return cached;
  const bytes = await loadBytes(cardId, voice.audio);
  if (!bytes) return null;
  const url = URL.createObjectURL(new Blob([bytes], { type: voice.mime }));
  urls.set(key, url);
  return url;
}

export function announce(id: string) {
  window.dispatchEvent(new CustomEvent("vellum:voice", { detail: { id } }));
}

const running = new Set<string>();

/** Transcribe a card's voice note and write the result (or the failure) onto the card. */
export async function transcribe(cardId: string): Promise<void> {
  if (running.has(cardId)) return;
  running.add(cardId);
  try {
    const card = await getHighlight(cardId);
    if (!card?.voice) return;
    await write(card, { state: "transcribing", error: undefined });
    let result: { transcript?: string; message?: string } = {};
    let ok = false;
    try {
      const bytes = await loadBytes(cardId, card.voice.audio);
      const response = await fetch(`/api/transcribe?id=${encodeURIComponent(cardId)}&name=${encodeURIComponent(card.voice.audio)}`, { method: "POST", headers: { "content-type": card.voice.mime }, body: bytes || new ArrayBuffer(0) });
      result = await response.json().catch(() => ({}));
      ok = response.ok;
    } catch {
      result = { message: "Transcribing needs a connection. The recording is kept; try again when you are online." };
    }
    const latest = (await getHighlight(cardId)) || card;
    if (!latest.voice || latest.voice.audio !== card.voice.audio) {
      const deleted = latest.inkDeleted?.removals?.some((r) => r.voice === card.voice!.audio);
      if (deleted) {
        if (ok && result.transcript?.trim()) await keepDeletedVoiceTranscript(cardId, card.voice.audio, result.transcript.trim(), card.voice.at);
        announce(cardId);
        return;
      }
    }
    if (ok) {
      // Someone may have typed a transcript meanwhile: theirs wins.
      const typed = latest.voice?.transcript?.trim();
      await write(latest, { state: "done", transcript: typed || (result.transcript || "").trim(), error: undefined });
    } else {
      await write(latest, { state: "failed", error: result.message || "The note could not be transcribed." });
    }
  } finally {
    running.delete(cardId);
  }
}

async function write(card: Highlight, change: Partial<VoiceNote>) {
  if (!card.voice) return;
  const current = await getHighlight(card.id);
  if (current && (!current.voice || current.voice.audio !== card.voice.audio)) {
    if (current.inkDeleted?.removals?.some((r) => r.voice === card.voice!.audio)) {
      if (change.transcript?.trim()) await keepDeletedVoiceTranscript(card.id, card.voice.audio, change.transcript.trim(), card.voice.at);
      return;
    }
  }
  const voice = { ...card.voice, ...change };
  const next: Highlight = { ...card, voice, updatedAt: Date.now() };
  if (card.kind === "voice") next.text = voice.transcript;
  await putHighlight(next);
  // A transcript that arrives later joins the same editable comment.
  if (canIntegrateComment(next) && voice.transcript.trim()) await combineComment(card.id);
  announce(card.id);
}

/** Change the transcript by hand (tags and [[links]] in it count like a comment's). */
export async function editTranscript(cardId: string, transcript: string): Promise<Highlight | undefined> {
  const card = await getHighlight(cardId);
  if (!card?.voice) return card;
  await write(card, { transcript: transcript.trim(), state: card.voice.state === "transcribing" ? "transcribing" : "done", error: undefined });
  return getHighlight(cardId);
}
