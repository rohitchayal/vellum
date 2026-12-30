/**
 * Convert Margin Mode ink strokes into real Vault highlights, #hashtags, and transcribed comments.
 *
 * - Runs synchronously against the margin-mode DOM right before Margin Mode turns off (or on page/chapter
 *   exit) so underlines & circled #hashtags become real Vault highlights immediately, even offline.
 * - Margin handwriting strokes are rendered to a crisp small PNG crop and transcribed via /api/ocr
 *   (Gemini vision). If offline or the network fails, the transcription job is queued in IndexedDB and
 *   automatically runs when back online, appending the comment to the highlight.
 * - 100% idempotent: deterministic highlight IDs + persisted stroke-group signatures ensure toggling
 *   Margin Mode on/off never duplicates highlights or re-transcribes already-transcribed ink.
 */
import { decodeStroke, encodeStroke, strokePath, strokeWidth, type Ink, type InkPoint } from "../../shared/ink";
import { MARGIN_FONT, type MarginInk } from "../../shared/margins";
import { legacyShape } from "../../shared/inkDeletion";
import { integrateLegacyInk } from "../../shared/commentIntegration";
import { inkFingerprint, localMarginTranscription, makeMarginTranscription, type MarginTranscription } from "../../shared/inkTranscription";
import {
  composeMarginNote,
  wordsForUnderlineLine,
  legacyWordsForUnderlineLine,
  groupUnderlines,
  extractPageStrokes,
  marginHighlightId,
  markSignature,
  pairPageMarks,
  type Box,
  type UnderlineGroup,
  type HandwritingCluster,
  type PageStroke,
  type PairedMark,
  type ExistingHighlightAnchor,
} from "../../shared/marginConvert";
import { cfiFor, quoteContext } from "../../shared/vault";
import { joinInk, ownsJoinedFiles } from "../../shared/joinHighlights";
import { joinStoredHighlights, getHighlight, getHighlightRaw, getMeta, listAllHighlights, listBookHighlightsIncludingDeleted, listHighlights, mutateHighlight, putHighlight, deleteHighlight, setMeta, type BookRecord, type Highlight } from "../storage/db";
import type { marginLayout } from "../reader/engine";
type MarginLayout = NonNullable<ReturnType<typeof marginLayout>>;

export type PlacedNote = { note: MarginInk; at: { x: number; y: number; page: number } };

export type ConvertContext = {
  book: BookRecord;
  spineIndex: number;
  chapterTitle: string;
  chunkTextStart: number;
  fullText: string;
  doc: Document;
  root: HTMLElement;
  scroller: HTMLElement;
  geo: MarginLayout;
  box: DOMRect;
  placed: PlacedNote[];
};

export type MarginOcrJob = {
  id: string;
  highlightId: string;
  bookId: string;
  image: string;
  clusterSig: string;
  createdAt: number;
};

const OCR_QUEUE_KEY = "margin-ocr-queue";

type WordBox = {
  start: number; // local offset in root.textContent
  end: number;
  text: string;
  page: number;
  // in page-space margin units
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  cx: number;
  cy: number;
};

/**
 * Measure every word in #flow in page-space margin units (fast: one TreeWalker pass over text nodes,
 * only for pages that actually have ink!).
 */
function measureWordsOnPages(
  doc: Document,
  root: HTMLElement,
  scroller: HTMLElement,
  geo: MarginLayout,
  scrollerBox: DOMRect,
  targetPages: Set<number>,
): WordBox[] {
  const words: WordBox[] = [];
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = doc.createRange();
  let offset = 0;
  let node = walker.nextNode() as Text | null;

  const toContentX = (vx: number) => vx - scrollerBox.left + scroller.scrollLeft;
  const toContentY = (vy: number) => vy - scrollerBox.top + scroller.scrollTop;

  while (node) {
    const data = node.data;
    const len = data.length;
    if (len && /\S/.test(data)) {
      // Quick coarse check: does this text node touch any target page?
      range.selectNodeContents(node);
      const nodeRects = range.getClientRects();
      let relevant = false;
      for (let i = 0; i < nodeRects.length; i++) {
        const r = nodeRects[i];
        if (r.width < 0.5 || r.height < 0.5) continue;
        const p = Math.max(0, Math.floor(toContentX(r.left + r.width / 2) / geo.step));
        if (targetPages.has(p)) { relevant = true; break; }
      }
      if (relevant) {
        const re = /\S+/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(data)) !== null) {
          const ws = m.index;
          const we = ws + m[0].length;
          range.setStart(node, ws);
          range.setEnd(node, we);
          const rects = range.getClientRects();
          for (let i = 0; i < rects.length; i++) {
            const r = rects[i];
            if (r.width < 0.5 || r.height < 0.5) continue;
            const cxPx = toContentX(r.left + r.width / 2);
            const page = Math.max(0, Math.floor(cxPx / geo.step));
            if (!targetPages.has(page)) continue;
            const pageLeftPx = page * geo.step + geo.side;
            const x0 = (toContentX(r.left) - pageLeftPx) / geo.scale;
            const x1 = (toContentX(r.right) - pageLeftPx) / geo.scale;
            const y0 = toContentY(r.top) / geo.scale;
            const y1 = toContentY(r.bottom) / geo.scale;
            words.push({
              start: offset + ws,
              end: offset + we,
              text: m[0],
              page,
              x0,
              y0,
              x1,
              y1,
              cx: (x0 + x1) / 2,
              cy: (y0 + y1) / 2,
            });
            break;
          }
        }
      }
    }
    offset += len;
    node = walker.nextNode() as Text | null;
  }

  return words;
}

/** Find the word(s) inside a circled stroke box. */
function wordsForCircle(words: WordBox[], box: Box): WordBox[] {
  const inside = words.filter((w) => {
    const ox = Math.min(w.x1, box.x1) - Math.max(w.x0, box.x0);
    const oy = Math.min(w.y1, box.y1 + 2) - Math.max(w.y0, box.y0 - 2);
    if (ox <= 0 || oy <= 0) return false;
    const wordW = Math.max(1, w.x1 - w.x0);
    const wordH = Math.max(1, w.y1 - w.y0);
    return ox / wordW >= 0.55 && oy / wordH >= 0.35;
  });
  if (inside.length) return inside.sort((a, b) => a.start - b.start);

  // Fallback: single word whose center is closest to the circle's center.
  let best: WordBox | null = null;
  let bestDist = Infinity;
  for (const w of words) {
    const d = Math.hypot(w.cx - box.cx, w.cy - box.cy);
    if (d < bestDist && d <= Math.max(box.w, box.h) * 0.9 + 16) { bestDist = d; best = w; }
  }
  return best ? [best] : [];
}

/** Find a clean sentence/line anchor near a standalone margin note's vertical center. */
function wordsForMarginAnchor(words: WordBox[], cy: number, lineHeight: number): WordBox[] {
  if (!words.length) return [];
  let closest = words[0];
  let bestDist = Infinity;
  for (const w of words) {
    const d = Math.abs(w.cy - cy);
    if (d < bestDist) { bestDist = d; closest = w; }
  }
  return words.filter((w) => Math.abs(w.cy - closest.cy) <= lineHeight * 0.5).sort((a, b) => a.start - b.start);
}

/** Render handwriting strokes from one or more clusters onto a crisp white PNG (base64, no prefix) for /api/ocr. */
export function renderHandwritingPng(clusters: HandwritingCluster[]): string {
  const allStrokes: PageStroke[] = clusters.flatMap((c) => c.strokes);
  if (!allStrokes.length || typeof document === "undefined") return "";

  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of allStrokes) {
    if (s.box.x0 < x0) x0 = s.box.x0;
    if (s.box.y0 < y0) y0 = s.box.y0;
    if (s.box.x1 > x1) x1 = s.box.x1;
    if (s.box.y1 > y1) y1 = s.box.y1;
  }
  if (!Number.isFinite(x0)) return "";

  const pad = 16;
  const wUnits = Math.max(24, x1 - x0) + pad * 2;
  const hUnits = Math.max(20, y1 - y0) + pad * 2;
  // Scale so handwriting is crisp for Gemini vision, capped at 900px on the longest side.
  const scale = Math.min(3, 900 / Math.max(wUnits, hUnits));
  const width = Math.max(64, Math.round(wUnits * scale));
  const height = Math.max(48, Math.round(hUnits * scale));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = "#000000";
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.setTransform(scale, 0, 0, scale, (pad - x0) * scale, (pad - y0) * scale);

  for (const s of allStrokes) {
    const pts: InkPoint[] = s.points.map(([x, y]) => [x, y, 0.5]);
    const d = strokePath(pts);
    if (!d) continue;
    ctx.lineWidth = Math.max(1.8, strokeWidth(pts, 2.3)) * 1.15;
    ctx.stroke(new Path2D(d));
  }
  return canvas.toDataURL("image/png").replace(/^data:image\/png;base64,/, "");
}

