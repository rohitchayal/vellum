/**
 * Pure Margin Mode ink -> Vault highlight conversion rules.
 *
 * Coordinates are in page-space margin units (u):
 *  - x = 0 is the text column's left edge, x = MARGIN_COLUMN (440) is its right edge;
 *  - x < 0 is the left margin, x > MARGIN_COLUMN is the right margin;
 *  - y increases downward from the top of the page.
 *
 * Follows Vellum's paper-book rules:
 *  - Horizontal strokes under (or through the bottom half of) text lines are underlines.
 *    Adjacent/consecutive lines merge into one continuous passage highlight.
 *  - Closed or nearly-closed loops around a word/short phrase in the text column are circles -> #hashtag.
 *  - Ink in the left/right margins (or non-underline, non-circle writing) is margin handwriting -> highlight comment.
 *  - Circles overlapping/near an underline attach their #hashtag to that highlight's note.
 *  - Margin handwriting vertically aligned with an underline pairs with that highlight as its comment.
 *  - Standalone circles and standalone margin notes still produce clean highlights/notes.
 */
import { decodeStroke, type InkPoint } from "./ink";
import { MARGIN_COLUMN, MARGIN_FONT, type MarginInk, type MarginStroke, type MarginTool } from "./margins";
import { normTag } from "./pagePhotos";

export type Box = { x0: number; y0: number; x1: number; y1: number; w: number; h: number; cx: number; cy: number };

/** Minimal measured word rectangle in page-space margin units. */
export type TextWordBox = { x0: number; y0: number; x1: number; y1: number; cy: number; text?: string };

export type StrokeKind = "underline" | "circle" | "connector" | "handwriting";

export type PageStroke = {
  noteId: string;
  strokeIndex: number;
  /** Stable identifier for this stroke inside its note. */
  key: string;
  tool: MarginTool;
  /** Points in page-space margin units. */
  points: [number, number][];
  /** Original stroke (for rendering handwriting PNGs). */
  raw: MarginStroke;
  box: Box;
  kind: StrokeKind;
  /** An underline over text that crosses the column edge (previously discarded as a connector). */
  crossesMargin?: boolean;
};

export type UnderlineGroup = {
  id: string;
  strokes: PageStroke[];
  /** Individual underline segments sorted top-to-bottom, left-to-right. */
  lines: { x0: number; x1: number; y0: number; y1: number; cy: number }[];
  box: Box;
  circles: PageStroke[];
  handwriting: HandwritingCluster[];
};

export type HandwritingCluster = {
  id: string;
  side: "left" | "right" | "text";
  strokes: PageStroke[];
  box: Box;
};

export type ExistingHighlightAnchor = {
  id: string;
  start: number;
  end: number;
  box: Box;
};

export type PairedMark =
  | { kind: "underline"; group: UnderlineGroup }
  | { kind: "circle"; circle: PageStroke; handwriting: HandwritingCluster[] }
  | { kind: "margin"; cluster: HandwritingCluster }
  | { kind: "existing"; highlightId: string; box: Box; handwriting: HandwritingCluster[] };

export function boxOf(points: [number, number][]): Box {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of points) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  if (!Number.isFinite(x0)) return { x0: 0, y0: 0, x1: 0, y1: 0, w: 0, h: 0, cx: 0, cy: 0 };
  const w = x1 - x0;
  const h = y1 - y0;
  return { x0, y0, x1, y1, w, h, cx: x0 + w / 2, cy: y0 + h / 2 };
}

function mergeBoxes(boxes: Box[]): Box {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const b of boxes) {
    if (b.x0 < x0) x0 = b.x0;
    if (b.y0 < y0) y0 = b.y0;
    if (b.x1 > x1) x1 = b.x1;
    if (b.y1 > y1) y1 = b.y1;
  }
  const w = x1 - x0;
  const h = y1 - y0;
  return { x0, y0, x1, y1, w, h, cx: x0 + w / 2, cy: y0 + h / 2 };
}

function pathLength(points: [number, number][]): number {
  let len = 0;
  for (let i = 1; i < points.length; i++) {
    len += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  }
  return len;
}

function horizontalTravel(points: [number, number][]): number {
  let travel = 0;
  for (let i = 1; i < points.length; i++) travel += Math.abs(points[i][0] - points[i - 1][0]);
  return travel;
}

