import { hashString, rng } from "./layout";

export type Material = "cloth" | "linen" | "leather" | "marble" | "paper";
export type Swatch = { color: string; ink: string; materials: Material[] };

const DARK_INK = "#231a12";
const LIGHT_INK = "#f6efe2";

/** Bold, distinct bookcloth colours, sampled from the approved pile mockup. */
export const SWATCHES: Swatch[] = [
  { color: "#b4262b", ink: LIGHT_INK, materials: ["cloth", "linen", "paper"] }, // pillar-box red
  { color: "#e7ad1c", ink: DARK_INK, materials: ["cloth", "paper"] }, // mustard yellow
  { color: "#1e3263", ink: LIGHT_INK, materials: ["cloth", "linen"] }, // navy
  { color: "#2d5b39", ink: LIGHT_INK, materials: ["cloth", "linen"] }, // forest green
  { color: "#1b1a19", ink: LIGHT_INK, materials: ["leather", "cloth"] }, // black
  { color: "#4a2a64", ink: LIGHT_INK, materials: ["cloth", "paper"] }, // purple
  { color: "#de5a1c", ink: LIGHT_INK, materials: ["paper", "cloth"] }, // orange
  { color: "#b7b3ac", ink: DARK_INK, materials: ["marble"] }, // grey marble
  { color: "#6d3a22", ink: LIGHT_INK, materials: ["leather", "cloth"] }, // tan brown
  { color: "#1f5d47", ink: LIGHT_INK, materials: ["linen", "cloth"] }, // emerald
  { color: "#8f1f2a", ink: LIGHT_INK, materials: ["leather", "cloth"] }, // oxblood
  { color: "#245f6c", ink: LIGHT_INK, materials: ["cloth", "paper"] }, // teal
  { color: "#e6dac0", ink: DARK_INK, materials: ["linen", "paper"] }, // cream
  { color: "#3f6fb0", ink: LIGHT_INK, materials: ["paper", "cloth"] }, // cornflower
];

export type Dress = { color: string; ink: string; material: Material; swatch: number };

/**
 * Pick bold, clearly different colours for every book in one pile.
 * A book keeps the swatch nearest its cover colour when no neighbour already wears it.
 */
export function dressPile(books: { id: string; color: string; coverMime?: string }[], avoid: Set<number> = new Set()): Dress[] {
  const used = new Set<number>();
  const out: Dress[] = [];
  books.forEach((book, index) => {
    const random = rng(hashString(book.id) ^ 0x9e3779b9);
    const score = (i: number) => out.reduce((low, other) => Math.min(low, hueGap(SWATCHES[i].color, other.color) + Math.abs(lum(SWATCHES[i].color) - lum(other.color)) * 160), 999);
    let strict = true;
    const ok = (i: number) => !used.has(i) && score(i) > 52 && (!strict || !avoid.has(i));
    let pick = -1;
    if (book.coverMime) {
      const near = SWATCHES.map((s, i) => [distance(s.color, book.color), i] as const).sort((a, b) => a[0] - b[0])[0];
      if (near && near[0] < 90 && ok(near[1])) pick = near[1];
    }
    if (pick < 0) {
      const start = Math.floor(random() * SWATCHES.length);
      for (let step = 0; step < SWATCHES.length; step++) {
        const i = (start + step * 7) % SWATCHES.length;
        if (ok(i)) { pick = i; break; }
      }
    }
    if (pick < 0) {
      strict = false;
      const start = Math.floor(random() * SWATCHES.length);
      for (let step = 0; step < SWATCHES.length; step++) {
        const i = (start + step * 7) % SWATCHES.length;
        if (ok(i)) { pick = i; break; }
      }
    }
    if (pick < 0) {
      // Nothing is comfortably different: take the unused colour furthest from the rest.
      let best = -1;
      SWATCHES.forEach((_, i) => { if (!used.has(i) && (best < 0 || score(i) > score(best))) best = i; });
      pick = best < 0 ? Math.floor(random() * SWATCHES.length) : best;
    }
    used.add(pick);
    const swatch = SWATCHES[pick];
    const material = swatch.materials[Math.floor(random() * swatch.materials.length)];
    out.push({ color: swatch.color, ink: swatch.ink, material, swatch: pick });
  });
  return out;
}

function rgbOf(hex: string) {
  const v = hex.replace("#", "");
  return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)];
}
function distance(a: string, b: string) {
  const [r1, g1, b1] = rgbOf(a);
  const [r2, g2, b2] = rgbOf(b);
  return Math.hypot(r1 - r2, g1 - g2, b1 - b2);
}
function lum(hex: string) {
  const [r, g, b] = rgbOf(hex);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}
function hue(hex: string) {
  const [r, g, b] = rgbOf(hex).map((n) => n / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (!d) return -1;
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h *= 60;
  return h < 0 ? h + 360 : h;
}
function hueGap(a: string, b: string) {
  const x = hue(a), y = hue(b);
  if (x < 0 || y < 0) return 180;
  const d = Math.abs(x - y);
  return Math.min(d, 360 - d);
}
