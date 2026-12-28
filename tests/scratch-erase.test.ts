import { describe, expect, it } from "vitest";
import { findScratchOutTargets, isScratchOutShape, isScratchOutStroke, type ExistingStroke } from "../src/margins/scratch";

/** Build a back-and-forth horizontal scribble across [x0, x1] around y0..y1 with `passes` strokes. */
function makeHorizontalScribble(x0: number, x1: number, y0: number, y1: number, passes = 5): [number, number][] {
  const pts: [number, number][] = [];
  for (let p = 0; p < passes; p++) {
    const startX = p % 2 === 0 ? x0 : x1;
    const endX = p % 2 === 0 ? x1 : x0;
    const startY = y0 + ((y1 - y0) * p) / passes;
    const endY = y0 + ((y1 - y0) * (p + 1)) / passes;
    const steps = 6;
    for (let s = 0; s <= steps; s++) {
      if (p > 0 && s === 0) continue;
      const t = s / steps;
      pts.push([startX + (endX - startX) * t, startY + (endY - startY) * t]);
    }
  }
  return pts;
}

/** Build a diagonal back-and-forth scribble centered at (cx, cy). */
function makeDiagonalScribble(cx: number, cy: number, len = 50, passes = 5): [number, number][] {
  const base = makeHorizontalScribble(-len / 2, len / 2, -12, 12, passes);
  const cos = Math.SQRT1_2;
  const sin = Math.SQRT1_2;
  return base.map(([x, y]) => [cx + x * cos - y * sin, cy + x * sin + y * cos]);
}

/** Smooth cursive "minimum" progressing left-to-right (up/down humps, no horizontal reversals). */
function makeCursiveMinimum(x0: number, y0: number): [number, number][] {
  const pts: [number, number][] = [];
  for (let i = 0; i <= 40; i++) {
    const x = x0 + i * 3;
    const y = y0 + Math.sin((i / 40) * Math.PI * 10) * 9;
    pts.push([x, y]);
  }
  return pts;
}

/** Single cursive letter "m" progressing left-to-right. */
function makeLetterM(x0: number, y0: number): [number, number][] {
  return [
    [x0, y0 + 14], [x0 + 2, y0], [x0 + 6, y0 + 14],
    [x0 + 10, y0], [x0 + 14, y0 + 14],
    [x0 + 18, y0], [x0 + 22, y0 + 14],
  ];
}

describe("Margin Mode scratch-to-erase", () => {
  const existing: ExistingStroke[] = [
    // Word 1 at x=40..90, y=50..68
    { noteId: "n1", strokeIndex: 0, points: [[42, 52], [42, 66], [56, 58], [66, 66]] },
    { noteId: "n1", strokeIndex: 1, points: [[70, 54], [78, 66], [88, 54]] },
    // Word 2 further right at x=160..210, y=50..68 (should stay intact!)
    { noteId: "n1", strokeIndex: 2, points: [[162, 52], [175, 66], [190, 52], [208, 64]] },
  ];

  it("erases overlapped strokes on a horizontal scribble while leaving other words intact", () => {
    const scribble = makeHorizontalScribble(35, 95, 50, 68, 5);
    expect(isScratchOutShape(scribble)).toBe(true);
    const hits = findScratchOutTargets(scribble, existing);
    expect(hits).toEqual([
      { noteId: "n1", strokeIndex: 0 },
      { noteId: "n1", strokeIndex: 1 },
    ]);
  });

  it("erases overlapped strokes on a diagonal scribble", () => {
    const scribble = makeDiagonalScribble(185, 58, 56, 5);
    expect(isScratchOutShape(scribble)).toBe(true);
    const hits = findScratchOutTargets(scribble, existing);
    expect(hits).toEqual([{ noteId: "n1", strokeIndex: 2 }]);
  });

  it("does not trigger erase when scribbling in empty space with no existing ink", () => {
    const scribble = makeHorizontalScribble(300, 360, 200, 220, 5);
    expect(isScratchOutShape(scribble)).toBe(true);
    expect(isScratchOutStroke(scribble, existing)).toBe(false);
  });

  it("does not falsely erase on normal cursive words like 'minimum', 'm', or 'o'", () => {
    const cursive = makeCursiveMinimum(40, 58);
    expect(isScratchOutShape(cursive)).toBe(false);
    expect(isScratchOutStroke(cursive, existing)).toBe(false);

    const m = makeLetterM(42, 52);
    expect(isScratchOutShape(m)).toBe(false);
    expect(isScratchOutStroke(m, existing)).toBe(false);

    // Closed 'o' loop drawn right over existing strokes still has < 3 reversals
    const loop: [number, number][] = Array.from({ length: 25 }, (_, i) => {
      const a = (i / 24) * Math.PI * 2;
      return [60 + Math.cos(a) * 14, 58 + Math.sin(a) * 12];
    });
    expect(isScratchOutShape(loop)).toBe(false);
    expect(isScratchOutStroke(loop, existing)).toBe(false);
  });

  it("does not erase the previous letter when cursive hat loops touch the tail of w", () => {
    // "w" ends at the right, and "hat" starts by touching that tail, then loops up and down.
    const w: ExistingStroke = { noteId: "word", strokeIndex: 0, points: [[20, 70], [28, 48], [36, 68], [44, 46], [52, 66]] };
    const hat: [number, number][] = [];
    // start at the tail of w, then h ascender and a/t loops that reverse vertically but progress right
    for (let i = 0; i <= 48; i++) {
      const x = 52 + i * 1.6;
      const y = 58 + Math.sin((i / 48) * Math.PI * 6) * 16;
      hat.push([x, y]);
    }
    expect(isScratchOutShape(hat)).toBe(false);
    expect(findScratchOutTargets(hat, [w])).toEqual([]);
  });

  it("does not erase tight cursive minimum loops", () => {
    const cursive = makeCursiveMinimum(40, 58);
    expect(isScratchOutShape(cursive)).toBe(false);
    expect(findScratchOutTargets(cursive, existing)).toEqual([]);
  });

  it("erases a word under a deliberate back-and-forth scribble", () => {
    const scribble = makeHorizontalScribble(35, 95, 50, 68, 6);
    expect(isScratchOutShape(scribble)).toBe(true);
    expect(findScratchOutTargets(scribble, existing).map((hit) => hit.strokeIndex)).toEqual([0, 1]);
  });
});
