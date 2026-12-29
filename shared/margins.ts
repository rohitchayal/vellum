/**
 * Margin mode: handwriting on the page of a reflowable book.
 *
 * In margin mode the text is laid out at one fixed size in "margin units" (u): a column MARGIN_COLUMN u wide, type
 * MARGIN_FONT u, with wide writable margins either side. A device draws one unit as `scale` CSS px (smaller on a
 * phone, larger on a big screen), so every device breaks the lines the same way and the ink lands in the same place.
 *
 * Each note (strokes written together) is anchored to the line it was written beside: the chapter text offset of
 * a character on that line plus a short prefix to re-find it. Strokes are kept in units from an origin at the text
 * column's left edge (x) and that line's top (y), so margin ink stays in the margin and follows its line.
 */
import { decodeStroke, strokePath, strokeWidth } from "./ink";
import { COLOURS, MARKER, distanceTo, type FigureColour, type FigureStroke, type FigureTool } from "./figures";

export const MARGIN_COLUMN = 440;
export const MARGIN_FONT = 18;
/** The layout the notes were written in; a future change to the margin layout bumps it. */
export const MARGIN_LAYOUT = "m1";
/**
 * A book's margin-mode text: size (in margin units) and line spacing. Set per book before any note is written; the
 * notes then carry it in their layout id, so the book stays locked to it (handwriting stays beside its words).
 * The original layout ("m1") is 18 units at normal spacing; every note written before this existed carries it.
 */
export type MarginSpacing = "compact" | "normal" | "relaxed" | "loose";
export type MarginText = { size: number; spacing: MarginSpacing };
export const MARGIN_TEXT: MarginText = { size: MARGIN_FONT, spacing: "normal" };
export const MARGIN_SIZE_MIN = 15;
export const MARGIN_SIZE_MAX = 24;
const SPACINGS: MarginSpacing[] = ["compact", "normal", "relaxed", "loose"];

/** The layout id notes written with this text carry ("m1" for the original, else "m1/<size>/<spacing>"). */
export function marginLayoutId(text: MarginText): string {
  return text.size === MARGIN_TEXT.size && text.spacing === MARGIN_TEXT.spacing ? MARGIN_LAYOUT : `${MARGIN_LAYOUT}/${text.size}/${text.spacing}`;
}

/** The text a layout id stands for (anything unknown is the original layout). */
export function marginTextOf(layout: string | undefined): MarginText {
  const m = /^m1\/(\d{2})\/(compact|normal|relaxed|loose)$/.exec(layout || "");
  if (!m) return { ...MARGIN_TEXT };
  const size = Math.max(MARGIN_SIZE_MIN, Math.min(MARGIN_SIZE_MAX, Number(m[1])));
  return { size, spacing: SPACINGS.includes(m[2] as MarginSpacing) ? (m[2] as MarginSpacing) : "normal" };
}

/** The text a book's margin mode is locked to: that of its notes (the earliest written), or null while it has none. */
export function lockedMarginText(notes: Iterable<MarginInk>): MarginText | null {
  let first: MarginInk | null = null;
  for (const note of notes) {
    if (note.deleted || !note.strokes.length) continue;
    if (!first || note.createdAt < first.createdAt) first = note;
  }
  return first ? marginTextOf(first.layout) : null;
}

/** Ink over the text: this opacity, blended (multiply on light paper, screen on dark) so the words show through. */
export const OVER_TEXT_OPACITY = 0.5;

export type { FigureStroke as MarginStroke, FigureTool as MarginTool, FigureColour as MarginColour };

export type MarginInk = {
  id: string;
  bookId: string;
  spineIndex: number;
  /** Chapter text offset of a character on the anchor line, and the text from there (to re-find it). */
  anchor: { start: number; prefix: string };
  /** Strokes in margin units from (text column left edge, anchor line top). */
  strokes: FigureStroke[];
  layout: string;
  createdAt: number;
  updatedAt: number;
  deleted?: boolean;
};

/** How a screen this wide lays out margin mode: px per unit, the text column and each side margin (px). */
export function marginGeometry(width: number): { scale: number; column: number; side: number } {
  const minSide = width < 600 ? 26 : 150;
  const scale = Math.max(0.55, Math.min(1.25, (width - 2 * minSide) / MARGIN_COLUMN));
  const column = Math.round(MARGIN_COLUMN * scale);
  const side = Math.max(0, Math.floor((width - column) / 2));
  return { scale, column, side };
}

