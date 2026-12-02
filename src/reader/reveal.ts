import { useEffect, useRef, useState } from "react";

/**
 * Word-by-word reveal of a streaming answer. Gemini sends text in uneven chunks
 * (a word, a sentence); this shows the first words at once and then paces the
 * rest a word at a time, catching up faster when a long chunk lands, so the
 * answer reads as written rather than pasted. No delay is added to the first word.
 */
export function useReveal(full: string, streaming: boolean): { shown: string; revealing: boolean } {
  const [count, setCount] = useState(0);
  const target = useRef(full);
  target.current = full;
  const shownRef = useRef(0);
  const frame = useRef(0);
  const last = useRef(0);

  useEffect(() => {
    if (full.length < shownRef.current) {
      shownRef.current = 0;
      setCount(0);
    }
    const reduce = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const tick = (now: number) => {
      frame.current = 0;
      const text = target.current;
      if (shownRef.current >= text.length) return;
      if (reduce) {
        shownRef.current = text.length;
        setCount(text.length);
        return;
      }
      // Words still to show decide the pace: ~28 ms a word, quicker with a backlog.
      const rest = text.slice(shownRef.current);
      const backlog = (rest.match(/\S+/g) || []).length;
      const interval = backlog > 40 ? 8 : backlog > 16 ? 16 : 28;
      if (shownRef.current > 0 && now - last.current < interval) {
        frame.current = requestAnimationFrame(tick);
        return;
      }
      last.current = now;
      const step = backlog > 80 ? 4 : 1;
      let next = shownRef.current;
      for (let i = 0; i < step; i++) {
        const match = /^\s*\S+/.exec(text.slice(next));
        next += match ? match[0].length : text.length - next;
      }
      shownRef.current = Math.min(text.length, next);
      setCount(shownRef.current);
      if (shownRef.current < text.length) frame.current = requestAnimationFrame(tick);
    };
    if (!frame.current && shownRef.current < full.length) frame.current = requestAnimationFrame(tick);
    return () => {
      if (frame.current) cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, [full]);

  const shown = full.slice(0, Math.min(count, full.length));
  return { shown, revealing: streaming || shown.length < full.length };
}
