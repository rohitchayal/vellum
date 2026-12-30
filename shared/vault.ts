/**
 * The Vault: every passage the reader keeps, with enough location to jump back
 * to it. Pure helpers here (anchoring, grouping, Markdown) so they are tested
 * without a browser. Ideas borrowed from Logseq's highlight-to-block model;
 * no Logseq code is used.
 */

import type { Ink } from "./ink";
import type { NoteInk } from "./noteInk";
import type { InkDeletions } from "./inkDeletion";
import type { MarginTranscription } from "./inkTranscription";
import type { CommentIntegration, TimedComment } from "./commentIntegration";
import { voiceInComment } from "./commentIntegration";
import type { SuggestedTag } from "./tagSuggestions";

export type VaultAnswer = { intent: string; label: string; text: string };
/** A follow-up question asked under an answer, and its reply. */
export type VaultTurn = { q: string; a: string };
/** A snippet saved from an Ask AI reply onto a highlight (or standalone page note). */
export type AiClip = { id: string; text: string; note?: string; createdAt: number };

export type VaultItem = {
  id: string;
  bookId: string;
  spineIndex: number;
  /** Character offsets in the chapter's DOM text (all text nodes, whole chapter). */
  start: number;
  end: number;
  text: string;
  chapterTitle: string;
  createdAt: number;
  // Added with the Vault. Older highlights may not have them.
  href?: string;
  prefix?: string;
  suffix?: string;
  cfi?: string;
  sourceTitle?: string;
  sourceAuthor?: string;
  sourceKind?: "book" | "article" | "inbox";
  /** Inbox cards (pasted or jotted in the Vault, not from a book): what they are. */
  kind?: "quote" | "idea" | "link" | "image" | "voice" | "file";
  /** A voice note: the recording (a file under the card id, kept forever) and its editable transcript. */
  voice?: VoiceNote;
  /** An image card: its file name under the card id in the file store, e.g. "image.jpg". */
  image?: string;
  imageMime?: string;
  /** A file card (a PDF or other file shared in that the Library cannot read): its file name under the card id, type and size. */
  file?: string;
  fileMime?: string;
  fileSize?: number;
  /** A JPEG copy for browsers that cannot show the original (a HEIC photo), made on an iPhone or iPad. */
  preview?: string;
  /** What the image says (read once, on tap); kept so the passage can be picked again without another call. */
  scan?: { text: string; title: string; author: string; kind: string };
  /** A highlight read off a paper-page photo: the Inbox image card that holds the original photo. */
  photoId?: string;
  /** The book or work a quote is from (e.g. read off a page photo's running header). */
  work?: string;
  /** Sent from outside the app (the capture key's label, e.g. "iPhone"). */
  capturedFrom?: string;
  /** Who said a pasted quote (optional). */
  attribution?: string;
  /** "margin" when this highlight was created from Margin Mode ink (underline/circle/margin note). */
  source?: "margin";
  /** A pasted link's site name and one line about it. */
  siteName?: string;
  excerpt?: string;
  /** A pasted link: false when its page has no readable article (no "Save as article"). */
  readable?: boolean;
  /** A pasted link also saved as an article in the library. */
  articleId?: string;
  /** Inbox (a shared link): how far it has been read or watched, 0..1. At 0.05 it moves to the Library; 1 is Finished. */
  progress?: number;
  /** A shared link marked finished (true) or unfinished (false) from the Library menu, like a book's read mark. */
  read?: boolean;
  /** A note written on a video's watch page: the id of that video's card (the note's source is the video). */
  videoId?: string;
  /** A block of a video's writing space: its position (0, 1, 2…). */
  videoBlock?: number;
  /** A video: share of its length actually played (not seeked past), 0..1, kept across visits. */
  watched?: number;
  /** A video: 10% of its length was actually played (when, ms). From then on it lives in Library > Watching. */
  openedAt?: number;
  /** Sent back to the Inbox from the Library (when, ms). Back in the Inbox until opened again. */
  returnedAt?: number;
  /** Inbox: pinned to the top (when, ms). Absent or 0: not pinned. */
  pinnedAt?: number;
  url?: string;
  /** The reader's own comment (typed). #tags inside it are tags. */
  note?: string;
  /** Separately stored transcripts already copied into the editable comment. */
  commentIntegration?: CommentIntegration;
  /** When each line of the comment was written, for transcripts that arrive later. */
  commentTimeline?: TimedComment[];
  /** Page keys linked with a tag page's chain button (kept apart from the text, which is never edited for them). */
  tags?: string[];
  /** Automatic suggestions, separate from the reader's writing until confirmed. */
  suggestedTags?: SuggestedTag[];
  /** Suggestions confirmed or removed by the reader, and tags unlinked by hand: never suggested again. */
  handledTagSuggestions?: string[];
  answer?: VaultAnswer;
  /** Follow-up questions under the answer, oldest first. */
  thread?: VaultTurn[];
  /** Excerpts saved from Ask AI replies, in chronological order. */
  aiClips?: AiClip[];
  /** Handwritten note (Apple Pencil), with its recognised text. */
  ink?: Ink;
  /** Whether existing margin handwriting has been converted to text. Does not change the ink. */
  marginTranscription?: MarginTranscription;
  /** Unattached margin handwriting on one chapter page. Page is the number shown when it was written. */
  marginPage?: { page: number; chapterStart: number; anchor: number; end: number; strokes: string[] };
  /** Handwriting written directly into the comment field. Independent of ink on the page. */
  noteInk?: NoteInk[];
  /** Handwriting explicitly deleted by the reader; prevents stale copies from restoring it. */
  inkDeleted?: InkDeletions;
  /** Highlights whose content was combined into this one across page breaks. */
  joinedFrom?: string[];
  /** The kept highlight, when this one went to the Bin after a join. */
  mergedInto?: string;
  updatedAt?: number;
  /** Tombstone: the reader deleted it. Kept so the deletion reaches other devices. */
  deleted?: boolean;
  /** When it went to the Bin (ms). The Bin keeps it for BIN_DAYS; Restore clears both fields. */
  deletedAt?: number;
  /** Deleted for good from the Bin (Delete now / Empty Bin). Hidden everywhere; the server keeps it in backups. */
  purged?: boolean;
  /** Earlier comment texts that were cleared, newest last. Each is recoverable from the Bin. */
  noteHistory?: NoteVersion[];
};

