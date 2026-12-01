import { hashString, rng } from "./layout";

export type Material = "cloth" | "linen" | "leather" | "marble" | "paper";
export type Swatch = { color: string; ink: string; materials: Material[] };

const DARK_INK = "#231a12";
const LIGHT_INK = "#f6efe2";

/** Bold, distinct bookcloth colours, sampled from the approved pile mockup. */
export const SWATCHES: Swatch[] = [
  { color: "#c4292e", ink: LIGHT_INK, materials: ["cloth", "linen", "paper"] }, // pillar-box red
  { color: "#e5a318", ink: DARK_INK, materials: ["cloth", "paper"] }, // mustard yellow
  { color: "#1a365d", ink: LIGHT_INK, materials: ["cloth", "linen"] }, // navy
  { color: "#1e3a5f", ink: LIGHT_INK, materials: ["cloth", "linen"] }, // deep navy (Moby-Dick)
  { color: "#1f5c34", ink: LIGHT_INK, materials: ["cloth", "linen"] }, // forest green
  { color: "#161514", ink: LIGHT_INK, materials: ["leather", "cloth"] }, // black
  { color: "#5a2a6e", ink: LIGHT_INK, materials: ["cloth", "paper"] }, // purple
  { color: "#e05314", ink: LIGHT_INK, materials: ["paper", "cloth"] }, // orange
  { color: "#b4aaa0", ink: DARK_INK, materials: ["marble"] }, // grey marble
  { color: "#7a3e1c", ink: LIGHT_INK, materials: ["leather", "cloth"] }, // tan brown
  { color: "#1a5a40", ink: LIGHT_INK, materials: ["linen", "cloth"] }, // emerald
  { color: "#9a2430", ink: LIGHT_INK, materials: ["leather", "cloth"] }, // oxblood
  { color: "#1e5a72", ink: LIGHT_INK, materials: ["cloth", "paper"] }, // teal
  { color: "#e8d9bc", ink: DARK_INK, materials: ["linen", "paper"] }, // cream
  { color: "#2f5f9a", ink: LIGHT_INK, materials: ["paper", "cloth"] }, // cornflower
];

export type Dress = { color: string; ink: string; material: Material; swatch: number };

/**
 * Pick bold, clearly different colours for every book in one pile.
 * A book keeps the swatch nearest its cover colour when no neighbour already wears it.
 */
/** Canonical colours for the books in the approved pile mockup. */
const MOCKUP_LOOK: Record<string, { color: string; ink: string; material: Material }> = {
  "pride and prejudice": { color: "#c4292e", ink: LIGHT_INK, material: "cloth" },
  "klara and the sun": { color: "#e5a318", ink: DARK_INK, material: "cloth" },
  "sapiens": { color: "#1a365d", ink: LIGHT_INK, material: "cloth" },
  "the overstory": { color: "#1f5c34", ink: LIGHT_INK, material: "linen" },
  "frankenstein": { color: "#161514", ink: LIGHT_INK, material: "cloth" },
  "thinking fast and slow": { color: "#5a2a6e", ink: LIGHT_INK, material: "cloth" },
  "piranesi": { color: "#b4aaa0", ink: DARK_INK, material: "marble" },
  "atomic habits": { color: "#e05314", ink: LIGHT_INK, material: "cloth" },
  "moby dick": { color: "#1e3a5f", ink: LIGHT_INK, material: "cloth" },
  "dune": { color: "#7a3e1c", ink: LIGHT_INK, material: "leather" },
  "norwegian wood": { color: "#1a5a40", ink: LIGHT_INK, material: "linen" },
  "the alchemist": { color: "#9a2430", ink: LIGHT_INK, material: "leather" },
};

function normTitle(title?: string) {
  return (title || "").toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, " ").trim();
}

export type TypeLook = { font: number; finish: "foil" | "ink" | "deboss"; deco: number };

