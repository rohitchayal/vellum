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

export function chunkPiles<T>(items: T[], size = 6): T[][] {
  const piles: T[][] = [];
  for (let i = 0; i < items.length; i += size) piles.push(items.slice(i, i + size));
  return piles;
}

export type PileGeometry = { pw: number; gap: number; cols: number; phone: boolean };

/** How wide each pile is for the space available. Phones get two piles side by side. */
export function pileGeometry(stageWidth: number, piles: number): PileGeometry {
  const phone = stageWidth < 600;
  // On a phone use as much width as we can while keeping a modest side margin.
  const gap = phone ? 12 : 64;
  const maxPW = phone ? 188 : 400;
  const minPW = phone ? 140 : 280;
  const cols = Math.max(1, Math.min(piles, Math.floor((stageWidth + gap) / (minPW + gap))));
  const pw = Math.max(120, Math.min(maxPW, Math.floor((stageWidth - gap * (cols - 1)) / cols)));
  return { pw, gap, cols, phone };
}

export type BookGeometry = { w: number; h: number; ex: number; ey: number; shift: number; tilt: number; font: number; finish: "foil" | "ink" | "deboss"; deco: number };

/** Size, offset and lean of one book in a casually messy pile. Stable for a book. */
export function bookGeometry(id: string, wordCount: number, index: number, pw: number): BookGeometry {
  const random = rng(hashString(id) ^ Math.imul(index + 1, 2654435761));
  // Lengths vary enough that pile edges look ragged, like the mockup.
  const ex0 = pw * 0.05;
  const w = Math.round((pw - ex0) * (0.82 + random() * 0.17));
  const bulk = Math.min(1, Math.sqrt(Math.max(wordCount, 1)) / 420);
  // Thickness is relative to the book's own length. Measured on the approved
  // mockup: typical spines are about 0.23–0.27 of their length, slimmer
  // paperbacks near 0.19, a few hardcovers up to about 0.32.
  const kind = random();
  let ratio: number;
  if (kind < 0.18) ratio = 0.205 + random() * 0.028; // slim paperback
  else if (kind < 0.78) ratio = 0.255 + random() * 0.038; // typical hardcover
  else ratio = 0.295 + random() * 0.032 + bulk * 0.01; // a few thicker hardcovers
  const h = Math.max(12, Math.round(w * ratio));
  const ex = Math.round(pw * (0.062 + random() * 0.018));
  const ey = Math.round(pw * (0.078 + random() * 0.028)); // steeper view: a real top board, like the mockup
  const maxShift = Math.max(0, (pw - w - ex) / 2 - 2);
  const shift = Math.round((random() - 0.5) * 2 * maxShift);
  let tilt = (random() - 0.5) * 2.2;
  if (random() < 0.16) tilt *= 1.6;
  const font = Math.floor(random() * 6);
  const finishes = ["foil", "ink", "ink", "deboss"] as const;
  const finish = finishes[Math.floor(random() * finishes.length)];
  const roll = random();
  const deco = roll < 0.45 ? 0 : roll < 0.65 ? 1 : roll < 0.8 ? 2 : 3;
  return { w, h, ex, ey, shift, tilt: Math.round(tilt * 100) / 100, font, finish, deco };
}