/** Package handwriting strokes into a compact Ink vector preview so Vault cards never go blank if OCR is pending or fails. */
export function handwritingInkFromClusters(clusters: HandwritingCluster[], now = Date.now()): Ink | undefined {
  const allStrokes: PageStroke[] = clusters.flatMap((c) => c.strokes);
  if (!allStrokes.length) return undefined;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of allStrokes) {
    if (s.box.x0 < x0) x0 = s.box.x0;
    if (s.box.y0 < y0) y0 = s.box.y0;
    if (s.box.x1 > x1) x1 = s.box.x1;
    if (s.box.y1 > y1) y1 = s.box.y1;
  }
  if (!Number.isFinite(x0)) return undefined;
  const pad = 8;
  const w = Math.max(24, Math.round(x1 - x0 + pad * 2));
  const h = Math.max(20, Math.round(y1 - y0 + pad * 2));
  const strokes = allStrokes
    .map((s) => encodeStroke(s.points.map(([x, y]) => [x - x0 + pad, y - y0 + pad, 0.5] as InkPoint)))
    .filter(Boolean);
  if (!strokes.length) return undefined;
  return { w, h, strokes, createdAt: now };
}

type ConvertedRecord = {
  /** Maps deterministic highlightId -> last converted markSignature. */
  marks: Record<string, string>;
  /** Several pages can contribute separate marks to one joined highlight. */
  joinedMarks?: Record<string, string[]>;
  /** Maps handwriting cluster signature -> transcribed text (so we never re-OCR the same strokes). */
  ocr: Record<string, string>;
};

const convertedMetaKey = (bookId: string, spineIndex: number) => `margin-converted:${bookId}:${spineIndex}`;

/**
 * Standalone handwriting in the empty space below the last line of text on the chapter's last page:
 * a free note about the chapter, not a note beside a line.
 */