export type NoteVersion = { text: string; at: number };

/** Append a saved AI excerpt onto a highlight (preserving existing note and prior clips in chronological order). */
export function appendAiClip(item: VaultItem, clip: AiClip, now = Date.now()): VaultItem {
  const clean: AiClip = {
    id: clip.id,
    text: clip.text.trim(),
    ...(clip.note?.trim() ? { note: clip.note.trim() } : {}),
    createdAt: clip.createdAt || now,
  };
  return {
    ...item,
    aiClips: [...(item.aiClips || []), clean],
    updatedAt: now,
  };
}

/** Update an existing AI clip's text and/or note in place. */
export function updateAiClip(item: VaultItem, clipId: string, patch: { text?: string; note?: string }, now = Date.now()): VaultItem {
  const clips = item.aiClips || [];
  let changed = false;
  const next = clips.map((clip) => {
    if (clip.id !== clipId) return clip;
    const nextText = patch.text !== undefined ? (patch.text.trim() || clip.text) : clip.text;
    const nextNote = patch.note !== undefined ? (patch.note.trim() || undefined) : clip.note;
    if (nextText === clip.text && nextNote === clip.note) return clip;
    changed = true;
    return {
      id: clip.id,
      text: nextText,
      ...(nextNote ? { note: nextNote } : {}),
      createdAt: clip.createdAt,
    };
  });
  if (!changed) return item;
  return { ...item, aiClips: next, updatedAt: now };
}

