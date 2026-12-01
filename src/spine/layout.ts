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
