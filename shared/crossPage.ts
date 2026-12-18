/**
 * Cross-page selection: which way a selection being extended wants the page to turn.
 * Pure geometry, so it is unit-tested without a browser.
 */
export const EDGE_HOLD_MS = 450;
const SIDE = 28;
const CORNER_X = 64;
const CORNER_Y = 96;

export type Box = { left: number; right: number; top: number; bottom: number };

/** A pointer near the right edge (or the bottom-right corner) asks for the next page; near the left edge (or top-left) the previous. */
export function pointerEdge(x: number, y: number, width: number, height: number): -1 | 0 | 1 {
  if (x >= width - SIDE || (x >= width - CORNER_X && y >= height - CORNER_Y)) return 1;
  if (x <= SIDE || (x <= CORNER_X && y <= CORNER_Y)) return -1;
  return 0;
}

/**
 * Where the moving end (focus) of the selection sits against the visible page.
 * Coordinates are the iframe viewport (visible page: 0..width). Past the right boundary (WebKit may extend the
 * range into the next column) or on the right edge of the last lines: next page.
 */
export function focusEdge(focus: Box | null, pageLeft: number, pageRight: number, pageTop: number, pageBottom: number): -1 | 0 | 1 {
  if (!focus) return 0;
  const mid = (focus.left + focus.right) / 2;
  if (focus.left >= pageRight - 1 || mid > pageRight) return 1;
  if (focus.right <= pageLeft + 1 || mid < pageLeft) return -1;
  if (focus.right >= pageRight - SIDE && focus.bottom >= pageBottom - CORNER_Y) return 1;
  if (focus.left <= pageLeft + SIDE + 8 && focus.top <= pageTop + CORNER_Y) return -1;
  return 0;
}

/** The page (0-based) that holds an x position in the scrolled flow, for a selection that ran into the next column. */
export function pageForX(x: number, scrollLeft: number, step: number, viewWidth: number): number {
  const current = Math.round(scrollLeft / Math.max(1, step));
  if (x >= viewWidth) return current + 1;
  if (x < 0) return Math.max(0, current - 1);
  return current;
}
