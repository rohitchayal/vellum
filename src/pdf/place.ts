/** Pure helpers for the PDF reader (tested without a browser). */

/** Where in a page the reader is, kept in the locator's charOffset as 0–10000 (PDF pages have no chapters). */
export const FRACTION_SCALE = 10000;

/** Progress through the whole PDF: reaching the last page counts as finished. */
export function pdfProgress(page: number, fraction: number, pages: number): number {
  if (pages <= 1) return Math.min(1, Math.max(0, fraction));
  return Math.min(1, Math.max(0, (page + fraction) / (pages - 1)));
}

export type Rect = { left: number; top: number; width: number; height: number };

/** Join the per-span boxes of one line into one bar, so a kept passage reads as one stroke per line. */
export function mergeRects(rects: Rect[]): Rect[] {
  const sorted = [...rects].sort((a, b) => a.top - b.top || a.left - b.left);
  const out: Rect[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last) {
      const lastBottom = last.top + last.height;
      const lastRight = last.left + last.width;
      const overlap = Math.min(lastBottom, r.top + r.height) - Math.max(last.top, r.top);
      if (overlap > Math.min(last.height, r.height) * 0.5 && r.left <= lastRight + Math.max(6, r.height * 0.6)) {
        const left = Math.min(last.left, r.left);
        const top = Math.min(last.top, r.top);
        const right = Math.max(lastRight, r.left + r.width);
        const bottom = Math.max(lastBottom, r.top + r.height);
        out[out.length - 1] = { left, top, width: right - left, height: bottom - top };
        continue;
      }
    }
    out.push({ left: r.left, top: r.top, width: r.width, height: r.height });
  }
  return out;
}
