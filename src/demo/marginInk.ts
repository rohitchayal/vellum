/**
 * Demo Mode only: pre-drawn "Apple Pencil" ink for the 2-tap Margin -> Save to Vault flow.
 * Builds a real MarginInk note (same storage and rendering as handwriting) whose underline sits right under a
 * visible, not-yet-highlighted Chapter I sentence, plus a small handwritten "#ideas" in the right margin.
 */
import { encodeStroke, type InkPoint } from "../../shared/ink";
import { MARGIN_LAYOUT, type MarginInk } from "../../shared/margins";
import { rangeFromOffsets } from "../reader/engine";
import type { FigureStroke } from "../../shared/figures";

export const DEMO_INK_NOTE = "demo-margin-ink";
export const DEMO_INK_OCR = "Gossip travels faster than facts #ideas";

const CANDIDATES = [
  "However little known the feelings or views of such a man may be on his first entering a neighbourhood, this truth is so well fixed in the minds of the surrounding families, that he is considered as the rightful property of some one or other of their daughters.",
  "\u201cMy dear Mr. Bennet,\u201d said his lady to him one day, \u201chave you heard that Netherfield Park is let at last?\u201d",
  "Mr. Bennet replied that he had not.",
];

const normChar = (c: string) => (/\s/.test(c) ? " " : c.replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"'));

/** Whitespace-collapsed text plus, for each collapsed index, the original index. */
function collapse(text: string): { out: string; map: number[] } {
  let out = "";
  const map: number[] = [];
  let space = false;
  for (let i = 0; i < text.length; i++) {
    const c = normChar(text[i]);
    if (c === " ") {
      if (space) continue;
      space = true;
    } else space = false;
    out += c;
    map.push(i);
  }
  return { out, map };
}

type Line = { x0: number; x1: number; top: number; bottom: number };

export type DemoInk = { note: MarginInk; sentence: string };

/** Find a sentence in the frame's text and measure its line boxes; returns a note anchored to its first line. */
export function buildDemoInk(opts: {
  frame: HTMLIFrameElement;
  bookId: string;
  spineIndex: number;
  textStart: number;
  highlighted: { id: string; start: number; end: number }[];
  geo: { scale: number; side: number; step: number; height: number };
  layout?: string;
}): DemoInk | null {
  const doc = opts.frame.contentDocument;
  const root = doc?.getElementById("flow");
  const scroller = doc?.getElementById("scroller");
  if (!doc || !root || !scroller) return null;
  const rawText = root.textContent || "";
  const { out: text, map } = collapse(rawText);
  const box = scroller.getBoundingClientRect();
  const { scale, side, step } = opts.geo;
  const page = Math.round(scroller.scrollLeft / Math.max(1, step));
  const viewW = doc.documentElement.clientWidth;
  const viewH = scroller.clientHeight;

  for (const sentence of CANDIDATES) {
    const hit = text.indexOf(collapse(sentence).out.trim());
    if (hit < 0) continue;
    const at = map[hit];
    const end = map[hit + collapse(sentence).out.trim().length - 1] + 1;
    const abs0 = opts.textStart + at;
    const abs1 = opts.textStart + end;
    // Skip sentences the reader already highlighted, except one converted from this demo ink earlier (repeat visits reuse it).
    if (opts.highlighted.some((h) => !h.id.startsWith("mhl-") && h.start < abs1 && h.end > abs0)) continue;
    const range = rangeFromOffsets(root, at, end);
    if (!range) continue;
    const rects = [...range.getClientRects()].filter((r) => r.width > 1 && r.height > 1);
    if (!rects.length) continue;
    // Group rects into lines.
    const lines: Line[] = [];
    for (const r of rects) {
      const line = lines.find((l) => Math.abs(l.top - r.top) < r.height * 0.5);
      if (line) { line.x0 = Math.min(line.x0, r.left); line.x1 = Math.max(line.x1, r.right); line.top = Math.min(line.top, r.top); line.bottom = Math.max(line.bottom, r.bottom); }
      else lines.push({ x0: r.left, x1: r.right, top: r.top, bottom: r.bottom });
    }
    lines.sort((a, b) => a.top - b.top);
    // The whole sentence must be on the page on screen.
    const onPage = lines.every((l) => {
      const cx = (l.x0 + l.x1) / 2 - box.left + scroller.scrollLeft;
      return Math.floor(cx / step) === page && l.x0 >= -1 && l.x1 <= viewW + 1 && l.top >= -1 && l.bottom <= viewH + 1;
    });
    if (!onPage) continue;

    const first = lines[0];
    const originX = page * step + side;
    const originY = first.top - box.top + scroller.scrollTop;
    const ux = (vx: number) => (vx - box.left + scroller.scrollLeft - originX) / scale;
    const uy = (vy: number) => (vy - box.top + scroller.scrollTop - originY) / scale;

    const strokes: FigureStroke[] = [];
    lines.forEach((l, li) => {
      const x0 = ux(l.x0) + 1;
      const x1 = ux(l.x1) - 1;
      const y = uy(l.bottom) + 1.2;
      const pts: InkPoint[] = [];
      const n = Math.max(8, Math.round((x1 - x0) / 6));
      for (let i = 0; i <= n; i++) {
        const t = i / n;
        const wobble = Math.sin(t * Math.PI * 2.2 + li) * 0.7 + Math.sin(t * Math.PI) * 0.9;
        pts.push([x0 + (x1 - x0) * t, y + wobble - t * 0.6, 0.55 + 0.15 * Math.sin(t * Math.PI)]);
      }
      strokes.push({ p: encodeStroke(pts), t: "pen", c: "ink" });
    });

    // Handwritten "#ideas" in the right margin beside the sentence, kept inside the page.
    const marginLeft = (step - side - originX) / scale;
    const marginRight = (step - originX) / scale;
    for (const st of writeIdeas(marginLeft, marginRight, lines, uy)) strokes.push(st);

    const now = Date.now();
    return {
      sentence,
      note: {
        id: DEMO_INK_NOTE,
        bookId: opts.bookId,
        spineIndex: opts.spineIndex,
        anchor: { start: abs0, prefix: (root.textContent || "").slice(at, at + 24) },
        strokes,
        layout: opts.layout || MARGIN_LAYOUT,
        createdAt: now,
        updatedAt: now,
      },
    };
  }
  return null;
}

/** Strokes spelling "#ideas" in a loose handwritten style, fitted into the right margin [marginLeft, marginRight]. */
function writeIdeas(marginLeft: number, marginRight: number, lines: Line[], uy: (vy: number) => number): FigureStroke[] {
  const word = "#ideas";
  const unitsPerGlyph = 7;
  const totalUnits = unitsPerGlyph * word.length - 1;
  const avail = Math.max(10, marginRight - marginLeft - 5);
  const size = Math.min(1.15, avail / totalUnits);
  const w = totalUnits * size;
  const startX = marginLeft + 2.5 + Math.max(0, (avail - w) / 2);
  const midY = (uy(lines[0].top) + uy(lines[0].bottom)) / 2 + (lines.length > 1 ? (uy(lines[1].bottom) - uy(lines[0].bottom)) * 0.5 : 0);
  const top = midY - 6 * size;
  const out: FigureStroke[] = [];
  [...word].forEach((ch, gi) => {
    const g = GLYPHS[ch];
    if (!g) return;
    for (const path of g) {
      const pts: InkPoint[] = path.map(([x, y], i) => [
        startX + (gi * unitsPerGlyph + x) * size + Math.sin(i * 1.7 + gi) * 0.12,
        top + y * size + Math.cos(i * 1.3 + gi) * 0.1,
        0.5,
      ]);
      if (pts.length >= 2) out.push({ p: encodeStroke(pts), t: "pen", c: "ink" });
    }
  });
  return out;
}

type Pt = [number, number];
const arc = (cx: number, cy: number, rx: number, ry: number, a0: number, a1: number, n = 10): Pt[] =>
  Array.from({ length: n + 1 }, (_, i) => { const a = a0 + (a1 - a0) * (i / n); return [cx + rx * Math.cos(a), cy + ry * Math.sin(a)] as Pt; });

/** Glyph strokes in a 6 x 12 box (y down). */
const GLYPHS: Record<string, Pt[][]> = {
  "#": [[[1.6, 0.5], [0.9, 11]], [[4.4, 0.3], [3.7, 11.2]], [[0, 3.8], [5.8, 3.4]], [[0, 7.6], [5.8, 7.2]]],
  "i": [[[2.6, 4.2], [2.4, 7.6], [2.7, 10.8]], [[2.6, 1.6], [2.7, 1.9]]],
  "d": [arc(2.8, 8.2, 2.3, 2.6, 0, Math.PI * 2, 14), [[5.1, 0.2], [5.0, 6], [5.1, 10.8]]],
  "e": [[[0.6, 8.2], [4.9, 7.8]], arc(2.8, 8.2, 2.3, 2.6, -0.1, -Math.PI * 1.75, 14)],
  "a": [arc(2.7, 8.2, 2.3, 2.6, 0, Math.PI * 2, 14), [[5.0, 5.8], [5.0, 10.8], [5.8, 10.4]]],
  "s": [[[4.8, 6.4], [3.2, 5.6], [1.2, 6.2], [1.0, 7.4], [2.8, 8.3], [4.4, 9.2], [4.2, 10.4], [2.4, 11], [0.6, 10.2]]],
};