const CHAPTER_WORDS = /\b(?:chapter|part|book|canto|letter|stave)\s+(?:[ivxlcdm]+|\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b|\b(?:prologue|epilogue|preface|introduction|foreword|appendix|conclusion|afterword)\b/i;

/** Whether a heading (or the text that opens the next window) reads as the start of a chapter. */
export function looksLikeChapterStart(text: string): boolean {
  const head = text.replace(/\s+/g, " ").trim().slice(0, 220);
  return CHAPTER_WORDS.test(head);
}

type ChapterHead = { offset: number; page: number; title: string };

/** Headings inside the rendered window, with the page each one starts on. */
function chapterHeadsInChunk(doc: Document, root: HTMLElement, scroller: HTMLElement, box: DOMRect, step: number, chunkTextStart: number): ChapterHead[] {
  const out: ChapterHead[] = [];
  for (const el of root.querySelectorAll("h1, h2, h3")) {
    const title = (el.textContent || "").replace(/\s+/g, " ").trim();
    if (el.tagName !== "H1" && !looksLikeChapterStart(title)) continue;
    const range = doc.createRange();
    range.selectNodeContents(root);
    try { range.setEndBefore(el); } catch { continue; }
    // An illustrated heading can start with a caption at the bottom of the previous page; the chapter
    // itself starts where its "CHAPTER …" label is, so place the heading by that label when it has one.
    let rect: DOMRect | null = null;
    const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node: Text | null;
    while ((node = walker.nextNode() as Text | null)) {
      const m = /(?:chapter|part|book)\s+(?:[ivxlcdm]+|\d+)\b/i.exec(node.data);
      if (!m) continue;
      const lr = doc.createRange();
      lr.setStart(node, m.index);
      lr.setEnd(node, Math.min(node.data.length, m.index + m[0].length));
      rect = [...lr.getClientRects()].find((r) => r.width > 0.5 || r.height > 0.5) || null;
      if (rect) break;
    }
    if (!rect) rect = el.getBoundingClientRect();
    if (rect.width < 0.5 && rect.height < 0.5) continue;
    const page = Math.max(0, Math.floor((rect.left + Math.min(rect.width / 2, 4) - box.left + scroller.scrollLeft) / Math.max(1, step)));
    out.push({ offset: chunkTextStart + range.toString().length, page, title });
  }
  return out.sort((a, b) => a.offset - b.offset);
}

/**
 * The page is the last page of a chapter when the next chapter starts on the following page,
 * or when this is the last page of the window and the window ends the chapter
 * (end of the spine file, or the next window opens a new chapter).
 */
export function pageEndsChapter(page: number, lastPage: number, headingPages: number[], chunkEnd: number, fullText: string): boolean {
  if (headingPages.some((hp) => hp === page + 1)) return true;
  if (page < lastPage) return false;
  const rest = fullText.slice(chunkEnd);
  if (!rest.trim()) return true;
  return looksLikeChapterStart(rest);
}

export function isBelowChapterEnd(clusterTopUnits: number, pageWords: { y1: number }[], lastPageOfChapter: boolean, lineHeight: number): boolean {
  if (!lastPageOfChapter || !pageWords.length) return false;
  const lastBottom = Math.max(...pageWords.map((w) => w.y1));
  return clusterTopUnits > lastBottom + lineHeight * 0.25;
}

export type ConversionResult = {
  created: number;
  updated: number;
  queuedOcr: number;
};

const normalizePassage = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * Repair highlights saved when an underline crossing the text column's edge was dropped as a connector.
 * Only the range changes, and only when the stored range is exactly one the old conversion produced.
 * Never creates, deletes or restores a highlight, and never changes comments, voice or ink.
 */
let repairQueue: Promise<unknown> = Promise.resolve();
export function repairMarginUnderlineRanges(ctx: ConvertContext): Promise<number> {
  const run = repairQueue.then(() => repairUnderlineRanges(ctx), () => repairUnderlineRanges(ctx));
  repairQueue = run.catch(() => undefined);
  return run;
}

/**
 * A device may still remember the fragments created before crossing underlines were recognized.
 * If the only difference is those recovered underlines, keep the saved highlight exactly as it is.
 */
function previouslyConvertedFragments(mark: PairedMark, sig: string, previous: string | undefined, marks: Record<string, string>): boolean {
  if (mark.kind !== "underline" || !previous?.startsWith("u:") || previous === sig) return false;
  const recovered = new Set(mark.group.strokes.filter((s) => s.crossesMargin).map((s) => s.key));
  if (!recovered.size) return false;
  const parse = (value: string) => {
    const out: Record<string, string[]> = { u: [], c: [], h: [], e: [], m: [] };
    for (const part of value.split("|")) {
      const at = part.indexOf(":");
      if (at < 0) continue;
      const kind = part.slice(0, at);
      if (!(kind in out)) continue;
      const body = part.slice(at + 1);
      if (body && kind !== "e") out[kind].push(...body.split(","));
    }
    return out;
  };
  const old = parse(previous), now = parse(sig);
  if (!old.u.length || old.u.some((k) => !now.u.includes(k))) return false;
  if (now.u.some((k) => !old.u.includes(k) && !recovered.has(k))) return false;

  // Other fragments of this passage may have received some of the same circles or handwriting.
  const known = { c: new Set(old.c), h: new Set(old.h) };
  for (const value of Object.values(marks)) {
    if (!value.startsWith("u:")) continue;
    const other = parse(value);
    if (!other.u.length || !other.u.every((k) => now.u.includes(k))) continue;
    other.c.forEach((k) => known.c.add(k));
    other.h.forEach((k) => known.h.add(k));
  }
  return now.c.every((k) => known.c.has(k)) && now.h.every((k) => known.h.has(k)) &&
    old.c.every((k) => now.c.includes(k)) && old.h.every((k) => now.h.includes(k));
}

async function repairUnderlineRanges(ctx: ConvertContext): Promise<number> {
  const byPage = new Map<number, { note: MarginInk; originYUnits: number }[]>();
  for (const item of ctx.placed) {
    if (item.note.deleted || !item.note.strokes.length) continue;
    const list = byPage.get(item.at.page) || [];
    list.push({ note: item.note, originYUnits: item.at.y / ctx.geo.scale });
    byPage.set(item.at.page, list);
  }
  if (!byPage.size) return 0;
  const highlights = await listHighlights(ctx.book.id);
  if (!highlights.some((h) => h.spineIndex === ctx.spineIndex && (h.source === "margin" || h.id.startsWith("mhl-")))) return 0;

  const allWords = measureWordsOnPages(ctx.doc, ctx.root, ctx.scroller, ctx.geo, ctx.box, new Set(byPage.keys()));
  const lineHeight = allWords.length
    ? Math.max(18, Math.min(44, (allWords[0].y1 - allWords[0].y0) * 1.35))
    : MARGIN_FONT * 1.6;
  const rootText = ctx.root.textContent || "";
  let updated = 0;

  for (const [page, placed] of byPage) {
    const words = allWords.filter((w) => w.page === page);
    const strokes = extractPageStrokes(placed, words, lineHeight);
    const underlines = strokes.filter((s) => s.kind === "underline");
    if (!underlines.some((s) => s.crossesMargin)) continue;
    const rangeOf = (group: UnderlineGroup): { start: number; end: number } | null => {
      const hit = group.lines.flatMap((line) => wordsForUnderlineLine(words, line, lineHeight));
      if (!hit.length) return null;
      return {
        start: ctx.chunkTextStart + Math.min(...hit.map((w) => w.start)),
        end: ctx.chunkTextStart + Math.max(...hit.map((w) => w.end)),
      };
    };
    const oldGroups = groupUnderlines(underlines.filter((s) => !s.crossesMargin), lineHeight);
    for (const group of groupUnderlines(underlines, lineHeight)) {
      if (!group.strokes.some((s) => s.crossesMargin)) continue;
      const next = rangeOf(group);
      if (!next) continue;
      const keys = new Set(group.strokes.map((s) => s.key));
      const oldRanges: { start: number; end: number }[] = [];
      for (const old of oldGroups) {
        if (!old.strokes.every((s) => keys.has(s.key))) continue;
        const range = rangeOf(old);
        if (range) oldRanges.push(range);
      }
      if (!oldRanges.length) continue;
      const candidates: { h: Highlight; start: number; end: number }[] = [];
      for (const old of oldRanges) {
        if (old.start === next.start && old.end === next.end) continue;
        if (old.start < next.start || old.end > next.end) continue;
        const id = marginHighlightId(ctx.book.id, ctx.spineIndex, old.start, old.end);
        // Include deleted fragments later only to decide which surviving fragment to keep.
        const h = highlights.find((item) => item.id === id);
        const raw = h || await getHighlightRaw(id);
        if (!raw || raw.spineIndex !== ctx.spineIndex || raw.start !== old.start || raw.end !== old.end) continue;
        if (raw.text !== normalizePassage(rootText.slice(old.start - ctx.chunkTextStart, old.end - ctx.chunkTextStart))) continue;
        candidates.push({ h: raw, start: old.start, end: old.end });
      }
      const content = (h: Highlight) => Number(Boolean(h.ink?.strokes.length)) + Number(Boolean(h.note?.trim())) +
        Number(Boolean(h.voice)) + Number(Boolean(h.noteInk?.length));
      candidates.sort((a, b) => content(b.h) - content(a.h) || (b.end - b.start) - (a.end - a.start) || a.start - b.start);
      const primary = candidates.find((c) => !c.h.deleted && !c.h.purged);
      if (!primary) continue;

      // If the main highlight was deleted, don't expand a leftover fragment over the deleted passage.
      const main = candidates[0];
      if (main.h.id !== primary.h.id && main.h.deleted &&
          (content(main.h) > content(primary.h) ||
           (content(main.h) === content(primary.h) && main.end - main.start > primary.end - primary.start))) continue;

      const latest = await listHighlights(ctx.book.id);
      // Another device may already have corrected a different fragment.
      if (latest.some((h) => h.spineIndex === ctx.spineIndex && h.start === next.start && h.end === next.end &&
          (h.source === "margin" || h.id.startsWith("mhl-")))) continue;

      let changed = false;
      const saved = await mutateHighlight(primary.h.id, (current) => {
        if (current.start !== primary.start || current.end !== primary.end || current.text !== primary.h.text) return null;
        changed = true;
        return {
          ...current,
          start: next.start,
          end: next.end,
          text: normalizePassage(rootText.slice(next.start - ctx.chunkTextStart, next.end - ctx.chunkTextStart)),
          ...quoteContext(ctx.fullText, next.start, next.end),
          cfi: cfiFor(ctx.spineIndex, next.start, next.end),
          updatedAt: Date.now(),
        };
      }, { silent: true });
      if (changed && saved) {
        updated++;
        const index = highlights.findIndex((h) => h.id === saved.id);
        if (index >= 0) highlights[index] = saved;
      }
    }
  }
  updated += await reconcileContinuedUnderlines(ctx);
  if (updated && typeof window !== "undefined") window.dispatchEvent(new CustomEvent("vellum:synced", { detail: { highlights: true, repair: true } }));
  return updated;
}


type UnderlineSpan = { page: number; start: number; end: number; keys: string[] };

function isMarginHighlight(h: Highlight): boolean {
  return (h.source === "margin" || h.id.startsWith("mhl-")) && !(h.id.startsWith("mhl-") && h.id.includes("-ch-"));
}

function contentScore(h: Highlight): number {
  return Number(Boolean(h.answer || h.thread?.length || h.aiClips?.length)) + Number(Boolean(h.ink?.strokes.length)) + Number(Boolean(h.note?.trim())) + Number(Boolean(h.voice)) + Number(Boolean(h.noteInk?.length)) + Number(Boolean(h.tags?.length));
}

/**
 * Underline passages drawn on each page, in chapter offsets, using the same classification and word
 * mapping as conversion.
 */
function underlineSpansByPage(ctx: ConvertContext): { spans: UnderlineSpan[]; pageRange: Map<number, { start: number; end: number }>; underlineKeys: Set<string>; chapterOf: (page: number) => number; endsChapter: (page: number) => boolean } {
  const byPage = new Map<number, { note: MarginInk; originYUnits: number }[]>();
  for (const item of ctx.placed) {
    if (item.note.deleted || !item.note.strokes.length) continue;
    const list = byPage.get(item.at.page) || [];
    list.push({ note: item.note, originYUnits: item.at.y / ctx.geo.scale });
    byPage.set(item.at.page, list);
  }
  const lastPage = Math.max(0, Math.ceil(ctx.scroller.scrollWidth / Math.max(1, ctx.geo.step)) - 1);
  const pages = new Set<number>();
  // Only annotated pages can contribute an underline or the continuation of one.
  for (const p of byPage.keys()) if (p >= 0 && p <= lastPage) pages.add(p);
  const allWords = measureWordsOnPages(ctx.doc, ctx.root, ctx.scroller, ctx.geo, ctx.box, pages);
  const lineHeight = allWords.length
    ? Math.max(18, Math.min(44, (allWords[0].y1 - allWords[0].y0) * 1.35))
    : MARGIN_FONT * 1.6;
  const wordsByPage = new Map<number, WordBox[]>();
  for (const w of allWords) {
    const list = wordsByPage.get(w.page) || [];
    list.push(w);
    wordsByPage.set(w.page, list);
  }
  const pageRange = new Map<number, { start: number; end: number }>();
  for (const [page, words] of wordsByPage) {
    pageRange.set(page, {
      start: ctx.chunkTextStart + Math.min(...words.map((w) => w.start)),
      end: ctx.chunkTextStart + Math.max(...words.map((w) => w.end)),
    });
  }
  const heads = chapterHeadsInChunk(ctx.doc, ctx.root, ctx.scroller, ctx.box, ctx.geo.step, ctx.chunkTextStart);
  const chunkText = ctx.root.textContent || "";
  const chunkEnd = ctx.chunkTextStart + chunkText.length;
  const chapterOf = (page: number) => {
    const before = heads.filter((h) => h.page <= page);
    return before.length ? before[before.length - 1].offset : ctx.chunkTextStart;
  };
  const endsChapter = (page: number) => pageEndsChapter(page, lastPage, heads.map((h) => h.page), chunkEnd, ctx.fullText);

  const spans: UnderlineSpan[] = [];
  const underlineKeys = new Set<string>();
  for (const [page, placed] of byPage) {
    const words = wordsByPage.get(page) || [];
    const strokes = extractPageStrokes(placed, words, lineHeight);
    for (const s of strokes) if (s.kind === "underline") underlineKeys.add(s.key);
    for (const group of groupUnderlines(strokes.filter((s) => s.kind === "underline"), lineHeight)) {
      const hit = group.lines.flatMap((line) => wordsForUnderlineLine(words, line, lineHeight));
      if (!hit.length) continue;
      spans.push({
        page,
        start: ctx.chunkTextStart + Math.min(...hit.map((w) => w.start)),
        end: ctx.chunkTextStart + Math.max(...hit.map((w) => w.end)),
        keys: group.strokes.map((s) => s.key),
      });
    }
  }
  return { spans, pageRange, underlineKeys, chapterOf, endsChapter };
}

type JoinedSpan = { start: number; end: number; pages: number[]; parts: UnderlineSpan[] };

/**
 * An underline on one page continues onto the next page only when it reaches the last word of its page
 * and the next page's underline starts at the first word of that page, with only whitespace between them,
 * on consecutive pages of the same chapter. If either underline stops short of the page break, or a word
 * sits between them, they are separate underlines.
 */
export function underlineContinuesAcrossPage(input: {
  previousEnd: number;
  previousPageEnd: number;
  nextStart: number;
  nextPageStart: number;
  gap: string;
  sameChapter: boolean;
  consecutivePages: boolean;
}): boolean {
  if (!input.consecutivePages || !input.sameChapter) return false;
  if (input.previousEnd < input.previousPageEnd) return false;
  if (input.nextStart > input.nextPageStart) return false;
  return !input.gap.trim();
}

/** Join underline spans that continue from the end of one page onto the start of the next page. */
function joinedUnderlineSpans(ctx: ConvertContext, info: ReturnType<typeof underlineSpansByPage>): JoinedSpan[] {
  const text = ctx.root.textContent || "";
  const spans = [...info.spans].sort((a, b) => a.page - b.page || a.start - b.start);
  const used = new Set<UnderlineSpan>();
  const out: JoinedSpan[] = [];
  for (const span of spans) {
    if (used.has(span)) continue;
    used.add(span);
    const parts = [span];
    let current = span;
    for (;;) {
      const range = info.pageRange.get(current.page);
      const nextRange = info.pageRange.get(current.page + 1);
      if (!range || !nextRange) break;
      const next = spans.find((s) => !used.has(s) && s.page === current.page + 1 && s.start <= nextRange.start);
      if (!next) break;
      const gap = text.slice(current.end - ctx.chunkTextStart, next.start - ctx.chunkTextStart);
      if (!underlineContinuesAcrossPage({
        previousEnd: current.end,
        previousPageEnd: range.end,
        nextStart: next.start,
        nextPageStart: nextRange.start,
        gap,
        sameChapter: !info.endsChapter(current.page) && info.chapterOf(current.page) === info.chapterOf(current.page + 1),
        consecutivePages: true,
      })) break;
      used.add(next);
      parts.push(next);
      current = next;
    }
    out.push({ start: parts[0].start, end: parts[parts.length - 1].end, pages: parts.map((p) => p.page), parts });
  }
  return out;
}

/**
 * One highlight for an underline continued onto the next page.
 * Also repairs highlights saved before this join, and shrinks a joined highlight when one part was erased.
 * Never drops a comment, handwriting, tags or a recording.
 */
async function reconcileContinuedUnderlines(ctx: ConvertContext): Promise<number> {
  if (!ctx.placed.length) return 0;
  const info = underlineSpansByPage(ctx);
  const joined = joinedUnderlineSpans(ctx, info);
  let changed = 0;
  const now = () => Date.now();

  const all = (await listBookHighlightsIncludingDeleted(ctx.book.id)).filter((h) => h.spineIndex === ctx.spineIndex);
  const live = all.filter((h) => !h.deleted && !h.purged && h.start < h.end && isMarginHighlight(h));

  for (const group of joined) {
    if (group.pages.length < 2) continue;
    const overlapping = live.filter((h) => h.start < group.end && h.end > group.start && h.start >= group.start && h.end <= group.end);
    if (!overlapping.length) continue;
    if (overlapping.some((h) => h.start === group.start && h.end === group.end) && overlapping.length === 1) continue;
    // A reader who deleted one part's highlight should not get that passage back through the join.
    const deletedInside = all.some((h) => h.deleted && isMarginHighlight(h) && h.start >= group.start && h.end <= group.end && h.start < h.end);
    if (deletedInside && !overlapping.some((h) => h.start === group.start && h.end === group.end)) continue;

    // Respect a piece the reader restored from the Bin after an earlier join.
    if (overlapping.some((h) => h.mergedInto)) continue;
    // Recordings and other files live under their card's id: keep the card that owns them.
    const sorted = [...overlapping].sort((a, b) => Number(ownsJoinedFiles(b)) - Number(ownsJoinedFiles(a)) || contentScore(b) - contentScore(a) || a.start - b.start);
    const primary = sorted[0];
    const others = sorted.slice(1);

    const passage = (ctx.root.textContent || "").slice(group.start - ctx.chunkTextStart, group.end - ctx.chunkTextStart).replace(/\s+/g, " ").trim();
    const saved = await joinStoredHighlights(primary.id, others.map((o) => o.id), {
      start: group.start,
      end: group.end,
      text: passage,
      ...quoteContext(ctx.fullText, group.start, group.end),
      cfi: cfiFor(ctx.spineIndex, group.start, group.end),
    });
    if (!saved) continue;
    for (const other of others) {
      const idx = live.findIndex((h) => h.id === other.id);
      if (idx >= 0) live.splice(idx, 1);
    }
    changed++;
  }

  // One part erased or undone: a highlight that covered the joined passage now covers only what is still underlined.
  const singles = joined.filter((g) => g.pages.length === 1);
  for (const h of [...live]) {
    const fresh = await getHighlightRaw(h.id);
    if (!fresh || fresh.deleted) continue;
    const coversJoin = joined.some((g) => g.pages.length >= 2 && g.start === fresh.start && g.end === fresh.end);
    if (coversJoin) continue;
    // Was this range a join of neighbouring pages whose continuation is now missing?
    const startPage = [...info.pageRange.entries()].find(([, r]) => fresh.start >= r.start && fresh.start <= r.end)?.[0];
    const endPage = [...info.pageRange.entries()].find(([, r]) => fresh.end >= r.start && fresh.end <= r.end)?.[0];
    if (startPage === undefined || endPage === undefined || endPage <= startPage) continue;
    const remaining = singles.filter((g) => g.start >= fresh.start && g.end <= fresh.end);
    if (remaining.length !== 1) continue;
    const keep = remaining[0];
    if (keep.start === fresh.start && keep.end === fresh.end) continue;
    // Only shrink when the missing part is exactly the continuation across the page break.
    const startRange = info.pageRange.get(startPage)!;
    const endRange = info.pageRange.get(endPage)!;
    const wasJoinedShape = fresh.start <= startRange.end && fresh.end >= endRange.start;
    if (!wasJoinedShape) continue;
    const passage = (ctx.root.textContent || "").slice(keep.start - ctx.chunkTextStart, keep.end - ctx.chunkTextStart).replace(/\s+/g, " ").trim();
    await mutateHighlight(fresh.id, (current) => ({
      ...current,
      start: keep.start,
      end: keep.end,
      text: passage,
      ...quoteContext(ctx.fullText, keep.start, keep.end),
      cfi: cfiFor(ctx.spineIndex, keep.start, keep.end),
      updatedAt: now(),
    }), { silent: true });
    changed++;
  }

  // A stroke that is now an underline no longer belongs on the page's handwriting card.
  for (const card of all) {
    if (!card.marginPage || card.deleted) continue;
    const drop = card.marginPage.strokes.filter((key) => info.underlineKeys.has(key));
    if (!drop.length) continue;
    const keep = card.marginPage.strokes.filter((key) => !info.underlineKeys.has(key));
    const currentCard = (await getHighlightRaw(card.id)) || card;
    const hasReaderContent = Boolean(
      currentCard.note?.trim() || currentCard.voice || currentCard.noteInk?.length || currentCard.tags?.length ||
      currentCard.answer || currentCard.thread?.length || currentCard.aiClips?.length || currentCard.image || currentCard.file ||
      currentCard.ink?.text?.trim() || currentCard.noteHistory?.length
    );
    if (!keep.length && hasReaderContent) {
      await mutateHighlight(card.id, (current) => ({ ...current, marginPage: { ...current.marginPage!, strokes: keep }, updatedAt: now() }), { silent: true });
    } else if (!keep.length) {
      await deleteHighlight(card.id, { silent: true });
    } else {
      await mutateHighlight(card.id, (current) => ({ ...current, marginPage: { ...current.marginPage!, strokes: keep }, updatedAt: now() }), { silent: true });
    }
    changed++;
  }
  return changed;
}

/**
 * Convert all Margin Mode strokes placed in the current chapter into Vault highlights + #hashtags
 * and queue any new margin handwriting for transcription.
 */
export async function convertMarginInkToVault(ctx: ConvertContext): Promise<ConversionResult> {
  if (!ctx.placed.length) return { created: 0, updated: 0, queuedOcr: 0 };

  // Group placed notes by page.
  const byPage = new Map<number, { note: MarginInk; originYUnits: number }[]>();
  for (const item of ctx.placed) {
    if (item.note.deleted || !item.note.strokes.length) continue;
    const list = byPage.get(item.at.page) || [];
    list.push({ note: item.note, originYUnits: item.at.y / ctx.geo.scale });
    byPage.set(item.at.page, list);
  }
  if (!byPage.size) return { created: 0, updated: 0, queuedOcr: 0 };

  const targetPages = new Set(byPage.keys());
  const allWords = measureWordsOnPages(ctx.doc, ctx.root, ctx.scroller, ctx.geo, ctx.box, targetPages);
  const wordsByPage = new Map<number, WordBox[]>();
  for (const w of allWords) {
    const list = wordsByPage.get(w.page) || [];
    list.push(w);
    wordsByPage.set(w.page, list);
  }

  // Estimate line height in margin units from measured words if available, else default.
  const lineHeight = allWords.length
    ? Math.max(18, Math.min(44, (allWords[0].y1 - allWords[0].y0) * 1.35))
    : MARGIN_FONT * 1.6;

  const repaired = await repairMarginUnderlineRanges(ctx);
  const marginCards = (await listBookHighlightsIncludingDeleted(ctx.book.id)).filter((h) => h.spineIndex === ctx.spineIndex);
  const processedPageCards = new Map<string, HandwritingCluster[]>();
  const existingHighlights = await listHighlights(ctx.book.id).catch(() => [] as Highlight[]);
  const metaKey = convertedMetaKey(ctx.book.id, ctx.spineIndex);
  const state: ConvertedRecord = (await getMeta<ConvertedRecord>(metaKey)) || { marks: {}, ocr: {} };
  const rootText = ctx.root.textContent || "";

  let created = 0;
  let updated = repaired;
  let queuedOcr = 0;
  const newJobs: MarginOcrJob[] = [];
  const bindings = new Map<string, string[]>();
  const bind = (id: string, sig: string) => {
    if (!sig) return;
    const list = bindings.get(id) || [];
    if (!list.includes(sig)) list.push(sig);
    bindings.set(id, list);
  };

  const lastPage = Math.max(0, Math.ceil(ctx.scroller.scrollWidth / Math.max(1, ctx.geo.step)) - 1);
  const chunkText = ctx.root.textContent || "";
    // A spine file can hold several chapters, so "end of chapter" = the page before the next chapter heading
  // (or the last page of the spine file). Chapter headings come from the book's contents, plus heading elements.
  const heads = chapterHeadsInChunk(ctx.doc, ctx.root, ctx.scroller, ctx.box, ctx.geo.step, ctx.chunkTextStart);
  const chunkEnd = ctx.chunkTextStart + chunkText.length;
  const endsChapterOn = (page: number) => pageEndsChapter(page, lastPage, heads.map((h) => h.page), chunkEnd, ctx.fullText);
  /** Title of the chapter that ends on this page: the last heading at or before it, else the spine title. */
  const chapterTitleFor = (page: number) => {
    const before = heads.filter((h) => h.page <= page);
    const title = before.length ? before[before.length - 1].title : "";
    const named = title.match(/(?:chapter|part|book)\s+(?:[ivxlcdm]+|\d+)\.?/i);
    return (named ? named[0].replace(/\.$/, "") : title) || ctx.chapterTitle || "Chapter note";
  };
  const chapterKeyFor = (page: number) => {
    const before = heads.filter((h) => h.page <= page);
    return before.length ? before[before.length - 1].offset : ctx.chunkTextStart;
  };

  for (const [page, placedNotes] of byPage) {
    const pageWords = wordsByPage.get(page) || [];
    // Measure words FIRST: underlines & circles only exist when they actually sit on/enclose real words.
    const strokes = extractPageStrokes(placedNotes, pageWords, lineHeight);
    const anchors: ExistingHighlightAnchor[] = [];
    for (const item of existingHighlights) {
      if (item.deleted || item.spineIndex !== ctx.spineIndex) continue;
      if (!(item.start < item.end)) continue;
      if (item.id.startsWith("mhl-") && item.id.includes("-ch-")) continue;
      const localStart = item.start - ctx.chunkTextStart;
      const localEnd = item.end - ctx.chunkTextStart;
      const hit = pageWords.filter((w) => w.end > localStart && w.start < localEnd);
      if (!hit.length) continue;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const w of hit) {
        if (w.x0 < x0) x0 = w.x0;
        if (w.y0 < y0) y0 = w.y0;
        if (w.x1 > x1) x1 = w.x1;
        if (w.y1 > y1) y1 = w.y1;
      }
      anchors.push({ id: item.id, start: item.start, end: item.end, box: { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 } });
    }
    const rawMarks: PairedMark[] = pairPageMarks(strokes, lineHeight, anchors);
    // Merge all free-writing clusters below the chapter's last line on this page into one unified chapter note.
    const endsHere = endsChapterOn(page);
    const chapterClusters: HandwritingCluster[] = [];
    const marks: PairedMark[] = [];
    for (const m of rawMarks) {
      if (m.kind === "margin" && (!pageWords.length || isBelowChapterEnd(m.cluster.box.y0, pageWords, endsHere, lineHeight))) {
        chapterClusters.push(m.cluster);
      } else {
        marks.push(m);
      }
    }
    if (chapterClusters.length) {
      const all = chapterClusters.flatMap((c) => c.strokes);
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const s of all) {
        if (s.box.x0 < x0) x0 = s.box.x0;
        if (s.box.y0 < y0) y0 = s.box.y0;
        if (s.box.x1 > x1) x1 = s.box.x1;
        if (s.box.y1 > y1) y1 = s.box.y1;
      }
      marks.push({
        kind: "margin",
        cluster: {
          id: all.map((s) => s.key).sort().join("|"),
          side: "text",
          strokes: all,
          box: { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 },
        },
      });
    }

    const freeClusters: HandwritingCluster[] = [];
    for (let mi = 0; mi < marks.length; mi++) {
      const mark = marks[mi];
      if (mark.kind === "margin") {
        freeClusters.push(mark.cluster);
        continue;
      }
      let spanStart = -1;
      let chapterNote = false;
      let standaloneSide = false;
      let spanEnd = -1;
      const circledWords: string[] = [];
      let clusters: HandwritingCluster[] = [];

      if (mark.kind === "underline") {
        const matched: WordBox[] = [];
        for (const line of mark.group.lines) {
          matched.push(...wordsForUnderlineLine(pageWords, line, lineHeight));
        }
        if (!matched.length) {
          // Never silently drop handwriting attached to an unmatched mark: re-queue as margin handwriting.
          if (mark.group.handwriting.length) {
            for (const cl of mark.group.handwriting) marks.push({ kind: "margin", cluster: cl });
          } else if (mark.group.strokes.length) {
            marks.push({ kind: "margin", cluster: { id: mark.group.id, side: "text", strokes: mark.group.strokes, box: mark.group.box } });
          }
          continue;
        }
        spanStart = Math.min(...matched.map((w) => w.start));
        spanEnd = Math.max(...matched.map((w) => w.end));
        for (const circle of mark.group.circles) {
          const cw = wordsForCircle(pageWords, circle.box);
          if (cw.length) circledWords.push(cw.map((w) => w.text).join(" "));
        }
        clusters = mark.group.handwriting;
      } else if (mark.kind === "existing") {
        const target = await getHighlightRaw(mark.highlightId);
        if (!target || target.deleted) continue;
        const clustersForNote = mark.handwriting;
        const clusterSig = clustersForNote.map((c) => c.id).sort().join("||");
        const cachedComment = clusterSig ? state.ocr[clusterSig] : undefined;
        const note = composeMarginNote({ existing: target.note, comment: cachedComment });
        const now = Date.now();
        const inkPreview = clustersForNote.length ? handwritingInkFromClusters(clustersForNote, now) : undefined;
        const sig = markSignature(mark);
        bind(target.id, clusterSig);
        if ((state.marks[target.id] === sig || (target.joinedFrom?.length && (state.joinedMarks?.[target.id] || []).includes(sig))) && note === target.note) continue;
        const existingInk = inkPreview && target.joinedFrom?.length && target.ink ? joinInk(target.ink, inkPreview) : inkPreview || target.ink;
        await putHighlight({ ...target, note: note || target.note, ink: existingInk, updatedAt: now }, { silent: true });
        state.marks[target.id] = sig;
        if (target.joinedFrom?.length) {
          state.joinedMarks ||= {};
          state.joinedMarks[target.id] = [...new Set([...(state.joinedMarks[target.id] || []), sig])];
        }
        updated++;
        if (clustersForNote.length && clusterSig && cachedComment === undefined) {
          const image = renderHandwritingPng(clustersForNote);
          if (image) {
            newJobs.push({
              id: ocrJobId(target.id, clusterSig),
              highlightId: target.id,
              bookId: ctx.book.id,
              image,
              clusterSig,
              createdAt: now,
            });
            queuedOcr++;
          }
        }
        continue;
      } else if (mark.kind === "circle") {
        const cw = wordsForCircle(pageWords, mark.circle.box);
        if (!cw.length) {
          // Never silently drop handwriting attached to an unmatched circle: re-queue as margin handwriting.
          if (mark.handwriting.length) {
            for (const cl of mark.handwriting) marks.push({ kind: "margin", cluster: cl });
          } else {
            marks.push({ kind: "margin", cluster: { id: mark.circle.key, side: "text", strokes: [mark.circle], box: mark.circle.box } });
          }
          continue;
        }
        spanStart = Math.min(...cw.map((w) => w.start));
        spanEnd = Math.max(...cw.map((w) => w.end));
        circledWords.push(cw.map((w) => w.text).join(" "));
        clusters = mark.handwriting;
      } else continue;

      if (!chapterNote && (spanStart < 0 || spanEnd <= spanStart)) continue;
      const chapterEnd = ctx.chunkTextStart + chunkText.length;
      const absStart = standaloneSide ? ctx.chunkTextStart + spanStart : chapterNote ? chapterEnd : ctx.chunkTextStart + spanStart;
      const absEnd = standaloneSide ? absStart : chapterNote ? chapterEnd : ctx.chunkTextStart + spanEnd;
      const passage = rootText.slice(spanStart, spanEnd).replace(/\s+/g, " ").trim();
      if (!passage && !chapterNote) continue;

      const clusterKey = "";
      // An underline over a passage that is already highlighted (e.g. the same passage underlined earlier,
      // or partly on the previous page) belongs to that highlight: never create a second, overlapping one.
      let reuse: Highlight | undefined;
      if (!chapterNote && !standaloneSide) {
        const spanLen = Math.max(1, absEnd - absStart);
        let bestOverlap = 0;
        for (const item of existingHighlights) {
          if (item.deleted || item.spineIndex !== ctx.spineIndex || !(item.start < item.end)) continue;
          if (item.id.startsWith("mhl-") && item.id.includes("-ch-")) continue;
          const ov = Math.min(absEnd, item.end) - Math.max(absStart, item.start);
          if (ov <= 0) continue;
          const itemLen = Math.max(1, item.end - item.start);
          if (ov / spanLen >= 0.6 || ov / itemLen >= 0.6) {
            if (ov > bestOverlap) { bestOverlap = ov; reuse = item; }
          }
        }
      }
      if (reuse) {
        const target = await getHighlightRaw(reuse.id);
        if (target && !target.deleted) {
          const clusterSig = clusters.map((c) => c.id).sort().join("||");
          const cachedComment = clusterSig ? state.ocr[clusterSig] : undefined;
          const note = composeMarginNote({ existing: target.note, comment: cachedComment, tags: circledWords });
          const now = Date.now();
          const inkPreview = clusters.length ? handwritingInkFromClusters(clusters, now) : undefined;
          const sig = markSignature(mark);
          // Correct a highlight previously generated by the padded mapping, in place, keeping its notes.
          // Only touch it when its stored range is exactly the range the old mapping produced for this ink.
          let correction: Partial<Highlight> = {};
          if (mark.kind === "underline" && (target.source === "margin" || target.id.startsWith("mhl-")) &&
              !target.id.includes("-ch-") && (target.start !== absStart || target.end !== absEnd)) {
            const legacy = mark.group.lines.flatMap((line) => legacyWordsForUnderlineLine(pageWords, line, lineHeight));
            if (legacy.length) {
              const oldStart = ctx.chunkTextStart + Math.min(...legacy.map((w) => w.start));
              const oldEnd = ctx.chunkTextStart + Math.max(...legacy.map((w) => w.end));
              const oldText = rootText.slice(oldStart - ctx.chunkTextStart, oldEnd - ctx.chunkTextStart).split(/\s+/).filter(Boolean).join(" ");
              if (target.start === oldStart && target.end === oldEnd && target.text === oldText &&
                  oldStart <= absStart && oldEnd >= absEnd) {
                correction = {
                  start: absStart, end: absEnd, text: passage,
                  ...quoteContext(ctx.fullText, absStart, absEnd),
                  cfi: cfiFor(ctx.spineIndex, absStart, absEnd),
                };
              }
            }
          }

          const corrected = correction.start !== undefined;
          bind(target.id, clusterSig);
          if (previouslyConvertedFragments(mark, sig, state.marks[target.id], state.marks)) state.marks[target.id] = sig;
          const joinedInk = Boolean(target.joinedFrom?.length);
          const nextInk = inkPreview
            ? joinedInk && target.ink ? joinInk(target.ink, inkPreview) : inkPreview
            : target.ink;
          const convertedBefore = joinedInk && (state.joinedMarks?.[target.id] || []).includes(sig);
          if (convertedBefore) state.marks[target.id] = sig;
          const same = !corrected && state.marks[target.id] === sig && (note || undefined) === (target.note || undefined) && (!inkPreview || !!target.ink);
          if (!same) {
            const next = { ...target, ...correction, note: note || target.note, ink: nextInk, updatedAt: now };
            await putHighlight(next, { silent: true });
            const idx = existingHighlights.findIndex((h) => h.id === target.id);
            if (idx >= 0) existingHighlights[idx] = next;
            updated++;
          }
          state.marks[target.id] = sig;
          if (joinedInk) {
            state.joinedMarks ||= {};
            state.joinedMarks[target.id] = [...new Set([...(state.joinedMarks[target.id] || []), sig])];
          }
          if (clusters.length && clusterSig && cachedComment === undefined) {
            const image = renderHandwritingPng(clusters);
            if (image) {
              newJobs.push({ id: ocrJobId(target.id, clusterSig), highlightId: target.id, bookId: ctx.book.id, image, clusterSig, createdAt: now });
              queuedOcr++;
            }
          }
          continue;
        }
      }
      const highlightId = standaloneSide
        ? `${marginHighlightId(ctx.book.id, ctx.spineIndex, -1, -1)}-ch-${chapterKeyFor(page)}-side-${clusterKey.slice(0, 48)}`
        : chapterNote
          ? `${marginHighlightId(ctx.book.id, ctx.spineIndex, -1, -1)}-ch-${chapterKeyFor(page)}`
          : marginHighlightId(ctx.book.id, ctx.spineIndex, absStart, absEnd);
      const sig = markSignature(mark);
      const existingRaw = await getHighlightRaw(highlightId);

      // Idempotency: if this exact stroke group was already converted (and highlight exists or was deliberately deleted), skip!
      if (!existingRaw?.deleted) bind(highlightId, clusters.map((c) => c.id).sort().join("||"));
      if (state.marks[highlightId] === sig && existingRaw) continue;
      // If user explicitly deleted this highlight and hasn't added any new strokes, don't resurrect it.
      if (existingRaw?.deleted && state.marks[highlightId] === sig) continue;

      // Check if we already have cached OCR text for these handwriting clusters.
      const clusterSig = clusters.map((c) => c.id).sort().join("||");
      const cachedComment = clusterSig ? state.ocr[clusterSig] : undefined;

      const note = composeMarginNote({
        existing: existingRaw && !existingRaw.deleted ? existingRaw.note : undefined,
        comment: cachedComment,
        tags: circledWords,
      });

      const context = quoteContext(ctx.fullText, absStart, absEnd);
      const now = Date.now();
      const inkPreview = clusters.length ? handwritingInkFromClusters(clusters, now) : undefined;
      const highlight: Highlight = existingRaw && !existingRaw.deleted
        ? { ...existingRaw, note, ink: inkPreview || existingRaw.ink, updatedAt: now }
        : {
            id: highlightId,
            bookId: ctx.book.id,
            spineIndex: ctx.spineIndex,
            start: absStart,
            end: absEnd,
            text: standaloneSide ? "" : chapterNote ? chapterTitleFor(page) : passage,
            chapterTitle: ctx.chapterTitle,
            createdAt: now,
            updatedAt: now,
            href: ctx.book.spine[ctx.spineIndex]?.href,
            prefix: context.prefix,
            suffix: context.suffix,
            cfi: cfiFor(ctx.spineIndex, absStart, absEnd),
            sourceTitle: ctx.book.title,
            sourceAuthor: ctx.book.author,
            sourceKind: ctx.book.kind === "article" ? "article" : "book",
            url: ctx.book.url,
            note,
            source: "margin",
            ...(inkPreview ? { ink: inkPreview } : {}),
          };

      await putHighlight(highlight, { silent: true });
      {
        const idx = existingHighlights.findIndex((h) => h.id === highlight.id);
        if (idx >= 0) existingHighlights[idx] = highlight;
        else existingHighlights.push(highlight);
      }
      state.marks[highlightId] = sig;
      if (existingRaw && !existingRaw.deleted) updated++;
      else created++;

      // Queue handwriting OCR if there are handwriting strokes not yet transcribed.
      if (clusters.length && clusterSig && cachedComment === undefined) {
        const image = renderHandwritingPng(clusters);
        if (image) {
          newJobs.push({
            id: ocrJobId(highlightId, clusterSig),
            highlightId,
            bookId: ctx.book.id,
            image,
            clusterSig,
            createdAt: now,
          });
          queuedOcr++;
        }
      }
    }
    if (freeClusters.length) {
      const chapterStart = chapterKeyFor(page);
      const anchor = pageWords.length ? ctx.chunkTextStart + Math.min(...pageWords.map((w) => w.start))
        : placedNotes[0]?.note.anchor.start ?? ctx.chunkTextStart;
      const end = pageWords.length ? ctx.chunkTextStart + Math.max(...pageWords.map((w) => w.end)) : anchor + 1;

      // Strokes already stored in cards from before page grouping stay exactly where they are.
      const oldCards = marginCards.filter((h) => !h.marginPage && h.id.startsWith("mhl-") && h.id.includes("-ch-"));
      const oldKeys = new Set<string>();
      for (const h of oldCards) {
        const sigs = [state.marks[h.id] || "", ...(h.marginTranscription?.clusters.map((c) => c.sig) || [])];
        for (const sig of sigs) {
          for (const part of sig.split("|")) {
            const body = part.replace(/^[uchem]:/, "");
            for (const key of body.split(",")) if (key) oldKeys.add(key);
          }
        }
      }
      for (const cluster of freeClusters) {
        if (!oldCards.length) break;
        const clusterKey = cluster.strokes.map((stroke) => stroke.key).sort().join(",");
        const base = marginHighlightId(ctx.book.id, ctx.spineIndex, -1, -1);
        const oldSideId = base + "-ch-" + chapterKeyFor(page) + "-side-" + clusterKey.slice(0, 48);
        let known = oldCards.some((h) => h.id === oldSideId);
        if (!known) {
          // Very old cards may have neither a local conversion record nor synced transcription metadata.
          const unknown = oldCards.filter((h) => !state.marks[h.id] && !h.marginTranscription?.clusters.length);
          if (unknown.length) {
            const shapes = cluster.strokes.map((stroke) => legacyShape(encodeStroke(decodeStroke(stroke.raw.p).map(([x, y]) => [x, y, 0.5] as InkPoint))));
            known = unknown.some((h) => {
              const have = new Set([...(h.ink?.strokes || []).map(legacyShape), ...(h.inkDeleted?.legacy || [])]);
              return shapes.every((shape) => have.has(shape));
            });
          }
        }
        if (known) for (const stroke of cluster.strokes) oldKeys.add(stroke.key);
      }

      let remaining = filterClusters(freeClusters, (key) => !oldKeys.has(key));
      if (remaining.length) {
        const keys = new Set(remaining.flatMap((c) => c.strokes.map((stroke) => stroke.key)));
        const pageCards = marginCards.filter((h) => h.marginPage);
        let existing = pageCards.find((h) => h.marginPage!.strokes.some((key) => keys.has(key)));
        if (!existing) {
          existing = pageCards.slice().reverse().find((h) => {
            const m = h.marginPage!;
            if (m.chapterStart !== chapterStart && h.chapterTitle !== chapterTitleFor(page)) return false;
            return (m.anchor >= anchor && m.anchor < end) || (anchor >= m.anchor && anchor < m.end);
          });
        }

        const baseId = marginHighlightId(ctx.book.id, ctx.spineIndex, -1, -1) + "-ch-" + chapterStart + "-page-" + anchor;
        let id = existing?.id || baseId;
        if (existing?.deleted) {
          const known = new Set(pageCards.filter((h) => h.deleted).flatMap((h) => h.marginPage!.strokes));
          remaining = filterClusters(remaining, (key) => !known.has(key));
          existing = undefined;
          // Writing added after the previous card was deleted gets a new card.
          const first = remaining[0]?.strokes[0]?.key || "";
          id = baseId + "-" + inkFingerprint({ strokes: [first] }).replace(/[^A-Za-z0-9]/g, "");
          if (remaining.length) existing = await getHighlightRaw(id);
        }

        if (remaining.length && !existing?.deleted) {
          existing = await getHighlightRaw(id);
          const previousClusters = processedPageCards.get(id) || [];
          const combined = [...previousClusters, ...remaining];
          processedPageCards.set(id, combined);
          const now = Date.now();
          const allKeys = combined.flatMap((c) => c.strokes.map((stroke) => stroke.key));
          const storedKeys = [...new Set([...(existing?.marginPage?.strokes || []), ...allKeys])];

          const generated = pageHandwritingPreview(combined, now);
          let preview = generated;
          const missing = (existing?.marginPage?.strokes || []).filter((key) => !allKeys.includes(key));
          if (existing?.ink && generated && missing.length) {
            const currentSource = new Set(ctx.placed.filter((n) => !n.note.deleted).flatMap((n) => n.note.strokes.map((_, i) => n.note.id + ":" + i)));
            if (missing.some((key) => currentSource.has(key))) {
              const have = new Set(generated.strokes.map(legacyShape));
              const extra = existing.ink.strokes.filter((stroke) => !have.has(legacyShape(stroke)));
              if (extra.length) {
                preview = {
                  ...generated,
                  w: Math.max(generated.w, existing.ink.w),
                  h: existing.ink.h + generated.h,
                  strokes: [...existing.ink.strokes, ...shiftInk(generated.strokes, existing.ink.h)],
                };
              }
            }
          }

          const beforeKeys = new Set(existing?.marginPage?.strokes || []);
          const changed = !existing || JSON.stringify([...beforeKeys].sort()) !== JSON.stringify([...storedKeys].sort());
          if (changed) {
            const appendCached = (note: string | undefined) => {
              let next = note;
              for (const c of combined) {
                const cached = state.ocr[c.id];
                if (cached !== undefined && c.strokes.some((stroke) => !beforeKeys.has(stroke.key))) next = composeMarginNote({ existing: next, comment: cached });
              }
              return next;
            };
            if (existing) {
              await mutateHighlight(id, (current) => {
                const fresh = integrateLegacyInk(current) || current;
                return {
                  ...fresh, note: appendCached(fresh.note), ink: preview || fresh.ink,
                  marginPage: { ...(fresh.marginPage || existing!.marginPage!), strokes: storedKeys }, updatedAt: now,
                };
              }, { silent: true });
              updated++;
            } else {
              const context = quoteContext(ctx.fullText, anchor, anchor);
              await putHighlight({
                id,
                bookId: ctx.book.id,
                spineIndex: ctx.spineIndex,
                start: anchor,
                end: anchor,
                text: "",
                chapterTitle: chapterTitleFor(page),
                createdAt: now,
                href: ctx.book.spine[ctx.spineIndex]?.href,
                prefix: context.prefix,
                suffix: context.suffix,
                cfi: cfiFor(ctx.spineIndex, anchor, anchor),
                sourceTitle: ctx.book.title,
                sourceAuthor: ctx.book.author,
                sourceKind: ctx.book.kind === "article" ? "article" : "book",
                url: ctx.book.url,
                note: appendCached(undefined),
                source: "margin",
                ink: preview,
                marginPage: { page: page + 1, chapterStart, anchor, end, strokes: storedKeys },
              });
              created++;
            }
            const savedCard = await getHighlightRaw(id);
            if (savedCard) {
              const at = marginCards.findIndex((h) => h.id === id);
              if (at >= 0) marginCards[at] = savedCard;
              else marginCards.push(savedCard);
            }
          }
          state.marks[id] = "m:" + storedKeys.join(",");

          const queued = changed ? await readQueuedMarginJobs() : [];
          for (const c of combined) {
            bind(id, c.id);
            if (!changed || state.ocr[c.id] !== undefined) continue;
            if (existing?.marginTranscription?.clusters.some((t) => t.sig === c.id && t.state === "done")) continue;
            if (queued.some((j) => j.highlightId === id && j.clusterSig === c.id)) continue;
            const jobId = ocrJobId(id, c.id);
            if (newJobs.some((j) => j.id === jobId)) continue;
            const image = renderHandwritingPng([c]);
            if (image) {
              newJobs.push({ id: jobId, highlightId: id, bookId: ctx.book.id, image, clusterSig: c.id, createdAt: now });
              queuedOcr++;
            }
          }
        }
      }
    }
  }

  await setMeta(metaKey, state);

  // Share conversion status with other devices without changing the handwriting.
  for (const [id, sigs] of bindings) {
    await mutateHighlight(id, (current) => {
      if (!current.ink?.strokes.length) return null;
      const latest = current.marginTranscription;
      const clusters: MarginTranscription["clusters"] = sigs.map((sig) => {
        const cached = state.ocr[sig];
        return { sig, state: cached === undefined ? "pending" : cached.trim() ? "done" : "failed" };
      });
      // Another device may already have transcribed the same unchanged handwriting.
      if (latest && latest.ink === inkFingerprint(current.ink) && latest.state === "done" &&
          keysOf(latest.clusters.map((c) => c.sig)) === keysOf(sigs)) return null;
      const next = makeMarginTranscription(current.ink, clusters);
      return JSON.stringify(latest) === JSON.stringify(next) ? null : { ...current, marginTranscription: next };
    }, { silent: true });
  }

  if (newJobs.length) {
    // Append separate parts of a comment in the order the reader wrote them.
    const writtenAt = new Map(ctx.placed.map(({ note }) => [note.id, note.createdAt || 0]));
    const jobTime = (job: MarginOcrJob) => {
      const times = job.clusterSig.split("|").filter(Boolean).map((key) => writtenAt.get(key.slice(0, key.lastIndexOf(":"))))
        .filter((t): t is number => t !== undefined);
      return times.length ? Math.min(...times) : Infinity;
    };
    newJobs.sort((a, b) => {
      const ta = jobTime(a), tb = jobTime(b);
      return ta === tb ? 0 : ta < tb ? -1 : 1;
    });
    await enqueueMarginOcrJobs(newJobs, ctx.book.id, ctx.spineIndex);
    void processMarginOcrQueue().catch(() => undefined);
  }

  updated += await reconcileContinuedUnderlines(ctx);

  if (created || updated) {
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("vellum:synced", { detail: { highlights: true } }));
  }

  return { created, updated, queuedOcr };
}

