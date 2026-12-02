/**
 * Handwritten notes as compact vectors. A stroke is a list of points (x, y in CSS px
 * relative to the note's box, pressure 0..1). Encoded as zigzag delta varints in a
 * base64url alphabet: about 5–7 characters per point, so a written word is ~1–2 KB.
 */

export type InkPoint = [x: number, y: number, pressure: number];
export type Ink = {
  /** Box the strokes were drawn in, CSS px. */
  w: number;
  h: number;
  /** Encoded strokes. */
  strokes: string[];
  /** Recognised text (OCR), searchable; `edited` once the reader corrects it. */
  text?: string;
  edited?: boolean;
  /** Written on a phone's writing card rather than beside the passage: shown as a small mark, not in place. */
  pad?: boolean;
  createdAt: number;
  updatedAt?: number;
};

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const VALUE = new Map([...ALPHABET].map((char, index) => [char, index]));
/** Coordinates are kept at half-pixel precision; pressure in 16 steps. */
const SCALE = 2;
const PRESSURE_STEPS = 15;

function putVarint(out: string[], value: number) {
  let zig = value < 0 ? -value * 2 - 1 : value * 2;
  do {
    let chunk = zig & 31;
    zig = Math.floor(zig / 32);
    if (zig > 0) chunk |= 32;
    out.push(ALPHABET[chunk]);
  } while (zig > 0);
}

export function encodeStroke(points: InkPoint[]): string {
  const out: string[] = [];
  let px = 0;
  let py = 0;
  let pp = 0;
  for (const [x, y, p] of points) {
    const qx = Math.round(x * SCALE);
    const qy = Math.round(y * SCALE);
    const qp = Math.round(Math.min(1, Math.max(0, p)) * PRESSURE_STEPS);
    putVarint(out, qx - px);
    putVarint(out, qy - py);
    putVarint(out, qp - pp);
    px = qx;
    py = qy;
    pp = qp;
  }
  return out.join("");
}

export function decodeStroke(encoded: string): InkPoint[] {
  const values: number[] = [];
  let zig = 0;
  let shift = 1;
  for (const char of encoded) {
    const chunk = VALUE.get(char);
    if (chunk === undefined) continue;
    zig += (chunk & 31) * shift;
    if (chunk & 32) {
      shift *= 32;
      continue;
    }
    values.push(zig % 2 ? -(zig + 1) / 2 : zig / 2);
    zig = 0;
    shift = 1;
  }
  const points: InkPoint[] = [];
  let x = 0;
  let y = 0;
  let p = 0;
  for (let i = 0; i + 2 < values.length; i += 3) {
    x += values[i];
    y += values[i + 1];
    p += values[i + 2];
    points.push([x / SCALE, y / SCALE, p / PRESSURE_STEPS]);
  }
  return points;
}

/** Drop points closer than `min` px to the previous one (pen hardware reports ~240 Hz). */
export function simplify(points: InkPoint[], min = 1.2): InkPoint[] {
  const out: InkPoint[] = [];
  for (const point of points) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(point[0] - last[0], point[1] - last[1]) >= min) out.push(point);
  }
  const end = points[points.length - 1];
  if (end && out[out.length - 1] !== end) out.push(end);
  return out;
}

/** A smooth SVG path through the points (quadratic curves through midpoints). */
export function strokePath(points: InkPoint[], scale = 1): string {
  if (!points.length) return "";
  const f = (value: number) => Math.round(value * scale * 10) / 10;
  if (points.length === 1) {
    const [x, y] = points[0];
    return `M${f(x)} ${f(y)}l0.1 0`;
  }
  let d = `M${f(points[0][0])} ${f(points[0][1])}`;
  for (let i = 1; i < points.length - 1; i++) {
    const [x, y] = points[i];
    const [nx, ny] = points[i + 1];
    d += `Q${f(x)} ${f(y)} ${f((x + nx) / 2)} ${f((y + ny) / 2)}`;
  }
  const last = points[points.length - 1];
  return `${d}L${f(last[0])} ${f(last[1])}`;
}

/** Stroke width from the stroke's mean pressure (mouse/finger report 0.5). */
export function strokeWidth(points: InkPoint[], base = 2.2): number {
  if (!points.length) return base;
  const mean = points.reduce((sum, point) => sum + point[2], 0) / points.length;
  return Math.round((base * (0.55 + mean * 0.9)) * 10) / 10;
}

/** Bounding box of all strokes, for cropping before OCR and for thumbnails. */
export function inkBounds(ink: Pick<Ink, "strokes">): { x: number; y: number; w: number; h: number } | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const stroke of ink.strokes) {
    for (const [x, y] of decodeStroke(stroke)) {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  if (!Number.isFinite(minX)) return null;
  return { x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) };
}