/** Total signed winding angle (radians) of points around (cx, cy). A full circle is ~2π (6.28). */
function windingAngle(points: [number, number][], cx: number, cy: number): number {
  if (points.length < 4) return 0;
  let total = 0;
  let prev = Math.atan2(points[0][1] - cy, points[0][0] - cx);
  for (let i = 1; i < points.length; i++) {
    const cur = Math.atan2(points[i][1] - cy, points[i][0] - cx);
    let delta = cur - prev;
    if (delta > Math.PI) delta -= 2 * Math.PI;
    else if (delta < -Math.PI) delta += 2 * Math.PI;
    total += delta;
    prev = cur;
  }
  return total;
}

/** Fraction of a horizontal span [x0, x1] that falls inside the text column [0, MARGIN_COLUMN]. */
function insideColumnRatio(box: Box): number {
  if (box.w <= 0.1) return box.cx >= 0 && box.cx <= MARGIN_COLUMN ? 1 : 0;
  const overlap = Math.max(0, Math.min(box.x1, MARGIN_COLUMN) - Math.max(box.x0, 0));
  return overlap / box.w;
}

/** Whether a horizontal stroke actually sits directly under (or through the bottom half of) real words. */
function strokeHasWordsUnder(box: Box, words: TextWordBox[], lineHeight: number): boolean {
  for (const w of words) {
    const dyBottom = box.cy - w.y1;
    // Under the line, through its lower half, or drawn just above it (an overline marks the same line).
    const verticallyAligned = box.cy >= w.y0 - lineHeight * 0.45 && dyBottom <= lineHeight * 0.38;
    const horizontallyOverlaps = w.x1 >= box.x0 - 4 && w.x0 <= box.x1 + 4;
    if (verticallyAligned && horizontallyOverlaps) return true;
  }
  return false;
}

/** Whether a closed loop actually encloses (or substantially overlaps) at least one real word. */
function strokeEnclosesWords(box: Box, words: TextWordBox[]): boolean {
  for (const w of words) {
    const cx = (w.x0 + w.x1) / 2;
    if (cx >= box.x0 - 4 && cx <= box.x1 + 4 && w.cy >= box.y0 - 4 && w.cy <= box.y1 + 4) return true;
    const ox = Math.max(0, Math.min(w.x1, box.x1) - Math.max(w.x0, box.x0));
    const oy = Math.max(0, Math.min(w.y1, box.y1) - Math.max(w.y0, box.y0));
    const ww = Math.max(1, w.x1 - w.x0);
    const wh = Math.max(1, w.y1 - w.y0);
    if (ox / ww >= 0.4 && oy / wh >= 0.4) return true;
  }
  return false;
}

/**
 * Classify a single stroke in page-space margin units.
 *
 * When `pageWords` is supplied (word-first conversion), underlines and circles ONLY exist
 * when the stroke actually sits under or encloses real book text words. Anything in side
 * margins or blank space above/below text is ALWAYS handwriting.
 */
export function classifyStroke(
  points: [number, number][],
  tool: MarginTool = "pen",
  pageWords?: TextWordBox[],
  lineHeight = MARGIN_FONT * 1.6,
): StrokeKind {
  if (points.length < 2) return "handwriting";
  const box = boxOf(points);

  if (pageWords !== undefined) {
    if (!pageWords.length) return "handwriting";
    let textLeft = Infinity, textRight = -Infinity, textTop = Infinity, textBottom = -Infinity;
    for (const w of pageWords) {
      if (w.x0 < textLeft) textLeft = w.x0;
      if (w.x1 > textRight) textRight = w.x1;
      if (w.y0 < textTop) textTop = w.y0;
      if (w.y1 > textBottom) textBottom = w.y1;
    }
    // Outside the real text block (side margins or blank space above/below text) -> ALWAYS handwriting.
    if (
      box.x1 <= textLeft - 4 ||
      box.x0 >= textRight + 4 ||
      box.y0 > textBottom + lineHeight * 0.35 ||
      box.y1 < textTop - lineHeight * 0.45
    ) {
      return "handwriting";
    }
  } else {
    // Legacy pure-geometry fallback when page words are not supplied.
    if (box.x1 <= 12 || box.x0 >= MARGIN_COLUMN - 12 || insideColumnRatio(box) < 0.35) {
      return "handwriting";
    }
  }

  // Highlighter/marker swipe over text -> underline/highlight.
  if (tool === "marker" && box.w >= 14 && box.h <= 42) {
    if (pageWords === undefined || strokeHasWordsUnder(box, pageWords, lineHeight)) return "underline";
    return "handwriting";
  }

  const len = pathLength(points);
  const startEnd = Math.hypot(points[points.length - 1][0] - points[0][0], points[points.length - 1][1] - points[0][1]);

  // Underline: a thin, mostly horizontal stroke directly under (or just above) a line of real text.
  // Judged by overall shape, not by path length: a Pencil underline is often retraced back and forth,
  // and coalesced samples jitter, so its path can be 2-3x its width while it stays a flat horizontal band.
  // Horizontal travel (sum of |dx|) must still cover the width, so a vertical zigzag is not an underline.
  if (
    box.w >= 24 &&
    box.h <= Math.max(12, box.w * 0.16) &&
    box.w / Math.max(1, box.h) >= 3.0 &&
    horizontalTravel(points) >= box.w * 0.8
  ) {
    if (pageWords === undefined || strokeHasWordsUnder(box, pageWords, lineHeight)) return "underline";
    return "handwriting";
  }

  // Circle: closed or nearly-closed loop enclosing a real word or short phrase.
  const diag = Math.hypot(box.w, box.h);
  const perimeter = 2 * (box.w + box.h);
  const wind = Math.abs(windingAngle(points, box.cx, box.cy));
  if (
    box.w >= 14 &&
    box.h >= 10 &&
    box.h <= 68 &&
    box.w <= MARGIN_COLUMN * 0.85 &&
    len >= perimeter * 0.58 &&
    (startEnd <= Math.max(24, diag * 0.48) || wind >= 4.7) &&
    wind >= 3.8
  ) {
    if (pageWords === undefined || strokeEnclosesWords(box, pageWords)) return "circle";
    return "handwriting";
  }

  return "handwriting";
}