/** Show separate margin notes together without the large gaps between their positions on the page. */
function pageHandwritingPreview(clusters: HandwritingCluster[], now: number): Ink | undefined {
  if (clusters.length <= 1) return handwritingInkFromClusters(clusters, now);
  const parts = [...clusters]
    .sort((a, b) => Math.min(...a.strokes.map((s) => s.box.y0)) - Math.min(...b.strokes.map((s) => s.box.y0)))
    .map((cluster) => handwritingInkFromClusters([cluster], now))
    .filter((ink): ink is Ink => Boolean(ink));
  if (!parts.length) return undefined;
  let y = 0;
  const strokes: string[] = [];
  for (const part of parts) {
    strokes.push(...shiftInk(part.strokes, y));
    y += part.h;
  }
  return { w: Math.max(...parts.map((part) => part.w)), h: y, strokes, createdAt: now };
}

function shiftInk(strokes: string[], dy: number): string[] {
  return strokes.map((stroke) => encodeStroke(decodeStroke(stroke).map(([x, y, pressure]) => [x, y + dy, pressure] as InkPoint)));
}

function filterClusters(clusters: HandwritingCluster[], keep: (key: string) => boolean): HandwritingCluster[] {
  return clusters.flatMap((cluster) => {
    const strokes = cluster.strokes.filter((stroke) => keep(stroke.key));
    if (!strokes.length) return [];
    return [strokes.length === cluster.strokes.length ? cluster : { ...cluster, id: strokes.map((stroke) => stroke.key).sort().join("|"), strokes }];
  });
}

