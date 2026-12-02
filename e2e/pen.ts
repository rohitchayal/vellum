import type { Page } from "playwright/test";

/** Block-letter strokes in a unit box (x right, y down), for synthetic Apple Pencil writing. */
const LETTERS: Record<string, [number, number][][]> = {
  A: [[[0, 1], [0.5, 0], [1, 1]], [[0.22, 0.6], [0.78, 0.6]]],
  D: [[[0, 0], [0, 1]], [[0, 0], [0.55, 0.05], [0.9, 0.3], [0.95, 0.5], [0.9, 0.7], [0.55, 0.95], [0, 1]]],
  E: [[[0.9, 0], [0, 0], [0, 1], [0.9, 1]], [[0, 0.5], [0.7, 0.5]]],
  H: [[[0, 0], [0, 1]], [[0.9, 0], [0.9, 1]], [[0, 0.5], [0.9, 0.5]]],
  I: [[[0.4, 0], [0.4, 1]]],
  L: [[[0, 0], [0, 1], [0.8, 1]]],
  N: [[[0, 1], [0, 0], [0.9, 1], [0.9, 0]]],
  O: [Array.from({ length: 25 }, (_, i) => [0.45 + 0.45 * Math.cos((i / 24) * Math.PI * 2 - Math.PI / 2), 0.5 + 0.5 * Math.sin((i / 24) * Math.PI * 2 - Math.PI / 2)] as [number, number])],
  T: [[[0, 0], [1, 0]], [[0.5, 0], [0.5, 1]]],
};

/** Strokes for a word at (x, y) in page coordinates, letters `size` px tall, points every ~3 px. */
export function wordStrokes(word: string, x: number, y: number, size = 40): [number, number, number][][] {
  const strokes: [number, number, number][][] = [];
  let left = x;
  for (const letter of word.toUpperCase()) {
    for (const path of LETTERS[letter] || []) {
      const stroke: [number, number, number][] = [];
      for (let i = 0; i < path.length; i++) {
        const [ax, ay] = path[i];
        const [bx, by] = path[Math.min(path.length - 1, i + 1)];
        const steps = Math.max(1, Math.round((Math.hypot(bx - ax, by - ay) * size) / 3));
        for (let k = 0; k < (i === path.length - 1 ? 1 : steps); k++) {
          const t = k / steps;
          stroke.push([left + (ax + (bx - ax) * t) * size * 0.7, y + (ay + (by - ay) * t) * size, 0.45 + 0.25 * Math.sin((stroke.length / 8) * Math.PI)]);
        }
      }
      strokes.push(stroke);
    }
    left += size * 0.85;
  }
  return strokes;
}

/**
 * Dispatch pointer events for strokes. The first stroke may go to the page inside the
 * reader's iframe (pen down on a kept passage starts the note); later ones go to the
 * writing surface on top. `type` lets a test send a finger or palm instead of a pen.
 */
export async function draw(page: Page, strokes: [number, number, number][][], options: { type?: "pen" | "touch" | "mouse"; firstInFrame?: boolean } = {}) {
  await page.evaluate(async ({ strokes, type, firstInFrame }) => {
    const frame = document.querySelector("iframe") as HTMLIFrameElement;
    const box = frame.getBoundingClientRect();
    let id = 40;
    for (let s = 0; s < strokes.length; s++) {
      const inFrame = firstInFrame && s === 0;
      const target = (x: number, y: number) => (inFrame ? frame.contentDocument!.elementFromPoint(x - box.left, y - box.top) || frame.contentDocument!.body : document.querySelector("[data-testid=ink-canvas]") || document.elementFromPoint(x, y)!);
      const fire = (kind: string, x: number, y: number, pressure: number) => {
        const view = inFrame ? frame.contentWindow! : window;
        const event = new (view as unknown as typeof window).PointerEvent(kind, {
          bubbles: true, cancelable: true, composed: true, pointerId: id, pointerType: type, isPrimary: true,
          clientX: inFrame ? x - box.left : x, clientY: inFrame ? y - box.top : y, pressure: kind === "pointerup" ? 0 : pressure, buttons: kind === "pointerup" ? 0 : 1,
        });
        target(x, y).dispatchEvent(event);
      };
      const stroke = strokes[s];
      fire("pointerdown", stroke[0][0], stroke[0][1], stroke[0][2]);
      await new Promise((resolve) => setTimeout(resolve, 20));
      for (const [x, y, p] of stroke.slice(1)) fire("pointermove", x, y, p);
      const last = stroke[stroke.length - 1];
      fire("pointerup", last[0], last[1], 0);
      id++;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }, { strokes, type: options.type || "pen", firstInFrame: options.firstInFrame || false });
}
