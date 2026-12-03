/**
 * Ink drawn on a book's figures (diagrams, charts, photos). The figure is a fixed rectangle, so strokes are kept
 * relative to the picture: x across 0..FIG_W, y down 0..FIG_W * h / w. Any size, zoom, font or rotation draws them
 * in the same place on the picture.
 */
import { decodeStroke, strokePath, strokeWidth } from "./ink";

export const FIG_W = 1000;

export type FigureTool = "pen" | "marker";
export type FigureColour = "ink" | "red" | "blue";
/** One stroke: encoded points (shared/ink encoding, in figure units), tool and colour. */
export type FigureStroke = { p: string; t: FigureTool; c: FigureColour };

export type FigureInk = {
  id: string;
  bookId: string;
  spineIndex: number;
  /** The picture's path in the book (resolved), and which occurrence of it in the chapter. */
  asset: string;
  n: number;
  /** The picture's natural size (its aspect ratio sets the height of the ink box). */
  w: number;
  h: number;
  strokes: FigureStroke[];
  createdAt: number;
  updatedAt: number;
  deleted?: boolean;
};

export const COLOURS: Record<FigureColour, string> = { ink: "#1f1b16", red: "#c2412d", blue: "#2c5f9e" };
export const MARKER = "#f2c94c";

/** A short, stable hash (FNV-1a, base 36) so a path fits the record-id alphabet. */
export function shortHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

/** `bookId.f<spine>.<hash of asset>.<n>`: one record per figure, the same on every device. */
export function figureId(bookId: string, spineIndex: number, asset: string, n: number): string {
  return `${bookId}.f${spineIndex}.${shortHash(asset)}.${n}`;
}

/** The ink box's height for a picture of w x h. */
export function boxHeight(w: number, h: number): number {
  return w > 0 && h > 0 ? Math.round((FIG_W * h) / w) : FIG_W;
}

export function penWidth(points: ReturnType<typeof decodeStroke>, tool: FigureTool): number {
  return tool === "marker" ? 22 : strokeWidth(points, 4.2);
}

/** SVG elements (no outer <svg>) for the strokes, in figure units. */
export function strokesMarkup(strokes: FigureStroke[]): string {
  return strokes.map((stroke) => {
    const points = decodeStroke(stroke.p);
    const d = strokePath(points);
    if (!d) return "";
    const marker = stroke.t === "marker";
    const colour = marker ? MARKER : COLOURS[stroke.c] || COLOURS.ink;
    return `<path d="${d}" fill="none" stroke="${colour}" stroke-width="${penWidth(points, stroke.t)}" stroke-linecap="round" stroke-linejoin="round"${marker ? ' opacity="0.45"' : ""}/>`;
  }).join("");
}

/** A self-contained SVG: the picture (as a data URL) with its ink on top, at the picture's natural size. */
export function compositeSvg(dataUrl: string, w: number, h: number, strokes: FigureStroke[]): string {
  const bh = boxHeight(w, h);
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${w}" height="${h}" viewBox="0 0 ${FIG_W} ${bh}" preserveAspectRatio="none">`
    + `<image x="0" y="0" width="${FIG_W}" height="${bh}" preserveAspectRatio="none" href="${dataUrl}" xlink:href="${dataUrl}"/>`
    + `<g>${strokesMarkup(strokes)}</g></svg>`;
}

/** Distance from a point to a stroke (figure units): for the eraser. */
export function distanceTo(stroke: FigureStroke, x: number, y: number): number {
  const points = decodeStroke(stroke.p);
  let best = Infinity;
  for (let i = 0; i < points.length; i++) {
    const [ax, ay] = points[i];
    const [bx, by] = points[Math.min(points.length - 1, i + 1)];
    const dx = bx - ax;
    const dy = by - ay;
    const len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len)) : 0;
    best = Math.min(best, Math.hypot(x - (ax + t * dx), y - (ay + t * dy)));
  }
  return best;
}