async function readQueuedMarginJobs(): Promise<MarginOcrJob[]> {
  return (await getMeta<MarginOcrJob[]>(OCR_QUEUE_KEY)) || [];
}

type StoredJob = MarginOcrJob & { spineIndex: number };

function notifyOcrQueue() {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("vellum:ocr-queue"));
}

/** Stroke keys begin with the book and chapter, so every OCR job needs the full set of strokes as its identity. */
export function ocrJobId(highlightId: string, clusterSig: string): string {
  return "ocr-" + highlightId + "-" + clusterSig;
}

export async function enqueueMarginOcrJobs(jobs: MarginOcrJob[], bookId: string, spineIndex: number): Promise<void> {
  const queue = (await getMeta<StoredJob[]>(OCR_QUEUE_KEY)) || [];
  for (const job of jobs) {
    const stored = { ...job, bookId, spineIndex };
    // Also recognize pending jobs saved under the old, truncated ids.
    const index = queue.findIndex((j) =>
      j.id === job.id ||
      (j.highlightId === job.highlightId && j.bookId === bookId && j.spineIndex === spineIndex && j.clusterSig === job.clusterSig)
    );
    if (index >= 0) queue[index] = stored;
    else queue.push(stored);
  }
  await setMeta(OCR_QUEUE_KEY, queue);
  notifyOcrQueue();
}