/** Cheap check before laying out a chapter to repair saved highlights. */
export function hasUnderlineCrossingColumn(note: MarginInk): boolean {
  return note.strokes.some((stroke) => {
    const points = decodeStroke(stroke.p).map(([x, y]) => [x, y] as [number, number]);
    return isConnectorStroke(points) && classifyStroke(points, stroke.t) === "underline";
  });
}

/** Convert placed MarginInk notes on one page into classified PageStrokes (word-first when pageWords provided). */

function pathLengthOf(points: [number, number][]): number {
  let len = 0;
  for (let i = 1; i < points.length; i++) len += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  return len;
}

function crossesMarginEdge(points: [number, number][]): boolean {
  let left = false, inside = false, right = false;
  for (const [x] of points) {
    if (x < 0) left = true;
    else if (x > MARGIN_COLUMN) right = true;
    else inside = true;
  }
  return (left && inside) || (right && inside);
}

function inMargin(x: number): boolean {
  return x < 0 || x > MARGIN_COLUMN;
}

/** Open stroke that crosses from the text column into a side margin. */
export function isConnectorStroke(points: [number, number][]): boolean {
  if (points.length < 2 || !crossesMarginEdge(points)) return false;
  const box = boxOf(points);
  const len = pathLengthOf(points);
  const startEnd = Math.hypot(points[points.length - 1][0] - points[0][0], points[points.length - 1][1] - points[0][1]);
  if (len < 36 || startEnd < 28) return false;
  if (startEnd < len * 0.45) return false;
  const a = points[0];
  const b = points[points.length - 1];
  if (inMargin(a[0]) === inMargin(b[0])) return false;
  if (box.w < 24) return false;
  return true;
}

