import type { VoiceNote } from "./vault";
import { voiceInComment, type CommentIntegration } from "./commentIntegration";

/**
 * Earlier voice recordings kept their transcript beside the audio instead of in the comment.
 * Read it from there: the original recording and transcript stay as they are, with no second copy.
 */
export function savedVoiceTranscript(
  item: { kind?: string; text?: string; voice?: VoiceNote; commentIntegration?: CommentIntegration } | null | undefined,
  comment: string,
): string {
  const voice = item?.voice;
  if (!voice || voiceInComment(item)) return "";
  if (voice.state === "transcribing" && !voice.transcript?.trim()) return "Transcribing saved recording…";
  if (voice.state === "failed" && !voice.transcript?.trim()) return "Not transcribed yet · open the Vault to retry";
  const text = (voice.transcript || "").replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, name: string, label?: string) => label || name).trim();
  if (!text) return "";
  // A standalone voice card already shows this transcript as its body.
  if (item?.kind === "voice" && (item.text || "").trim() === (voice.transcript || "").trim()) return "";
  const norm = (s: string) => s.replace(/\s+/g, " ").trim();
  // Avoid showing the same transcript twice if it is already a complete part of the comment.
  if (norm(comment) === norm(text) || comment.split(/\n+/).map(norm).includes(norm(text))) return "";
  return text;
}