function keysOf(sigs: string[]): string {
  return [...new Set(sigs.flatMap((sig) => sig.split(/[|,]/).filter(Boolean)))].sort().join("|");
}

/** Read this chapter's conversion status; older devices only keep it locally. */
export async function readLegacyInkStatus(item: Highlight): Promise<MarginTranscription | undefined> {
  if (!item.ink) return undefined;
  const converted = await getMeta<ConvertedRecord>(convertedMetaKey(item.bookId, item.spineIndex));
  const queued = await listMarginOcrJobs();
  return localMarginTranscription(item, converted, queued);
}

async function recordMarginTranscription(job: StoredJob, result: "done" | "failed") {
  const item = await getHighlight(job.highlightId);
  if (!item?.ink) return;
  const local = await readLegacyInkStatus(item);
  await mutateHighlight(job.highlightId, (current) => {
    if (!current.ink) return null;
    const previous = current.marginTranscription;
    let clusters: MarginTranscription["clusters"];
    if (previous && previous.ink === inkFingerprint(current.ink)) {
      clusters = previous.clusters.map((c) => ({ ...c }));
    } else {
      clusters = [{ sig: job.clusterSig, state: result }];
      if (local && local.state !== "done" && result === "done") {
        // Keep another unconverted part visible until it has its own text.
        const own = new Set(keysOf([job.clusterSig]).split("|"));
        const others = keysOf(local.clusters.map((c) => c.sig)).split("|").filter((k) => k && !own.has(k));
        if (others.length) clusters.push({ sig: others.join("|"), state: local.state });
      }
    }
    const index = clusters.findIndex((c) => c.sig === job.clusterSig || keysOf([c.sig]) === keysOf([job.clusterSig]));
    if (index >= 0) clusters[index] = { ...clusters[index], state: result };
    else if (previous) {
      const own = keysOf([job.clusterSig]);
      const remaining = clusters.flatMap((c) => {
        const other = own.split("|");
        const left = keysOf([c.sig]).split("|").filter((k) => k && !other.includes(k));
        return left.length ? [{ sig: left.join("|"), state: c.state }] : [];
      });
      clusters = [...remaining, { sig: job.clusterSig, state: result }];
    }
    const next = makeMarginTranscription(current.ink, clusters);
    return JSON.stringify(previous) === JSON.stringify(next) ? null : { ...current, marginTranscription: next };
  }, { silent: true });
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("vellum:ocr-queue"));
}