/** Short local time label for multi-clip cards, e.g. "9:32 AM". */
export function formatClipTime(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

/** How long the Bin keeps an item before it drops out of the list (the record itself is never removed). */
export const BIN_DAYS = 30;
export const BIN_MS = BIN_DAYS * 24 * 60 * 60 * 1000;
export const MAX_NOTE_VERSIONS = 20;

/** What to call an item in the Undo toast and the Bin. */
export function itemLabel(item: Pick<VaultItem, "kind" | "voice">): string {
  if (item.voice || item.kind === "voice") return "Voice note";
  if (item.kind === "link") return "Link";
  if (item.kind === "image") return "Photo";
  if (item.kind === "file") return "File";
  if (item.kind === "idea") return "Note";
  if (item.kind === "quote") return "Quote";
  return "Passage";
}

/** A Bin entry: a deleted passage/item, or a comment that was cleared. */
export type BinEntry =
  | { key: string; type: "item"; item: VaultItem; at: number }
  | { key: string; type: "note"; item: VaultItem; at: number; text: string };

/** What the Bin holds right now: deleted items and cleared comments from the last BIN_DAYS, newest first. */
export function binEntries(items: VaultItem[], now = Date.now()): BinEntry[] {
  const out: BinEntry[] = [];
  const since = now - BIN_MS;
  for (const item of items) {
    if (item.purged) continue;
    if (item.deleted) {
      if (item.deletedAt && item.deletedAt > since) out.push({ key: item.id, type: "item", item, at: item.deletedAt });
      continue;
    }
    for (const version of item.noteHistory || []) {
      if (version.at > since && version.text.trim() && version.text !== item.note) out.push({ key: `${item.id}@${version.at}`, type: "note", item, at: version.at, text: version.text });
    }
  }
  return out.sort((a, b) => b.at - a.at);
}

/** Days left before an entry drops out of the Bin (whole days, at least 1 while it is still there). */
export function binDaysLeft(at: number, now = Date.now()): number {
  return Math.max(1, Math.ceil((at + BIN_MS - now) / (24 * 60 * 60 * 1000)));
}

/** The note history after a note changed: a cleared comment is kept; a text that comes back is no longer a "cleared" one. */
export function nextNoteHistory(history: NoteVersion[] | undefined, before: string | undefined, after: string | undefined, at: number): NoteVersion[] | undefined {
  let list = history ? [...history] : undefined;
  const was = (before || "").trim();
  const now = (after || "").trim();
  if (was && !now) list = [...(list || []).filter((v) => v.text !== before), { text: before!, at }].slice(-MAX_NOTE_VERSIONS);
  else if (now && list?.length) list = list.filter((v) => v.text.trim() !== now);
  return list;
}

export const CONTEXT_CHARS = 48;

/** W3C TextQuoteSelector style context, used to re-find a passage if offsets drift. */
export function quoteContext(text: string, start: number, end: number, size = CONTEXT_CHARS) {
  return {
    prefix: text.slice(Math.max(0, start - size), start),
    suffix: text.slice(end, end + size),
  };
}

/**
 * Find a kept passage in a chapter's text. Exact offsets win when they still
 * hold the quote; otherwise the best quote match by surrounding context and
 * distance from the old offset. Whitespace differences are tolerated.
 */
export function locateQuote(text: string, item: Pick<VaultItem, "start" | "end" | "text" | "prefix" | "suffix">): { start: number; end: number } | null {
  const quote = item.text;
  if (!quote) return null;
  if (norm(text.slice(item.start, item.end)) === norm(quote)) return { start: item.start, end: item.end };
  // Whitespace-tolerant search finds exact matches too.
  const hits = looseFind(text, quote);
  if (!hits.length) return null;
  let best = hits[0];
  let bestScore = -Infinity;
  for (const hit of hits) {
    let score = 0;
    if (item.prefix) score += overlapEnd(text.slice(Math.max(0, hit.start - item.prefix.length), hit.start), item.prefix) * 4;
    if (item.suffix) score += overlapStart(text.slice(hit.end, hit.end + item.suffix.length), item.suffix) * 4;
    score -= Math.abs(hit.start - item.start) / 1000;
    if (score > bestScore) {
      bestScore = score;
      best = hit;
    }
  }
  return best;
}

function norm(value: string) {
  return value.replace(/\s+/g, " ").trim();
}

function looseFind(text: string, quote: string): { start: number; end: number }[] {
  const words = norm(quote).split(" ").map(escape);
  if (!words.length) return [];
  const re = new RegExp(words.join("\\s+"), "g");
  const hits: { start: number; end: number }[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) && hits.length < 200) hits.push({ start: match.index, end: match.index + match[0].length });
  return hits;
}