/** The portion of a path between the left and right edges of the text column. */
function clipToColumn(points: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i], b = points[i + 1];
    const dx = b[0] - a[0];
    let t0 = 0, t1 = 1;
    if (dx === 0) {
      if (inMargin(a[0])) continue;
    } else {
      const ta = (0 - a[0]) / dx, tb = (MARGIN_COLUMN - a[0]) / dx;
      t0 = Math.max(0, Math.min(ta, tb));
      t1 = Math.min(1, Math.max(ta, tb));
      if (t0 > t1) continue;
    }
    for (const t of [t0, t1]) {
      out.push([Math.max(0, Math.min(MARGIN_COLUMN, a[0] + dx * t)), a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}

type UnderlineLine = { x0: number; x1: number; y0: number; y1: number; cy: number };
type MappableWord = Pick<{ start: number; text: string; x0: number; x1: number; y0: number; y1: number; cy: number }, "start" | "text" | "x0" | "x1" | "y0" | "y1" | "cy">;

/** Previous mapping, kept only to recognize highlights created before word snapping measured actual overlap. */
export function legacyWordsForUnderlineLine<T extends MappableWord>(words: T[], line: UnderlineLine, lineHeight: number): T[] {
  const candidates = words.filter((w) => {
    const dyBottom = line.cy - w.y1;
    return dyBottom >= -lineHeight * 0.65 && dyBottom <= lineHeight * 0.7 &&
      w.x1 >= line.x0 - 4 && w.x0 <= line.x1 + 4;
  });
  if (!candidates.length) return [];
  const bestWord = closestUnderlineWord(candidates, line);
  return candidates
    .filter((w) => Math.abs(w.cy - bestWord.cy) <= lineHeight * 0.45)
    .sort((a, b) => a.start - b.start);
}

function closestUnderlineWord<T extends MappableWord>(candidates: T[], line: UnderlineLine): T {
  let bestWord = candidates[0];
  let bestDist = Infinity;
  for (const w of candidates) {
    // Prefer words sitting right above or slightly overlapping the underline.
    const d = Math.abs(line.cy - (w.y1 + 2));
    if (d < bestDist) { bestDist = d; bestWord = w; }
  }
  return bestWord;
}

/** Find the words underlined by a single horizontal underline line segment. */
export function wordsForUnderlineLine<T extends MappableWord>(words: T[], line: UnderlineLine, lineHeight: number): T[] {
  const overlap = (w: T) => Math.min(w.x1, line.x1) - Math.max(w.x0, line.x0);
  // Use the stroke's full extent, including retraced segments. Nearness alone never selects a word.
  const overlapping = words.filter((w) => overlap(w) > 0);
  // An underline sits directly under a line of text or through its lower half.
  let candidates = overlapping.filter((w) => {
    const dyBottom = line.cy - w.y1;
    return dyBottom >= -lineHeight * 0.65 && dyBottom <= lineHeight * 0.7;
  });
  if (!candidates.length) {
    // A horizontal mark just above a line (an overline) marks the line beneath it.
    candidates = overlapping.filter((w) => line.cy >= w.y0 - lineHeight * 0.45 && line.cy <= w.y0);
  }
  if (!candidates.length) return [];

  const bestWord = closestUnderlineWord(candidates, line);
  const textLine = words
    .filter((w) => Math.abs(w.cy - bestWord.cy) <= lineHeight * 0.45)
    .sort((a, b) => a.start - b.start);
  const hit = textLine.filter((w) => overlap(w) > 0);

  // Ignore only a graze of a neighboring word (less than about half a letter).
  // Otherwise take the whole word, even when the pen stopped or started partway through it.
  const totalWidth = textLine.reduce((sum, w) => sum + Math.max(0, w.x1 - w.x0), 0);
  const totalChars = textLine.reduce((sum, w) => sum + Array.from(w.text).length, 0);
  const character = totalChars ? totalWidth / totalChars : lineHeight * 0.3;
  const selected = hit.filter((w) => {
    const tolerance = Math.min((w.x1 - w.x0) * 0.5, character * 0.5);
    return overlap(w) >= tolerance;
  });
  if (selected.length) return selected;
  // A stroke that only grazes words still marks the one it covers most.
  let best: T | undefined;
  for (const w of hit) if (!best || overlap(w) > overlap(best)) best = w;
  return best ? [best] : [];
}

/**
 * A stroke crossing the column boundary is still an underline when the part inside the column
 * marks words on one line, using the same mapping that later chooses the highlighted words.
 * Arrows travel diagonally between lines, or mostly lie in the margin.
 */
function isUnderlineAcrossEdge(stroke: PageStroke, words: TextWordBox[] | undefined, lineHeight: number): boolean {
  if (stroke.kind !== "underline" || !words?.length) return false;
  const inside = clipToColumn(stroke.points);
  if (inside.length < 2) return false;
  const b = boxOf(inside);
  if (b.w < 24) return false;
  const marginLength = stroke.box.w - b.w;
  // A mostly marginal stroke pointing at a word remains a connector.
  if (b.w < marginLength && b.w < 120) return false;

  const measured = words.map((w) => ({ ...w, start: 0, text: w.text ?? "" }));
  if (measured.every((w) => !w.text)) {
    for (const w of measured) w.text = "?".repeat(Math.max(1, Math.round((w.x1 - w.x0) / (lineHeight * 0.3))));
  }
  const hit = wordsForUnderlineLine(measured, b, lineHeight);
  if (!hit.length) return false;
  const low = Math.min(...hit.map((w) => w.y0)) - lineHeight * 0.5;
  const high = Math.max(...hit.map((w) => w.y1)) + lineHeight * 0.85;
  const step = Math.max(1, Math.floor(inside.length / 40));
  const samples = inside.filter((_, i) => i % step === 0);
  samples.push(inside[inside.length - 1]);
  if (samples.filter((p) => p[1] >= low && p[1] <= high).length < samples.length * 0.9) return false;
  const covered = hit.reduce((sum, w) => sum + Math.max(0, Math.min(w.x1, b.x1) - Math.max(w.x0, b.x0)), 0);
  return covered >= Math.min(18, b.w * 0.5);
}

function markConnectors(strokes: PageStroke[], pageWords?: TextWordBox[], lineHeight = MARGIN_FONT * 1.6): void {
  for (const stroke of strokes) {
    if ((stroke.kind === "handwriting" || stroke.kind === "underline") && isConnectorStroke(stroke.points)) {
      if (isUnderlineAcrossEdge(stroke, pageWords, lineHeight)) stroke.crossesMargin = true;
      else stroke.kind = "connector";
    }
  }
  const connectors = strokes.filter((s) => s.kind === "connector");
  for (const stroke of strokes) {
    if (stroke.kind !== "handwriting") continue;
    const len = pathLengthOf(stroke.points);
    const span = Math.hypot(stroke.points[stroke.points.length - 1][0] - stroke.points[0][0], stroke.points[stroke.points.length - 1][1] - stroke.points[0][1]);
    // Arrowhead ticks are short and nearly straight. Cursive letters zig-zag, so they stay handwriting.
    if (len > 42 || span < len * 0.72 || stroke.box.w > 36 || stroke.box.h > 36) continue;
    for (const connector of connectors) {
      const tips = [connector.points[0], connector.points[connector.points.length - 1]];
      const near = tips.some(([x, y]) => Math.hypot(stroke.box.cx - x, stroke.box.cy - y) <= 28);
      if (near) {
        stroke.kind = "connector";
        break;
      }
    }
  }
}

export function extractPageStrokes(
  placed: { note: MarginInk; originYUnits: number }[],
  pageWords?: TextWordBox[],
  lineHeight = MARGIN_FONT * 1.6,
): PageStroke[] {
  const out: PageStroke[] = [];
  for (const { note, originYUnits } of placed) {
    if (note.deleted || !note.strokes.length) continue;
    note.strokes.forEach((raw, strokeIndex) => {
      const decoded: InkPoint[] = decodeStroke(raw.p);
      if (decoded.length < 2) return;
      const points: [number, number][] = decoded.map(([x, y]) => [x, y + originYUnits]);
      const box = boxOf(points);
      const kind = classifyStroke(points, raw.t, pageWords, lineHeight);
      out.push({
        noteId: note.id,
        strokeIndex,
        key: `${note.id}:${strokeIndex}`,
        tool: raw.t,
        points,
        raw,
        box,
        kind,
      });
    });
  }
  markConnectors(out, pageWords, lineHeight);
  return out;
}

/**
 * Merge adjacent / multi-line underline strokes into continuous passage underline groups.
 * Two underlines merge if they are on the same line (small horizontal gap) or on consecutive lines
 * (vertical step within ~1.65x lineHeight).
 */
export function groupUnderlines(underlines: PageStroke[], lineHeight = MARGIN_FONT * 1.6): UnderlineGroup[] {
  if (!underlines.length) return [];
  const sorted = [...underlines].sort((a, b) => (Math.abs(a.box.cy - b.box.cy) <= lineHeight * 0.5 ? a.box.x0 - b.box.x0 : a.box.cy - b.box.cy));
  const groups: PageStroke[][] = [];

  for (const stroke of sorted) {
    let target: PageStroke[] | null = null;
    for (let i = groups.length - 1; i >= 0; i--) {
      const g = groups[i];
      const last = g[g.length - 1];
      const dy = stroke.box.cy - last.box.cy;
      const sameLine = Math.abs(dy) <= lineHeight * 0.55;
      if (sameLine) {
        // Same line: allow small gap or overlap.
        const gap = Math.max(stroke.box.x0 - last.box.x1, last.box.x0 - stroke.box.x1);
        if (gap <= 48) { target = g; break; }
      } else if (dy > 0 && dy <= lineHeight * 1.65) {
        // Consecutive line of the same passage.
        target = g;
        break;
      }
    }
    if (target) target.push(stroke);
    else groups.push([stroke]);
  }

  return groups.map((strokes) => {
    const sortedLines = [...strokes]
      .sort((a, b) => (Math.abs(a.box.cy - b.box.cy) <= lineHeight * 0.5 ? a.box.x0 - b.box.x0 : a.box.cy - b.box.cy))
      .map((s) => ({ x0: s.box.x0, x1: s.box.x1, y0: s.box.y0, y1: s.box.y1, cy: s.box.cy }));
    return {
      id: strokes.map((s) => s.key).sort().join("|"),
      strokes,
      lines: sortedLines,
      box: mergeBoxes(strokes.map((s) => s.box)),
      circles: [],
      handwriting: [],
    };
  });
}

function sideOf(box: Box): "left" | "right" | "text" {
  if (box.cx < 12) return "left";
  if (box.cx > MARGIN_COLUMN - 12) return "right";
  return "text";
}

/**
 * Side of a handwriting cluster. A margin note often starts inside the text column (written in the gap
 * between two lines) and continues into the margin; its merged box centre can land in the text column.
 * If a meaningful part of the cluster's ink is in a side margin, it is a margin note.
 */
function clusterSide(strokes: PageStroke[], box: Box): "left" | "right" | "text" {
  const base = sideOf(box);
  if (base !== "text") return base;
  let right = 0, left = 0;
  for (const s of strokes) {
    if (s.box.cx > MARGIN_COLUMN - 12) right++;
    else if (s.box.cx < 12) left++;
  }
  if (right && right >= left) return "right";
  if (left) return "left";
  return "text";
}

/** Cluster nearby handwriting strokes into one handwritten note (preserving multi-line free-writing across margins). */
export function clusterHandwriting(strokes: PageStroke[], maxDx = 38, maxDy = 34): HandwritingCluster[] {
  if (!strokes.length) return [];
  const visited = new Uint8Array(strokes.length);
  const clusters: HandwritingCluster[] = [];

  const near = (a: Box, b: Box) => {
    const dx = Math.max(0, Math.max(a.x0 - b.x1, b.x0 - a.x1));
    const dy = Math.max(0, Math.max(a.y0 - b.y1, b.y0 - a.y1));
    return dx <= maxDx && dy <= maxDy;
  };

  for (let i = 0; i < strokes.length; i++) {
    if (visited[i]) continue;
    visited[i] = 1;
    const queue = [i];
    const members: PageStroke[] = [];
    while (queue.length) {
      const idx = queue.pop()!;
      members.push(strokes[idx]);
      for (let j = 0; j < strokes.length; j++) {
        if (visited[j]) continue;
        if (near(strokes[idx].box, strokes[j].box)) {
          visited[j] = 1;
          queue.push(j);
        }
      }
    }
    const box = mergeBoxes(members.map((s) => s.box));
    clusters.push({
      id: members.map((s) => s.key).sort().join("|"),
      side: clusterSide(members, box),
      strokes: members,
      box,
    });
  }

  return clusters.sort((a, b) => a.box.y0 - b.box.y0);
}

/**
 * Distance from a margin note's first line to a passage, or null when the note does not sit beside it.
 * The note's top may be up to ~1.2 lines above the passage top (written level with or slightly above it)
 * and may start anywhere down to the passage bottom plus a small gap.
 */
function startDistance(note: Box, passage: Box, lineHeight: number): number | null {
  const top = note.y0;
  // The note must reach the passage vertically (a tall note may start well above the line it comments on).
  if (note.y1 < passage.y0 - lineHeight * 0.8) return null;
  if (top > passage.y1 + lineHeight * 0.9) return null;
  // Distance from the note's top to the passage's vertical span (0 when the top is inside it).
  const d = top < passage.y0 ? passage.y0 - top : top > passage.y1 ? top - passage.y1 : 0;
  return d;
}

function boxesShareLines(a: Box, b: Box, lineHeight: number): boolean {
  const overlap = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  return overlap >= -lineHeight * 0.3;
}

/** Pair circles and side-margin handwriting clusters with underline groups on the same page. */
export function pairPageMarks(strokes: PageStroke[], lineHeight = MARGIN_FONT * 1.6, existing: ExistingHighlightAnchor[] = []): PairedMark[] {
  const underlines = groupUnderlines(strokes.filter((s) => s.kind === "underline"), lineHeight);
  const circles = strokes.filter((s) => s.kind === "circle");
  const connectors = strokes.filter((s) => s.kind === "connector");
  const hwClusters = clusterHandwriting(strokes.filter((s) => s.kind === "handwriting"));

  const standaloneCircles: { circle: PageStroke; handwriting: HandwritingCluster[] }[] = [];
  const existingMarks = existing.map((item) => ({ highlightId: item.id, box: item.box, handwriting: [] as HandwritingCluster[] }));

  for (const circle of circles) {
    let best: UnderlineGroup | null = null;
    let bestDist = Infinity;
    for (const u of underlines) {
      const dy = Math.max(0, Math.max(circle.box.y0 - u.box.y1, u.box.y0 - circle.box.y1));
      const dx = Math.max(0, Math.max(circle.box.x0 - u.box.x1, u.box.x0 - circle.box.x1));
      if (dy <= lineHeight * 1.1 && dx <= 32) {
        const d = dy * 2 + dx;
        if (d < bestDist) { bestDist = d; best = u; }
      }
    }
    if (best) best.circles.push(circle);
    else standaloneCircles.push({ circle, handwriting: [] });
  }

  const linked = new Set<string>();
  const attach = (cluster: HandwritingCluster, target: { handwriting: HandwritingCluster[] }) => {
    if (linked.has(cluster.id)) return;
    target.handwriting.push(cluster);
    linked.add(cluster.id);
  };

  // An underline that continues well into the margin also links the handwriting it reaches.
  for (const group of underlines) {
    for (const underline of group.strokes) {
      if (!underline.crossesMargin) continue;
      const a = underline.points[0], b = underline.points[underline.points.length - 1];
      const marginEnd = inMargin(a[0]) ? a : b;
      const depth = marginEnd[0] < 0 ? -marginEnd[0] : marginEnd[0] - MARGIN_COLUMN;
      if (depth < 20) continue;
      let best: HandwritingCluster | null = null;
      let bestDist = Infinity;
      for (const candidate of hwClusters) {
        if (linked.has(candidate.id)) continue;
        const dx = Math.max(0, candidate.box.x0 - marginEnd[0], marginEnd[0] - candidate.box.x1);
        const dy = Math.max(0, candidate.box.y0 - marginEnd[1], marginEnd[1] - candidate.box.y1);
        const d = Math.hypot(dx, dy);
        if (d < bestDist) { bestDist = d; best = candidate; }
      }
      if (best && bestDist <= 28) attach(best, group);
    }
  }

  for (const connector of connectors) {
    const a = connector.points[0];
    const b = connector.points[connector.points.length - 1];
    const textEnd = inMargin(a[0]) ? b : a;
    const marginEnd = inMargin(a[0]) ? a : b;
    let cluster: HandwritingCluster | null = null;
    let clusterDist = Infinity;
    for (const candidate of hwClusters) {
      if (linked.has(candidate.id)) continue;
      const d = Math.hypot(candidate.box.cx - marginEnd[0], candidate.box.cy - marginEnd[1]);
      const nearBox = Math.hypot(
        Math.max(0, Math.max(candidate.box.x0 - marginEnd[0], marginEnd[0] - candidate.box.x1)),
        Math.max(0, Math.max(candidate.box.y0 - marginEnd[1], marginEnd[1] - candidate.box.y1)),
      );
      const dist = Math.min(d, nearBox);
      if (dist < clusterDist) { clusterDist = dist; cluster = candidate; }
    }
    if (!cluster || clusterDist > 90) continue;

    type Target = { handwriting: HandwritingCluster[]; box: Box };
    let best: Target | null = null;
    let bestDist = Infinity;
    const consider = (target: Target) => {
      const dx = Math.max(0, Math.max(target.box.x0 - textEnd[0], textEnd[0] - target.box.x1));
      const dy = Math.max(0, Math.max(target.box.y0 - textEnd[1], textEnd[1] - target.box.y1));
      const dist = Math.hypot(dx, dy);
      if (dist < bestDist) { bestDist = dist; best = target; }
    };
    for (const u of underlines) consider(u);
    for (const c of standaloneCircles) consider({ handwriting: c.handwriting, box: c.circle.box });
    for (const e of existingMarks) consider(e);
    if (best && bestDist <= 80) attach(cluster, best);
  }

  const standaloneMargin: HandwritingCluster[] = [];
  for (const cluster of hwClusters) {
    if (linked.has(cluster.id)) continue;
    if (cluster.side === "text") {
      standaloneMargin.push(cluster);
      continue;
    }
    // A margin note is written beside the passage it comments on, starting level with it and often
    // running down the margin past the next paragraph. Score by where the note STARTS (its top line),
    // not by its centre or total overlap, so a long note is not pulled onto the paragraph below.
    let bestU: UnderlineGroup | null = null;
    let bestScore = Infinity;
    for (const u of underlines) {
      const d = startDistance(cluster.box, u.box, lineHeight);
      if (d !== null && d < bestScore) { bestScore = d; bestU = u; }
    }
    let bestE: { highlightId: string; box: Box; handwriting: HandwritingCluster[] } | null = null;
    let bestEScore = Infinity;
    for (const e of existingMarks) {
      const d = startDistance(cluster.box, e.box, lineHeight);
      if (d !== null && d < bestEScore) { bestEScore = d; bestE = e; }
    }
    // An underline drawn over an existing highlight is that same passage: prefer the existing highlight
    // when both describe the same lines, so the comment lands on the highlight the reader already has.
    if (bestE && bestU && boxesShareLines(bestE.box, bestU.box, lineHeight)) {
      bestE.handwriting.push(cluster);
      continue;
    }
    if (bestE && (!bestU || bestEScore <= bestScore + lineHeight * 0.5)) {
      bestE.handwriting.push(cluster);
      continue;
    }
    if (bestU) {
      bestU.handwriting.push(cluster);
      continue;
    }
    let bestC: { circle: PageStroke; handwriting: HandwritingCluster[] } | null = null;
    let bestCDist = Infinity;
    for (const sc of standaloneCircles) {
      if (cluster.box.h > lineHeight * 3.5) continue;
      const d = Math.abs(cluster.box.cy - sc.circle.box.cy);
      if (d <= lineHeight * 1.6 && d < bestCDist) { bestCDist = d; bestC = sc; }
    }
    if (bestC) bestC.handwriting.push(cluster);
    else standaloneMargin.push(cluster);
  }

  return [
    ...underlines.map((group) => ({ kind: "underline" as const, group })),
    ...standaloneCircles.map((sc) => ({ kind: "circle" as const, circle: sc.circle, handwriting: sc.handwriting })),
    ...existingMarks.filter((e) => e.handwriting.length).map((e) => ({ kind: "existing" as const, highlightId: e.highlightId, box: e.box, handwriting: e.handwriting })),
    ...standaloneMargin.map((cluster) => ({ kind: "margin" as const, cluster })),
  ];
}

/** Deterministic, URL/sync-safe ID for a highlight created from margin ink. */
export function marginHighlightId(bookId: string, spineIndex: number, start: number, end: number): string {
  // FNV-1a 64-bit-ish (two 32-bit hashes) so it stays short and fits ID_NAME (/^[A-Za-z0-9._:-]{1,128}$/).
  const input = `${bookId}:${spineIndex}:${start}:${end}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b);
  }
  const hex = ((h1 >>> 0).toString(36) + (h2 >>> 0).toString(36)).slice(0, 16);
  return `mhl-${bookId.slice(0, 20)}-${spineIndex}-${hex}`.replace(/[^A-Za-z0-9._:-]/g, "");
}

/** Normalize circled words into deduplicated #hashtags. */
export function hashtagsFromWords(words: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of words) {
    const tag = normTag(raw);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(`#${tag}`);
  }
  return out;
}

/**
 * Compose a Vault highlight note from an optional existing note, optional transcribed comment,
 * and optional circled #hashtags. Tags are plain #hashtags in text (no pills/chips), never duplicated.
 */
export function composeMarginNote(parts: { existing?: string; comment?: string; tags?: string[] }): string | undefined {
  const base = (parts.existing || "").trim();
  const comment = (parts.comment || "").trim();
  const tags = hashtagsFromWords(parts.tags || []);

  let text = base;
  if (comment && !text.toLowerCase().includes(comment.toLowerCase())) {
    text = text ? `${text}\n${comment}` : comment;
  }

  const missingTags = tags.filter((tag) => !new RegExp(`(^|\\s)${tag.replace(/[.*+?^$()|[\]\\]/g, "\\$&")}(?=\\s|$|[.,!?;:])`, "i").test(text));
  if (missingTags.length) {
    const tagLine = missingTags.join(" ");
    text = text ? `${text} ${tagLine}` : tagLine;
  }
  return text.trim() || undefined;
}

/** Signature of a paired mark's strokes so re-running conversion skips unchanged marks (100% idempotent). */
export function markSignature(mark: PairedMark): string {
  if (mark.kind === "underline") {
    const u = mark.group.strokes.map((s) => s.key).sort().join(",");
    const c = mark.group.circles.map((s) => s.key).sort().join(",");
    const h = mark.group.handwriting.flatMap((cl) => cl.strokes.map((s) => s.key)).sort().join(",");
    return `u:${u}|c:${c}|h:${h}`;
  }
  if (mark.kind === "existing") {
    const h = mark.handwriting.flatMap((cl) => cl.strokes.map((s) => s.key)).sort().join(",");
    return `e:${mark.highlightId}|h:${h}`;
  }
  if (mark.kind === "circle") {
    const h = mark.handwriting.flatMap((cl) => cl.strokes.map((s) => s.key)).sort().join(",");
    return `c:${mark.circle.key}|h:${h}`;
  }
  return `m:${mark.cluster.strokes.map((s) => s.key).sort().join(",")}`;
}