/** Publish conversion status saved before this status synced between devices. */
export async function backfillMarginTranscriptions(): Promise<void> {
  const queued = await listMarginOcrJobs();
  const chapters = new Map<string, ConvertedRecord | undefined>();
  for (const item of await listAllHighlights()) {
    if (!item.ink?.strokes.length) continue;
    if (item.marginTranscription?.ink === inkFingerprint(item.ink)) continue;
    const key = convertedMetaKey(item.bookId, item.spineIndex);
    if (!chapters.has(key)) chapters.set(key, await getMeta<ConvertedRecord>(key));
    const local = localMarginTranscription(item, chapters.get(key), queued);
    if (!local) continue;
    await mutateHighlight(item.id, (current) => {
      if (!current.ink || inkFingerprint(current.ink) !== local.ink) return null;
      if (current.marginTranscription?.ink === local.ink) return null;
      return { ...current, marginTranscription: local };
    }, { silent: true });
  }
}

export async function listMarginOcrJobs(): Promise<StoredJob[]> {
  return (await getMeta<StoredJob[]>(OCR_QUEUE_KEY)) || [];
}

/** Highlight IDs currently waiting for handwriting OCR. */
export async function listPendingOcrHighlightIds(): Promise<Set<string>> {
  const jobs = await listMarginOcrJobs();
  return new Set(jobs.map((j) => j.highlightId));
}

