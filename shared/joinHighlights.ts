import { decodeStroke, encodeStroke, type Ink, type InkPoint } from "./ink";
import { applyInkDeletions, legacyShape } from "./inkDeletion";
import { makeMarginTranscription } from "./inkTranscription";
import { mergeNoteInk } from "./noteInk";
import { commentTimeline, integrateComment } from "./commentIntegration";
import type { VaultItem, VaultTurn } from "./vault";

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const empty = (v: unknown) => v === undefined || v === null || v === false || v === "" || (Array.isArray(v) && v.length === 0);

function unionValues<T>(a: T[] | undefined, b: T[] | undefined): T[] {
  const out = [...(a || [])];
  for (const item of b || []) if (!out.some((x) => same(x, item))) out.push(item);
  return out;
}

function unionText(a: string | undefined, b: string | undefined): string | undefined {
  if (!b?.trim()) return a;
  if (!a?.trim()) return b;
  if (a.trim() === b.trim()) return a;
  return a + "\n" + b;
}

/** Preserve both drawings, including their recognised text and repeated strokes. */
export function joinInk(a: Ink | undefined, b: Ink | undefined): Ink | undefined {
  if (!a) return b;
  if (!b) return a;
  if (same(a, b)) return a;
  const counts = new Map<string, number>();
  for (const s of a.strokes) {
    const k = legacyShape(s);
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  const extra = b.strokes.filter((s) => {
    const k = legacyShape(s);
    const n = counts.get(k) || 0;
    if (!n) return true;
    counts.set(k, n - 1);
    return false;
  });
  // The same shape on two different drawings is still separate handwriting when both drawings have text.
  const independent = Boolean(a.text?.trim() && b.text?.trim() && a.text.trim() !== b.text.trim());
  const additions = independent ? b.strokes : extra;
  const text = unionText(a.text, b.text);
  if (!additions.length && (text || "") === (a.text || "") && (!b.edited || Boolean(a.edited))) return a;
  if (!additions.length) return { ...a, ...(text ? { text } : {}), ...(a.edited || b.edited ? { edited: true } : {}) };
  const shifted = a.strokes.length
    ? additions.map((s) => encodeStroke(decodeStroke(s).map(([x, y, pressure]) => [x, y + a.h, pressure] as InkPoint)))
    : additions;
  return {
    ...a,
    w: Math.max(a.w, b.w),
    h: a.strokes.length ? a.h + b.h : b.h,
    strokes: [...a.strokes, ...shifted],
    ...(text ? { text } : {}),
    ...(a.edited || b.edited ? { edited: true } : {}),
  };
}

const handled = new Set([
  "id", "bookId", "spineIndex", "start", "end", "text", "chapterTitle", "createdAt", "updatedAt",
  "prefix", "suffix", "cfi", "deleted", "deletedAt", "purged",
  "note", "ink", "noteInk", "voice", "tags", "suggestedTags", "handledTagSuggestions",
  "answer", "thread", "aiClips", "commentIntegration", "commentTimeline", "noteHistory",
  "marginTranscription", "inkDeleted", "joinedFrom", "mergedInto", "pinnedAt",
]);
// Metadata describing the passage itself; the kept highlight's value is enough.
const passageMetadata = new Set(["href", "sourceTitle", "sourceAuthor", "sourceKind", "source", "url", "work"]);
const fileFields = ["image", "file", "preview"] as const;

/** Files are stored under the card's id, so the card that owns a file must be the one kept. */
export function ownsJoinedFiles(h: VaultItem): boolean {
  return Boolean(h.voice || h.image || h.file || h.preview);
}

/**
 * Combine every piece of reader content onto the kept highlight.
 * Returns null if the pieces cannot be represented together without losing or hiding something.
 */
export function combineHighlightContent(primary: VaultItem, secondary: VaultItem): VaultItem | null {
  if (!same(primary.bookId, secondary.bookId) || primary.spineIndex !== secondary.spineIndex) return null;
  if (primary.voice && secondary.voice && !same(primary.voice, secondary.voice)) return null;
  if (ownsJoinedFiles(secondary) &&
      ((secondary.voice && !primary.voice) || fileFields.some((f) => secondary[f] && primary[f] !== secondary[f]))) return null;

  // Bring separately stored transcripts into the comment before changing the ink they are identified by.
  const a = integrateComment(primary) || primary;
  const b = integrateComment(secondary) || secondary;
  const next: VaultItem = { ...a };

  for (const [key, value] of Object.entries(b)) {
    if (handled.has(key) || empty(value)) continue;
    const current = (next as unknown as Record<string, unknown>)[key];
    if (empty(current)) {
      (next as unknown as Record<string, unknown>)[key] = value;
    } else if (!same(current, value) && !passageMetadata.has(key)) {
      // Two incompatible values in a single-value field: keep both highlights rather than hide one.
      return null;
    }
  }

  next.note = unionText(a.note, b.note);
  if (a.note?.trim() && b.note?.trim() && a.note.trim() !== b.note.trim()) {
    if (a.commentTimeline?.length || b.commentTimeline?.length) next.commentTimeline = [...commentTimeline(a), ...commentTimeline(b)];
  } else if (!a.note?.trim() && b.note?.trim()) {
    if (b.commentTimeline) next.commentTimeline = b.commentTimeline;
    else delete next.commentTimeline;
  }
  if (next.note === undefined) delete next.note;

  const ink = joinInk(a.ink, b.ink);
  if (ink) next.ink = ink;
  if (a.noteInk?.length || b.noteInk?.length) next.noteInk = mergeNoteInk(a.noteInk, b.noteInk);
  if (a.voice || b.voice) next.voice = a.voice || b.voice;

  if (a.commentIntegration || b.commentIntegration) {
    next.commentIntegration = { ...(a.commentIntegration || {}) };
    for (const key of ["voices", "ink"] as const) {
      if (a.commentIntegration?.[key] || b.commentIntegration?.[key]) {
        next.commentIntegration[key] = unionValues(a.commentIntegration?.[key], b.commentIntegration?.[key]);
      }
    }
    if (ink?.text?.trim()) {
      next.commentIntegration.ink = unionValues(next.commentIntegration.ink, [(ink.createdAt || 0) + ":" + ink.text.trim()]);
    }
  }

  if (a.marginTranscription || b.marginTranscription) {
    const clusters = [...(a.marginTranscription?.clusters || []), ...(b.marginTranscription?.clusters || [])]
      .filter((c, i, all) => all.findIndex((x) => x.sig === c.sig) === i);
    if (ink) next.marginTranscription = makeMarginTranscription(ink, clusters);
  }

  if (a.tags?.length || b.tags?.length) next.tags = unionValues(a.tags, b.tags);
  if (a.suggestedTags?.length || b.suggestedTags?.length) {
    next.suggestedTags = [...(a.suggestedTags || [])];
    for (const s of b.suggestedTags || []) if (!next.suggestedTags.some((x) => x.tag === s.tag)) next.suggestedTags.push(s);
  }
  if (a.handledTagSuggestions?.length || b.handledTagSuggestions?.length) {
    next.handledTagSuggestions = unionValues(a.handledTagSuggestions, b.handledTagSuggestions);
  }

  if (a.aiClips?.length || b.aiClips?.length) {
    const clips = [...(a.aiClips || [])];
    for (const clip of b.aiClips || []) {
      if (clips.some((c) => same(c, clip))) continue;
      let id = clip.id;
      let n = 1;
      while (clips.some((c) => c.id === id)) id = clip.id + "-" + b.id.slice(-12) + "-" + n++;
      clips.push(id === clip.id ? clip : { ...clip, id });
    }
    next.aiClips = clips.sort((x, y) => x.createdAt - y.createdAt);
  }

  if (!a.answer && b.answer) {
    next.answer = b.answer;
    if (a.thread?.length || b.thread?.length) next.thread = unionValues<VaultTurn>(a.thread, b.thread);
  } else if (a.answer && b.answer) {
    if (same(a.answer, b.answer)) {
      if (a.thread?.length || b.thread?.length) next.thread = unionValues(a.thread, b.thread);
    } else {
      next.thread = [...(a.thread || []), { q: b.answer.label || "AI answer", a: b.answer.text }, ...(b.thread || [])];
    }
  } else if (a.thread?.length || b.thread?.length) {
    if (!a.answer && !b.answer) return null;
    next.thread = unionValues(a.thread, b.thread);
  }

  if (a.noteHistory?.length || b.noteHistory?.length) next.noteHistory = unionValues(a.noteHistory, b.noteHistory).sort((x, y) => x.at - y.at);
  if (a.pinnedAt || b.pinnedAt) next.pinnedAt = Math.max(a.pinnedAt || 0, b.pinnedAt || 0);
  next.joinedFrom = unionValues([...(primary.joinedFrom || [])], [secondary.id, ...(secondary.joinedFrom || [])]);
  delete next.mergedInto;

  // An earlier deletion on the kept highlight must not silently erase handwriting or audio from the other one.
  if (next.inkDeleted) {
    const filtered = applyInkDeletions(next, next.inkDeleted);
    if (!same(filtered.ink, next.ink) || !same(filtered.noteInk, next.noteInk) || !same(filtered.voice, next.voice)) return null;
  }
  return next;
}