/** The portrait reading area of this device, using the original portrait Margin Mode layout. */
export function portraitMarginPage(pxWidth: number, pxHeight: number) {
  const w = Math.max(1, pxWidth), h = Math.max(1, pxHeight);
  const old = marginGeometry(w);
  const column = Math.max(1, w - old.side * 2);
  return {
    pxWidth: w, pxHeight: h, scale: old.scale, side: old.side, column,
    width: w / old.scale, height: h / old.scale,
    left: -old.side / old.scale, right: (w - old.side) / old.scale,
  };
}
export type PortraitMarginPage = ReturnType<typeof portraitMarginPage>;

export type MarginOverflow = { x: number; y: number; top?: number; bottom?: number; left?: number; right?: number };

/** Fit this device's portrait sheet into the available area. Overflow only adds display space for older ink. */
export function fixedMarginGeometry(width: number, height: number, overflow: MarginOverflow = { x: 0, y: 0 }, sheet: PortraitMarginPage = portraitMarginPage(width, height)) {
  const w = Math.max(1, width), h = Math.max(1, height);
  const above = overflow.top ?? overflow.y, below = overflow.bottom ?? overflow.y;
  const before = overflow.left ?? overflow.x, after = overflow.right ?? overflow.x;
  const scale = Math.min(w / (sheet.width + before + after), h / (sheet.height + above + below));
  const k = scale / sheet.scale;
  const pageHeight = sheet.pxHeight * k;
  const pageWidth = sheet.pxWidth * k;
  const left = (w - pageWidth + (before - after) * scale) / 2;
  const right = left + pageWidth;
  const margin = sheet.side * k;
  const side = left + margin;
  const column = sheet.column * k;
  return { sheet, scale, column, side, margin, left, right, top: Math.max(0, (h - pageHeight + (above - below) * scale) / 2), pageHeight };
}

/** A new note's id: `bookId.m<spine>.<time><random>` (fits the record-id alphabet). */
export function marginId(bookId: string, spineIndex: number, now = Date.now()): string {
  const rand = Math.floor(Math.random() * 36 ** 4).toString(36).padStart(4, "0");
  return `${bookId}.m${spineIndex}.${now.toString(36)}${rand}`.slice(0, 128);
}

/** Pen and marker widths in units (the pen follows pressure). */
export function marginWidth(points: ReturnType<typeof decodeStroke>, tool: FigureTool): number {
  return tool === "marker" ? 13 : strokeWidth(points, 2.3);
}

/** Red and blue lifted for a dark page (the same pens, readable at night). */
const NIGHT: Record<FigureColour, string> = { ink: COLOURS.ink, red: "#ec8a72", blue: "#8db4ec" };

/** A stroke's colour; on a dark page (`readColour` given) plain ink follows the text colour and red and blue lighten. */
export function marginColour(stroke: Pick<FigureStroke, "t" | "c">, readColour?: string): string {
  if (stroke.t === "marker") return MARKER;
  if (readColour) return stroke.c === "ink" ? readColour : NIGHT[stroke.c] || readColour;
  return COLOURS[stroke.c] || COLOURS.ink;
}

/** SVG paths for a note's strokes, in units. */
export function marginMarkup(strokes: FigureStroke[], readColour?: string): string {
  return strokes.map((stroke) => {
    const points = decodeStroke(stroke.p);
    const d = strokePath(points);
    if (!d) return "";
    const marker = stroke.t === "marker";
    return `<path d="${d}" fill="none" stroke="${marginColour(stroke, readColour)}" stroke-width="${marginWidth(points, stroke.t)}" stroke-linecap="round" stroke-linejoin="round"${marker ? ' opacity="0.5"' : ""}/>`;
  }).join("");
}

/** Where the anchor is now: the given offset if the text there still matches, else the nearest place the prefix occurs. */
export function findAnchor(text: string, start: number, prefix: string): number {
  if (!prefix || text.startsWith(prefix, start)) return start;
  let best = -1;
  for (let at = text.indexOf(prefix); at >= 0; at = text.indexOf(prefix, at + 1)) {
    if (best < 0 || Math.abs(at - start) < Math.abs(best - start)) best = at;
  }
  return best >= 0 ? best : start;
}

/** Strokes of a note within `radius` units of (x, y). */
export function strokesNear(strokes: FigureStroke[], x: number, y: number, radius: number): number[] {
  const hits: number[] = [];
  strokes.forEach((stroke, i) => { if (distanceTo(stroke, x, y) <= radius) hits.push(i); });
  return hits;
}
