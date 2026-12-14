/**
 * Kindle-style reading time: the reader's own speed, learned from real reading between page turns, and the
 * "X min left in chapter / book" wording. Pure, for tests.
 */

export type Speed = {
  /** Smoothed words per minute. */
  wpm: number;
  /** Usable reading samples so far. */
  samples: number;
  /** Words and ms gathered so far (the average is words / minutes). */
  words: number;
  ms: number;
};

export const DEFAULT_WPM = 250;
export const EMPTY_SPEED: Speed = { wpm: DEFAULT_WPM, samples: 0, words: 0, ms: 0 };
/** A page left longer than this is an idle gap, not reading. */
export const IDLE_MS = 3 * 60_000;
/** Faster than this is a flip, not reading. */
export const MIN_MS = 4_000;
export const MAX_SAMPLE_WPM = 800;
export const MIN_SAMPLE_WPM = 60;
/** Before this many samples the estimate leans on the 250 wpm start. */
const WARMUP = 4;

/** The estimate after one page turn that moved `words` words forward in `ms` milliseconds. Unusable samples leave it as it is. */
export function addSample(speed: Speed, words: number, ms: number): Speed {
  if (!(words > 0) || !(ms >= MIN_MS) || ms > IDLE_MS) return speed;
  const rate = words / (ms / 60_000);
  if (rate > MAX_SAMPLE_WPM || rate < MIN_SAMPLE_WPM) return speed;
  const totalWords = speed.words + words;
  const totalMs = speed.ms + ms;
  const samples = speed.samples + 1;
  const measured = totalWords / (totalMs / 60_000);
  // Early on, blend with the starting speed so one odd page does not swing the estimate.
  const wpm = samples < WARMUP ? (DEFAULT_WPM * (WARMUP - samples) + measured * samples) / WARMUP : measured;
  return { wpm: Math.round(Math.min(MAX_SAMPLE_WPM, Math.max(MIN_SAMPLE_WPM, wpm))), samples, words: totalWords, ms: totalMs };
}

/** Minutes to read `words` at `wpm`. */
export function minutesFor(words: number, wpm: number): number {
  return Math.max(0, words) / Math.max(MIN_SAMPLE_WPM, wpm || DEFAULT_WPM);
}

/** "Less than a minute left in chapter", "4 min left in chapter", "2 h 15 min left in book", "1 h left in book". */
export function timeLeftLabel(words: number, wpm: number, where: "chapter" | "book"): string {
  const minutes = minutesFor(words, wpm);
  const tail = " left in " + where;
  if (minutes < 1) return "Less than a minute" + tail;
  const whole = Math.round(minutes);
  if (whole < 60) return whole + " min" + tail;
  const h = Math.floor(whole / 60);
  const m = whole % 60;
  return h + " h" + (m ? " " + m + " min" : "") + tail;
}

/** Words from characters, as the EPUB parser counts them (about 5 characters a word). */
export const wordsOf = (chars: number) => Math.max(0, chars) / 5;

export type ReadingMode = "hidden" | "chapter" | "book";
/** Tap cycle: hidden, chapter, book (skipping chapter when there is none), hidden. */
export function nextMode(mode: ReadingMode, hasChapter: boolean): ReadingMode {
  if (mode === "hidden") return hasChapter ? "chapter" : "book";
  if (mode === "chapter") return "book";
  return "hidden";
}
