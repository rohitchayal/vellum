import { useEffect, useRef, useState } from "react";
import { EMPTY_SPEED, addSample, nextMode, timeLeftLabel, type ReadingMode, type Speed } from "../../shared/readingTime";

/**
 * Kindle-style reading time. A small strip at the very bottom centre of the reader cycles, on tap:
 * hidden, "X min left in chapter", "Y h Z min left in book", hidden. The choice and the learned speed stay on this device.
 * The text sits over the footer's centre and never moves the page.
 */

const MODE_KEY = "vellum:reading-time";
const SPEED_KEY = "vellum:reading-speed";

function readMode(): ReadingMode {
  try { const v = localStorage.getItem(MODE_KEY); return v === "chapter" || v === "book" ? v : "hidden"; } catch { return "hidden"; }
}
function readSpeed(): Speed {
  try { const v = JSON.parse(localStorage.getItem(SPEED_KEY) || "null"); return v && typeof v.wpm === "number" ? { ...EMPTY_SPEED, ...v } : EMPTY_SPEED; } catch { return EMPTY_SPEED; }
}
function save(key: string, value: string) { try { localStorage.setItem(key, value); } catch { /* private mode: keep it for this visit */ } }

export type ReadingPlace = {
  /** Words read so far in the whole book. */
  words: number;
  /** Words left in the book. */
  bookLeft: number;
  /** Words left in the chapter; null when there is no chapter (a PDF without contents). */
  chapterLeft: number | null;
  /** Changes when the reader turns a page or scrolls on (used to learn the speed). */
  tick: number;
};

export function ReadingTime({ place, ready }: { place: ReadingPlace | null; ready: boolean }) {
  const [mode, setMode] = useState<ReadingMode>(readMode);
  const speed = useRef<Speed>(readSpeed());
  const [, bump] = useState(0);
  const last = useRef<{ words: number; at: number; visible: boolean } | null>(null);

  // Learn the speed from reading between page turns: forward moves only, no idle gaps, no fast flips.
  useEffect(() => {
    if (!place || !ready) return;
    const now = performance.now();
    const before = last.current;
    last.current = { words: place.words, at: now, visible: document.visibilityState !== "hidden" };
    if (!before || !before.visible) return;
    const moved = place.words - before.words;
    // A jump (contents, a highlight) is not reading: ignore moves longer than a few pages' worth.
    if (moved <= 0 || moved > 1500) return;
    const next = addSample(speed.current, moved, now - before.at);
    if (next !== speed.current) {
      speed.current = next;
      save(SPEED_KEY, JSON.stringify(next));
      bump((n) => n + 1);
    }
  }, [place?.tick, place?.words, ready]);

  useEffect(() => {
    const hide = () => { if (document.visibilityState === "hidden" && last.current) last.current.visible = false; else if (last.current) { last.current = { ...last.current, at: performance.now(), visible: true }; } };
    document.addEventListener("visibilitychange", hide);
    return () => document.removeEventListener("visibilitychange", hide);
  }, []);

  const hasChapter = Boolean(place && place.chapterLeft !== null);
  const shown: ReadingMode = mode === "chapter" && !hasChapter ? "book" : mode;
  const text = !place || shown === "hidden" ? "" : shown === "chapter" ? timeLeftLabel(place.chapterLeft || 0, speed.current.wpm, "chapter") : timeLeftLabel(place.bookLeft, speed.current.wpm, "book");
  const cycle = () => {
    const next = nextMode(shown, hasChapter);
    setMode(next);
    save(MODE_KEY, next);
  };
  return (
    <button type="button" className={"reading-time" + (text ? " on" : "")} data-testid="reading-time" data-mode={shown} aria-label={text ? text + ". Tap to change" : "Show reading time left"} onClick={cycle}>
      {text ? <span aria-live="polite">{text}</span> : null}
    </button>
  );
}
