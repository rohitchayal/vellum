export function hashString(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function rng(seed: number): () => number {
  let state = seed || 1;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type Finish = "ink" | "deboss" | "foil";
export type Placement = { tilt: number; shift: number; thick: number; width: number; finish: Finish };

const FINISHES: Finish[] = ["ink", "deboss", "foil"];

export function placement(id: string, wordCount: number, index: number): Placement {
  const random = rng(hashString(id) ^ index);
  const tilt = (random() - 0.5) * 8.4;
  const shift = (random() - 0.5) * 28;
  const width = 94 + random() * 6;
  const bulk = Math.min(32, Math.sqrt(Math.max(wordCount, 1)) / 24);
  const thick = Math.round(38 + bulk + random() * 30);
  const finish = FINISHES[Math.floor(random() * FINISHES.length)];
  return { tilt: Math.round(tilt * 10) / 10, shift: Math.round(shift), thick, width: Math.round(width), finish };
}

export function chunkPiles<T>(items: T[], size = 6): T[][] {
  const piles: T[][] = [];
  for (let i = 0; i < items.length; i += size) piles.push(items.slice(i, i + size));
  return piles;
}

export type PileGeometry = { pw: number; gap: number; cols: number; phone: boolean };

/** How wide each pile is for the space available. Phones get two piles side by side. */
export function pileGeometry(stageWidth: number, piles: number): PileGeometry {
  const phone = stageWidth < 600;
  const gap = phone ? 8 : 72;
  const maxPW = phone ? 210 : 380;
  const minPW = phone ? 150 : 280;
  const cols = Math.max(1, Math.min(piles, Math.floor((stageWidth + gap) / (minPW + gap))));
  const pw = Math.max(120, Math.min(maxPW, Math.floor((stageWidth - gap * (cols - 1)) / cols)));
  return { pw, gap, cols, phone };
}

export type BookGeometry = { w: number; h: number; ex: number; ey: number; shift: number; tilt: number; font: number; finish: "foil" | "ink" | "deboss"; deco: number };

/** Size, offset and lean of one book in a casually messy pile. Stable for a book. */
export function bookGeometry(id: string, wordCount: number, index: number, pw: number): BookGeometry {
  const random = rng(hashString(id) ^ Math.imul(index + 1, 2654435761));
  const ex0 = pw * 0.07;
  const w = Math.round((pw - ex0) * (0.82 + random() * 0.18));
  const bulk = Math.min(1, Math.sqrt(Math.max(wordCount, 1)) / 420);
  const h = Math.round(pw * (0.19 + random() * 0.06 + bulk * 0.04));
  const room = pw - ex0 - w;
  const shift = Math.round(ex0 / 2 + (random() - 0.5) * Math.min(room + pw * 0.05, pw * 0.13));
  let tilt = (random() - 0.5) * 2.4;
  if (random() < 0.18) tilt *= 1.7;
  const ex = Math.round(pw * (0.062 + random() * 0.02));
  const ey = Math.round(pw * (0.04 + random() * 0.01));
  const font = Math.floor(random() * 6);
  const finishes = ["foil", "ink", "ink", "deboss"] as const;
  const finish = finishes[Math.floor(random() * finishes.length)];
  const roll = random();
  const deco = roll < 0.45 ? 0 : roll < 0.65 ? 1 : roll < 0.8 ? 2 : 3;
  return { w, h, ex, ey, shift, tilt: Math.round(tilt * 100) / 100, font, finish, deco };
}