/** Type on the approved mockup: title-case serifs, blackletter for Frankenstein, leaves on The Overstory. */
const MOCKUP_TYPE: Record<string, TypeLook> = {
  "pride and prejudice": { font: 2, finish: "ink", deco: 0 },
  "klara and the sun": { font: 2, finish: "ink", deco: 0 },
  "sapiens": { font: 1, finish: "ink", deco: 0 },
  "the overstory": { font: 2, finish: "foil", deco: 3 },
  "frankenstein": { font: 5, finish: "ink", deco: 0 },
  "thinking fast and slow": { font: 2, finish: "ink", deco: 0 },
  "piranesi": { font: 2, finish: "ink", deco: 0 },
  "atomic habits": { font: 0, finish: "ink", deco: 1 },
  "moby dick": { font: 2, finish: "ink", deco: 0 },
  "dune": { font: 0, finish: "ink", deco: 2 },
  "norwegian wood": { font: 0, finish: "ink", deco: 0 },
  "the alchemist": { font: 1, finish: "ink", deco: 0 },
};

export function knownType(title?: string): TypeLook | null {
  const n = normTitle(title);
  if (!n) return null;
  for (const [key, look] of Object.entries(MOCKUP_TYPE)) {
    if (n === key || n.startsWith(key + " ")) return look;
  }
  return null;
}

export function knownLook(title?: string): { color: string; ink: string; material: Material } | null {
  const n = normTitle(title);
  if (!n) return null;
  for (const [key, look] of Object.entries(MOCKUP_LOOK)) {
    if (n === key || n.startsWith(key + " ")) return look;
  }
  return null;
}


export type PilePose = { len: number; shift: number; tilt: number };

/** Overhangs, lengths and leans sampled from the approved pile mockup. */
const MOCKUP_POSE: Record<string, PilePose> = {
  "pride and prejudice": { len: 0.92, shift: -0.04, tilt: -1.0 },
  "klara and the sun": { len: 0.88, shift: 0.06, tilt: 0.8 },
  "sapiens": { len: 0.93, shift: -0.05, tilt: -0.6 },
  "the overstory": { len: 0.90, shift: 0.04, tilt: 0.5 },
  "frankenstein": { len: 0.94, shift: -0.03, tilt: -0.8 },
  "thinking fast and slow": { len: 0.97, shift: 0.02, tilt: 0.3 },
  "piranesi": { len: 0.74, shift: -0.10, tilt: 3.4 },
  "atomic habits": { len: 0.88, shift: 0.08, tilt: 1.2 },
  "moby dick": { len: 0.91, shift: -0.02, tilt: -0.4 },
  "dune": { len: 0.85, shift: 0.07, tilt: 0.9 },
  "norwegian wood": { len: 0.89, shift: -0.04, tilt: -0.7 },
  "the alchemist": { len: 0.95, shift: 0.03, tilt: 0.2 },
};

export function knownPose(title?: string): PilePose | null {
  const n = normTitle(title);
  if (!n) return null;
  for (const [key, pose] of Object.entries(MOCKUP_POSE)) {
    if (n === key || n.startsWith(key + " ")) return pose;
  }
  return null;
}

export function dressPile(books: { id: string; color: string; title?: string; coverMime?: string }[], avoid: Set<number> = new Set()): Dress[] {
  const used = new Set<number>();
  const out: Dress[] = [];
  books.forEach((book, index) => {
    const random = rng(hashString(book.id) ^ 0x9e3779b9);
    const known = knownLook(book.title);
    if (known) {
      let pick = SWATCHES.findIndex((s) => s.color === known.color);
      if (pick < 0) pick = SWATCHES.findIndex((s) => s.color.toLowerCase() === known.color.toLowerCase());
      if (pick < 0) pick = 0;
      used.add(pick);
      out.push({ color: known.color, ink: known.ink, material: known.material, swatch: pick });
      return;
    }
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
