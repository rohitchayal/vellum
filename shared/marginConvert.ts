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
export type TextWordBox = { x0: number; y0: number; x1: number; y1: number; cy: number };

export type StrokeKind = "underline" | "circle" | "handwriting";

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

export type PairedMark =
  | { kind: "underline"; group: UnderlineGroup }
  | { kind: "circle"; circle: PageStroke; handwriting: HandwritingCluster[] }
  | { kind: "margin"; cluster: HandwritingCluster };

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
    const verticallyAligned = dyBottom >= -lineHeight * 0.55 && dyBottom <= lineHeight * 0.38;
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

  // Underline: mostly horizontal single sweep directly under a line of real text.
  if (
    box.w >= 24 &&
    box.h <= Math.max(16, box.w * 0.25) &&
    box.w / Math.max(1, box.h) >= 3.0 &&
    startEnd >= box.w * 0.55 &&
    len <= box.w * 1.65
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

/** Convert placed MarginInk notes on one page into classified PageStrokes (word-first when pageWords provided). */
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
      side: sideOf(box),
      strokes: members,
      box,
    });
  }

  return clusters.sort((a, b) => a.box.y0 - b.box.y0);
}

/** Pair circles and side-margin handwriting clusters with underline groups on the same page. */
export function pairPageMarks(strokes: PageStroke[], lineHeight = MARGIN_FONT * 1.6): PairedMark[] {
  const underlines = groupUnderlines(strokes.filter((s) => s.kind === "underline"), lineHeight);
  const circles = strokes.filter((s) => s.kind === "circle");
  const hwClusters = clusterHandwriting(strokes.filter((s) => s.kind === "handwriting"));

  const standaloneCircles: { circle: PageStroke; handwriting: HandwritingCluster[] }[] = [];

  // 1. Pair each circle with an overlapping or nearby underline.
  for (const circle of circles) {
    let best: UnderlineGroup | null = null;
    let bestDist = Infinity;
    for (const u of underlines) {
      const dy = Math.max(0, Math.max(circle.box.y0 - u.box.y1, u.box.y0 - circle.box.y1));
      const dx = Math.max(0, Math.max(circle.box.x0 - u.box.x1, u.box.x0 - circle.box.x1));
      // Overlapping or immediately above/within the underline.
      if (dy <= lineHeight * 1.1 && dx <= 32) {
        const d = dy * 2 + dx;
        if (d < bestDist) { bestDist = d; best = u; }
      }
    }
    if (best) best.circles.push(circle);
    else standaloneCircles.push({ circle, handwriting: [] });
  }

  const standaloneMargin: HandwritingCluster[] = [];

  // 2. Pair a handwriting cluster with an underline/circle ONLY when it sits beside that mark
  // in a side margin on the same line band — never absorb a tall free-writing block below text.
  for (const cluster of hwClusters) {
    const isSideMargin = cluster.side !== "text";
    if (!isSideMargin) {
      standaloneMargin.push(cluster);
      continue;
    }

    let bestU: UnderlineGroup | null = null;
    let bestScore = -Infinity;
    for (const u of underlines) {
      const maxPairedHeight = Math.max(u.box.h + lineHeight * 2.5, lineHeight * 4.5);
      if (cluster.box.h > maxPairedHeight) continue;
      if (cluster.box.y0 > u.box.y1 + lineHeight * 0.8) continue;
      const overlap = Math.min(cluster.box.y1 + 18, u.box.y1 + 18) - Math.max(cluster.box.y0 - 18, u.box.y0 - 18);
      const centerDist = Math.abs(cluster.box.cy - u.box.cy);
      if (overlap > 0 || centerDist <= lineHeight * 1.8) {
        const score = overlap * 2 - centerDist;
        if (score > bestScore) { bestScore = score; bestU = u; }
      }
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

  const out: PairedMark[] = [
    ...underlines.map((group) => ({ kind: "underline" as const, group })),
    ...standaloneCircles.map((sc) => ({ kind: "circle" as const, circle: sc.circle, handwriting: sc.handwriting })),
    ...standaloneMargin.map((cluster) => ({ kind: "margin" as const, cluster })),
  ];
  return out;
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
  if (mark.kind === "circle") {
    const h = mark.handwriting.flatMap((cl) => cl.strokes.map((s) => s.key)).sort().join(",");
    return `c:${mark.circle.key}|h:${h}`;
  }
  return `m:${mark.cluster.strokes.map((s) => s.key).sort().join(",")}`;
}
