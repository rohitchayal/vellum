/**
 * Scratch-to-erase gesture detection for Margin Mode (Apple Notes / GoodNotes style).
 *
 * A newly drawn pen stroke triggers scratch-out ONLY when BOTH:
 *  1. Its geometry is a deliberate back-and-forth scribble along its principal axis:
 *     - >= 3 clear direction reversals (4+ passes), ignoring micro-jitter (< 5u or < 16% of axis span);
 *     - high path-length-to-extent ratio (>= 2.6x its principal extent);
 *     - compact scribble band (does not drift far away perpendicular to the scribble).
 *  2. Its segments actually intersect (within a small touch radius) >= 1 existing ink stroke on the page.
 *
 * Normal cursive words ("minimum", "m", "w", "o") progress monotonically along their principal axis
 * (0-2 reversals) and do not double back across existing strokes, so they never falsely erase.
 */
import { boxOf, type Box } from "../../shared/marginConvert";

export type ExistingStroke = {
  noteId: string;
  strokeIndex: number;
  points: [number, number][];
};

export type ScratchTarget = {
  noteId: string;
  strokeIndex: number;
};

function pathLength(points: [number, number][]): number {
  let len = 0;
  for (let i = 1; i < points.length; i++) {
    len += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  }
  return len;
}

/** Unit vector along the principal axis (2D PCA) so horizontal, vertical and diagonal scribbles all work. */
function principalAxis(points: [number, number][]): [number, number] {
  const n = points.length;
  let mx = 0, my = 0;
  for (const [x, y] of points) { mx += x; my += y; }
  mx /= n;
  my /= n;
  let cxx = 0, cxy = 0, cyy = 0;
  for (const [x, y] of points) {
    const dx = x - mx;
    const dy = y - my;
    cxx += dx * dx;
    cxy += dx * dy;
    cyy += dy * dy;
  }
  // Angle of largest eigenvector of [[cxx, cxy], [cxy, cyy]]
  const angle = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
  return [Math.cos(angle), Math.sin(angle)];
}

/** Whether a stroke's geometry is a rapid back-and-forth scribble (independent of existing ink). */
export function isScratchOutShape(points: [number, number][]): boolean {
  if (points.length < 6) return false;
  const len = pathLength(points);
  if (len < 80) return false;

  const [ax, ay] = principalAxis(points);
  const bx = -ay;
  const by = ax;

  let minU = Infinity, maxU = -Infinity;
  let minV = Infinity, maxV = -Infinity;
  const us: number[] = new Array(points.length);
  for (let i = 0; i < points.length; i++) {
    const [x, y] = points[i];
    const u = x * ax + y * ay;
    const v = x * bx + y * by;
    us[i] = u;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }

  const extentU = maxU - minU;
  const extentV = maxV - minV;
  if (extentU < 20) return false;

  // High path-length-to-extent ratio: scribbling back & forth covers >= 2.6x the span.
  if (len / Math.max(extentU, extentV) < 3.8) return false;

  // Compact scribble band: the stroke stays close to its principal axis.
  if (extentV / Math.max(extentU, 1e-6) > 0.65) return false;

  // Count clear direction reversals along the principal axis, ignoring micro-jitter.
  const minSwing = Math.max(5, extentU * 0.16);
  let dir = 0; // +1 or -1
  let anchor = us[0];
  let reversals = 0;
  const swings: number[] = [];
  let swingStart = us[0];

  for (let i = 1; i < us.length; i++) {
    const u = us[i];
    if (dir === 0) {
      if (u - anchor >= minSwing) { dir = 1; anchor = u; }
      else if (anchor - u >= minSwing) { dir = -1; anchor = u; }
    } else if (dir === 1) {
      if (u > anchor) anchor = u;
      else if (anchor - u >= minSwing) { reversals++; swings.push(Math.abs(anchor - swingStart)); swingStart = anchor; dir = -1; anchor = u; }
    } else {
      if (u < anchor) anchor = u;
      else if (u - anchor >= minSwing) { reversals++; swings.push(Math.abs(anchor - swingStart)); swingStart = anchor; dir = 1; anchor = u; }
    }
  }

  // Deliberate scribble: 5+ reversals, or 4 full-amplitude passes (each swing covers most of the span).
  if (reversals >= 5) return true;
  if (reversals < 4) return false;
  return swings.length >= 4 && swings.every((swing) => swing >= extentU * 0.55);
}

function boxesNear(a: Box, b: Box, pad: number): boolean {
  return a.x0 - pad <= b.x1 && a.x1 + pad >= b.x0 && a.y0 - pad <= b.y1 && a.y1 + pad >= b.y0;
}

function cross(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx;
}

function segmentsIntersect(
  a0: [number, number], a1: [number, number],
  b0: [number, number], b1: [number, number],
): boolean {
  const rX = a1[0] - a0[0], rY = a1[1] - a0[1];
  const sX = b1[0] - b0[0], sY = b1[1] - b0[1];
  const denom = cross(rX, rY, sX, sY);
  const qpx = b0[0] - a0[0], qpy = b0[1] - a0[1];
  if (Math.abs(denom) < 1e-9) return false;
  const t = cross(qpx, qpy, sX, sY) / denom;
  const u = cross(qpx, qpy, rX, rY) / denom;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1;
}