let ocrRunning = false;

/**
 * Drain queued margin handwriting OCR jobs via /api/ocr.
 * Works online immediately and automatically resumes when back online if offline/network fails.
 */
async function currentJoinedHighlightId(id: string): Promise<string> {
  const seen = new Set<string>();
  let current = id;
  while (!seen.has(current)) {
    seen.add(current);
    const h = await getHighlightRaw(current);
    if (!h || !h.deleted || !h.mergedInto) break;
    current = h.mergedInto;
  }
  return current;
}

export async function processMarginOcrQueue(
  transcribe: (image: string) => Promise<{ text: string; networkError?: boolean }> = defaultTranscribe,
): Promise<number> {
  if (ocrRunning) return 0;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return 0;
  ocrRunning = true;
  let done = 0;
  try {
    const queue = (await getMeta<StoredJob[]>(OCR_QUEUE_KEY)) || [];
    if (!queue.length) return 0;
    const remaining: StoredJob[] = [];
    for (let i = 0; i < queue.length; i++) {
      const job = queue[i];
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        remaining.push(...queue.slice(i));
        break;
      }
      const res = await transcribe(job.image);
      if (res.networkError) {
        job.highlightId = await currentJoinedHighlightId(job.highlightId);
        remaining.push(...queue.slice(i));
        await recordMarginTranscription(job, "failed").catch(() => undefined);
        break;
      }
      const text = res.text.trim();
      job.highlightId = await currentJoinedHighlightId(job.highlightId);
      // Cache the transcription (even empty) so we never re-OCR the same strokes.
      const metaKey = convertedMetaKey(job.bookId, job.spineIndex);
      const state: ConvertedRecord = (await getMeta<ConvertedRecord>(metaKey)) || { marks: {}, ocr: {} };
      state.ocr[job.clusterSig] = text;
      await setMeta(metaKey, state);

      if (text) {
        const hl = await getHighlight(job.highlightId);
        if (hl) {
          const nextNote = composeMarginNote({ existing: hl.note, comment: text });
          if (nextNote !== hl.note) {
            await putHighlight({ ...hl, note: nextNote, updatedAt: Date.now() }, { silent: true });
            if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("vellum:synced", { detail: { highlights: true } }));
          }
        }
      }
      await recordMarginTranscription(job, text ? "done" : "failed").catch(() => undefined);
      done++;
    }
    await setMeta(OCR_QUEUE_KEY, remaining);
    notifyOcrQueue();
  } finally {
    ocrRunning = false;
  }
  return done;
}

async function defaultTranscribe(image: string): Promise<{ text: string; networkError?: boolean }> {
  try {
    const response = await fetch("/api/ocr", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ image }),
    });
    if (!response.ok) {
      // Never cache an empty transcription on 4xx/5xx/transient errors — keep the job retryable.
      return { text: "", networkError: true };
    }
    const data = (await response.json()) as { text?: string };
    return { text: (data.text || "").trim() };
  } catch {
    return { text: "", networkError: true };
  }
}

let queueStarted = false;
export function startMarginOcrQueue(): void {
  if (queueStarted || typeof window === "undefined") return;
  queueStarted = true;
  const kick = () => { void processMarginOcrQueue().catch(() => undefined); };
  window.setTimeout(() => { void backfillMarginTranscriptions().catch(() => undefined); }, 2500);
  window.addEventListener("online", kick);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") kick(); });
  window.setTimeout(kick, 2000);
}

export { wordsForUnderlineLine };