function escape(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function overlapEnd(actual: string, wanted: string) {
  let n = 0;
  while (n < actual.length && n < wanted.length && actual[actual.length - 1 - n] === wanted[wanted.length - 1 - n]) n++;
  return n;
}

function overlapStart(actual: string, wanted: string) {
  let n = 0;
  while (n < actual.length && n < wanted.length && actual[n] === wanted[n]) n++;
  return n;
}

/**
 * A readable EPUB CFI-style locator. It names the spine item (EPUB CFI step
 * /6/2n) and the character range in the chapter's text. Jump-back uses the
 * offsets and quote; this string is for export and interop.
 */
export function cfiFor(spineIndex: number, start: number, end: number): string {
  return `epubcfi(/6/${(spineIndex + 1) * 2}!/4,:${start},:${end})`;
}

export type Source = { id: string; title: string; author: string; kind: "book" | "article" | "inbox"; url?: string; items: VaultItem[]; latest: number };

/** Cards pasted or jotted in the Vault live under this pseudo-source (never a book). */
export const INBOX_ID = "inbox";

export type VoiceNote = {
  /** File name in the file store, e.g. "voice-lq3x9a.m4a". */
  audio: string;
  /** What the browser recorded: audio/mp4 on iPhone and iPad, audio/webm in most laptop browsers. */
  mime: string;
  ms: number;
  transcript: string;
  state: "transcribing" | "done" | "failed";
  /** Why the last transcription failed (shown with a Try again). */
  error?: string;
  at: number;
};

export function duration(ms: number): string {
  // A note shorter than half a second still reads as one second, never 0:00.
  const seconds = ms > 0 ? Math.max(1, Math.round(ms / 1000)) : 0;
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function groupBySource(items: VaultItem[], titles: Map<string, { title: string; author: string; kind?: "book" | "article" | "pdf"; url?: string }> = new Map()): Source[] {
  const map = new Map<string, Source>();
  for (const item of items) {
    const known = titles.get(item.bookId);
    let source = map.get(item.bookId);
    if (!source) {
      source = {
        id: item.bookId,
        title: known?.title || item.sourceTitle || "Untitled",
        author: known?.author || item.sourceAuthor || "",
        // A PDF is a book in the Vault (its passages carry page numbers).
        kind: (known?.kind === "pdf" ? "book" : known?.kind) || item.sourceKind || "book",
        url: known?.url || item.url,
        items: [],
        latest: 0,
      };
      map.set(item.bookId, source);
    }
    source.items.push(item);
    source.latest = Math.max(source.latest, item.updatedAt || item.createdAt);
  }
  for (const source of map.values()) {
    if (source.id === INBOX_ID) {
      source.title = "Inbox";
      source.author = "";
      source.kind = "inbox";
      source.url = undefined;
      source.items.sort((a, b) => b.createdAt - a.createdAt); // newest first, like an inbox
    } else source.items.sort((a, b) => a.spineIndex - b.spineIndex || a.start - b.start);
  }
  return [...map.values()].sort((a, b) => b.latest - a.latest);
}

/**
 * A note written in one field (an Inbox idea or quote, Logseq style): its body is the note, and #tags and
 * [[links]] anywhere in it count. Book passages, links, photos and voice notes keep a separate comment.
 */
export function isOneField(item: { bookId?: string; kind?: string; image?: unknown }): boolean {
  // A quote read from a photo keeps the photo's caption as its comment (re-picking the passage replaces the body).
  return item.bookId === INBOX_ID && (item.kind === "idea" || item.kind === "quote") && !item.image;
}

/** Everything the reader wrote on a card, where #tags and [[links]] are read from. */
export function writing(item: { bookId?: string; kind?: string; image?: unknown; text?: string; note?: string; aiClips?: AiClip[]; ink?: { text?: string }; voice?: { transcript?: string }; tags?: string[] }): (string | undefined)[] {
  const linked = Array.isArray(item.tags) && item.tags.length ? item.tags.filter((tag) => typeof tag === "string").map((tag) => "#" + tag).join(" ") : undefined;
  const clipNotes = (item.aiClips || []).map((clip) => clip.note);
  return [isOneField(item) ? item.text : undefined, item.note, ...clipNotes, item.ink?.text, item.voice?.transcript, linked];
}

/**
 * One-field migration: an Inbox idea or quote that still has a separate comment gets it merged into its body
 * (the text, a blank line, then the comment). Nothing is dropped; null when there is nothing to do.
 */
export function mergeOneField<T extends { bookId?: string; kind?: string; image?: unknown; text: string; note?: string; updatedAt?: number; deleted?: boolean; purged?: boolean }>(item: T, now = Date.now()): T | null {
  if (!isOneField(item) || item.purged) return null;
  const note = (item.note || "").trim();
  if (!note) return item.note === undefined ? null : { ...item, note: undefined, updatedAt: now };
  const body = item.text.trimEnd();
  const text = body.endsWith(note) ? body : body ? `${body}\n\n${note}` : note;
  return { ...item, text, note: undefined, updatedAt: now };
}

/** #tags in a comment or handwriting text: letters, digits, - and _. Lower-cased, unique. */
export function tagsOf(...texts: (string | undefined)[]): string[] {
  const tags = new Set<string>();
  for (const text of texts) for (const match of (text || "").matchAll(/(?:^|\s)#([\p{L}\p{N}_-]{1,40})/gu)) tags.add(match[1].toLowerCase());
  return [...tags];
}

export function jumpLink(origin: string, item: Pick<VaultItem, "bookId" | "id">): string {
  return `${origin.replace(/\/$/, "")}/read/${encodeURIComponent(item.bookId)}?hl=${encodeURIComponent(item.id)}`;
}

export function fileName(title: string): string {
  const base = title.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[\\/:*?"<>|#^[\]]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  return `${base || "Untitled"}.md`;
}

function day(time: number): string {
  const d = new Date(time);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function yaml(value: string): string {
  return JSON.stringify(value);
}

/**
 * One Markdown page per source, readable by Logseq and Obsidian:
 * YAML front matter, then one outline block per highlight with the quote,
 * the note and the saved answer as child blocks, and a link back.
 */
export type MarkdownOptions = {
  /** Where the PNG of a handwritten note is, relative to the page, by entry id. */
  inkImages?: Map<string, string>;
};

export function sourceMarkdown(source: Source, origin: string, options: MarkdownOptions = {}): string {
  const head = [
    "---",
    `title: ${yaml(source.title)}`,
    source.author ? `author: ${yaml(source.author)}` : "",
    `type: ${source.kind}`,
    source.url ? `url: ${yaml(source.url)}` : "",
    source.kind === "inbox" ? "" : `source: ${yaml(`${origin.replace(/\/$/, "")}/read/${encodeURIComponent(source.id)}`)}`,
    "tags: [vellum]",
    "---",
    "",
  ].filter((line) => line !== "");
  const blocks = source.items.map((item) => {
    const inbox = item.bookId === INBOX_ID;
    // A one-field note: its first paragraph is the block, the paragraphs after it are child blocks (Logseq style).
    const [lead, ...more] = isOneField(item) ? item.text.replace(/\r/g, "").split(/\n[ \t]*\n/).filter((part) => part.trim()) : [item.text];
    const lines = [inbox && item.kind === "link" && item.url ? `- [${norm(item.text)}](${item.url})` : inbox && item.kind === "idea" ? `- ${norm(lead || "")}` : inbox && item.kind === "voice" ? `- Voice note (${duration(item.voice?.ms || 0)}): ${norm(item.voice?.transcript || item.text) || "(not transcribed)"}` : inbox && item.kind === "file" ? `- File: ${norm(item.text)}${item.capturedFrom ? ` shared from ${item.capturedFrom}` : ""} (kept in Vellum)` : inbox && item.kind === "image" ? `- Image${item.capturedFrom ? ` shared from ${item.capturedFrom}` : ""} (kept in Vellum)` : !lead?.trim() && item.aiClips?.length ? "- AI note" : `- > ${norm(lead || "")}`];
    if (inbox) {
      const source = [item.attribution, item.work ? `*${norm(item.work)}*` : ""].filter(Boolean).join(", ");
      if (source) lines.push(`  - Source: ${norm(source)}`);
      if (item.image && item.kind === "quote") lines.push("  - From a photo (kept in Vellum)");
      if (item.kind === "link" && item.excerpt) lines.push(`  - ${norm(item.excerpt)}`);
      for (const part of more) lines.push(`  - ${norm(part)}`);
    } else {
      const where = [item.chapterTitle, item.cfi || cfiFor(item.spineIndex, item.start, item.end)].filter(Boolean).join(" · ");
      lines.push(`  - Location: ${where}`);
      lines.push(`  - [Open in Vellum](${jumpLink(origin, item)})`);
    }
    if (item.note?.trim()) {
      const [first, ...rest] = item.note.trim().replace(/\r/g, "").split("\n");
      lines.push([`  - Note: ${first}`, ...rest.map((line) => `    ${line}`)].join("\n"));
    }
    if (voiceInComment(item) && item.voice && !(inbox && item.kind === "voice")) lines.push(`  - Voice note (${duration(item.voice.ms)})`);
    if (!voiceInComment(item) && item.voice && !(inbox && item.kind === "voice")) lines.push(`  - Voice note (${duration(item.voice.ms)})${item.voice.transcript.trim() ? `: ${norm(item.voice.transcript)}` : " (not transcribed)"}`);
    if (item.answer?.text?.trim()) lines.push(`  - ${item.answer.label}: ${norm(item.answer.text)}`);
    for (const turn of item.thread || []) lines.push(`    - Q: ${norm(turn.q)}\n      A: ${norm(turn.a)}`);
    for (const clip of item.aiClips || []) {
      if (clip.text?.trim()) {
        const [first, ...rest] = clip.text.trim().replace(/\r/g, "").split("\n");
        lines.push([`  - AI: ${first}`, ...rest.map((line) => `    ${line}`)].join("\n"));
        if (clip.note?.trim()) {
          const [nFirst, ...nRest] = clip.note.trim().replace(/\r/g, "").split("\n");
          lines.push([`    - Note: ${nFirst}`, ...nRest.map((line) => `      ${line}`)].join("\n"));
        }
      }
    }
    if (item.ink?.strokes.length) {
      lines.push(`  - Handwritten note${item.ink.text?.trim() ? `: ${norm(item.ink.text)}` : " (not transcribed)"}`);
      const image = options.inkImages?.get(item.id);
      if (image) lines.push(`    - ![Handwriting](${image})`);
    }
    const tags = tagsOf(...writing(item));
    if (tags.length) lines.push(`  - Tags: ${tags.map((tag) => `#${tag}`).join(" ")}`);
    lines.push(`  - Saved: [[${day(item.createdAt)}]]`);
    return lines.join("\n");
  });
  return `${head.join("\n")}\n\n${blocks.join("\n")}\n`;
}

export function vaultMarkdownFiles(sources: Source[], origin: string, options: MarkdownOptions = {}): Record<string, string> {
  const files: Record<string, string> = {};
  for (const source of sources) {
    let name = fileName(source.title);
    let n = 2;
    while (files[name]) name = fileName(`${source.title} ${n++}`);
    files[name] = sourceMarkdown(source, origin, options);
  }
  return files;
}