function pointToSegmentDistSq(px: number, py: number, a: [number, number], b: [number, number]): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) return (px - a[0]) ** 2 + (py - a[1]) ** 2;
  const t = Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / lenSq));
  const cx = a[0] + t * dx, cy = a[1] + t * dy;
  return (px - cx) ** 2 + (py - cy) ** 2;
}

function strokesIntersect(a: [number, number][], b: [number, number][], radius: number): boolean {
  const r2 = radius * radius;
  if (a.length === 1 && b.length === 1) {
    return (a[0][0] - b[0][0]) ** 2 + (a[0][1] - b[0][1]) ** 2 <= r2;
  }
  const aSegs = Math.max(1, a.length - 1);
  const bSegs = Math.max(1, b.length - 1);
  for (let i = 0; i < aSegs; i++) {
    const a0 = a[i];
    const a1 = a[Math.min(i + 1, a.length - 1)];
    const ax0 = Math.min(a0[0], a1[0]) - radius, ax1 = Math.max(a0[0], a1[0]) + radius;
    const ay0 = Math.min(a0[1], a1[1]) - radius, ay1 = Math.max(a0[1], a1[1]) + radius;
    for (let j = 0; j < bSegs; j++) {
      const b0 = b[j];
      const b1 = b[Math.min(j + 1, b.length - 1)];
      if (Math.max(b0[0], b1[0]) < ax0 || Math.min(b0[0], b1[0]) > ax1) continue;
      if (Math.max(b0[1], b1[1]) < ay0 || Math.min(b0[1], b1[1]) > ay1) continue;
      if (segmentsIntersect(a0, a1, b0, b1)) return true;
      if (
        pointToSegmentDistSq(a0[0], a0[1], b0, b1) <= r2 ||
        pointToSegmentDistSq(a1[0], a1[1], b0, b1) <= r2 ||
        pointToSegmentDistSq(b0[0], b0[1], a0, a1) <= r2 ||
        pointToSegmentDistSq(b1[0], b1[1], a0, a1) <= r2
      ) {
        return true;
      }
    }
  }
  return false;
}


function intersectionCount(a: [number, number][], b: [number, number][], radius: number): number {
  let count = 0;
  let lastI = -9;
  const aSegs = Math.max(1, a.length - 1);
  const bSegs = Math.max(1, b.length - 1);
  for (let i = 0; i < aSegs; i++) {
    const a0 = a[i];
    const a1 = a[Math.min(i + 1, a.length - 1)];
    let hit = false;
    for (let j = 0; j < bSegs; j++) {
      const b0 = b[j];
      const b1 = b[Math.min(j + 1, b.length - 1)];
      if (segmentsIntersect(a0, a1, b0, b1)) { hit = true; break; }
      const r2 = radius * radius;
      if (
        pointToSegmentDistSq(a0[0], a0[1], b0, b1) <= r2 ||
        pointToSegmentDistSq(a1[0], a1[1], b0, b1) <= r2 ||
        pointToSegmentDistSq(b0[0], b0[1], a0, a1) <= r2 ||
        pointToSegmentDistSq(b1[0], b1[1], a0, a1) <= r2
      ) { hit = true; break; }
    }
    if (hit && i - lastI > 1) {
      count++;
      lastI = i;
    } else if (hit) {
      lastI = i;
    }
  }
  return count;
}

function boxOverlapRatio(target: Box, scribble: Box): number {
  const x0 = Math.max(target.x0, scribble.x0);
  const y0 = Math.max(target.y0, scribble.y0);
  const x1 = Math.min(target.x1, scribble.x1);
  const y1 = Math.min(target.y1, scribble.y1);
  const area = Math.max(0, target.x1 - target.x0) * Math.max(0, target.y1 - target.y0);
  if (area <= 0) return 0;
  return (Math.max(0, x1 - x0) * Math.max(0, y1 - y0)) / area;
}

function realScribbleOverlap(candidate: [number, number][], target: [number, number][], radius: number): boolean {
  if (intersectionCount(candidate, target, radius) >= 2) return true;
  return boxOverlapRatio(boxOf(target), boxOf(candidate)) >= 0.3 && strokesIntersect(candidate, target, radius);
}

/**
 * If `candidate` is a scratch-out scribble over existing strokes, returns all intersected targets.
 * Returns an empty array when `candidate` is normal writing or does not touch any existing stroke.
 */
export function findScratchOutTargets(
  candidate: [number, number][],
  existing: ExistingStroke[],
  hitRadius = 5,
): ScratchTarget[] {
  if (!existing.length || !isScratchOutShape(candidate)) return [];
  const candBox = boxOf(candidate);
  const hits: ScratchTarget[] = [];
  for (const stroke of existing) {
    if (!stroke.points.length) continue;
    const sBox = boxOf(stroke.points);
    if (!boxesNear(candBox, sBox, hitRadius)) continue;
    if (realScribbleOverlap(candidate, stroke.points, hitRadius)) {
      hits.push({ noteId: stroke.noteId, strokeIndex: stroke.strokeIndex });
    }
  }
  return hits;
}

/** Convenience boolean check: is `candidate` a scratch-out gesture over `existing`? */
export function isScratchOutStroke(
  candidate: [number, number][],
  existing: ExistingStroke[],
  hitRadius = 5,
): boolean {
  return findScratchOutTargets(candidate, existing, hitRadius).length > 0;
}
