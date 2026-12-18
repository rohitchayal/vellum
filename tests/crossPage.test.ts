import { describe, expect, it } from "vitest";
import { focusEdge, pageForX, pointerEdge } from "../shared/crossPage";

describe("cross-page selection edges", () => {
  it("pointer near the right or bottom-right asks for the next page, left or top-left for the previous", () => {
    expect(pointerEdge(380, 400, 390, 760)).toBe(1);
    expect(pointerEdge(340, 740, 390, 760)).toBe(1);
    expect(pointerEdge(8, 400, 390, 760)).toBe(-1);
    expect(pointerEdge(50, 20, 390, 760)).toBe(-1);
    expect(pointerEdge(200, 400, 390, 760)).toBe(0);
    expect(pointerEdge(340, 300, 390, 760)).toBe(0);
  });
  it("selection focus past or at the edge of the visible column", () => {
    expect(focusEdge({ left: 395, right: 420, top: 100, bottom: 120 }, 0, 390, 0, 760)).toBe(1);
    expect(focusEdge({ left: -40, right: -10, top: 100, bottom: 120 }, 0, 390, 0, 760)).toBe(-1);
    expect(focusEdge({ left: 350, right: 370, top: 700, bottom: 724 }, 0, 390, 0, 760)).toBe(1);
    expect(focusEdge({ left: 30, right: 50, top: 20, bottom: 44 }, 0, 390, 0, 760)).toBe(-1);
    expect(focusEdge({ left: 180, right: 220, top: 300, bottom: 324 }, 0, 390, 0, 760)).toBe(0);
    expect(focusEdge(null, 0, 390, 0, 760)).toBe(0);
  });
  it("finds the page holding a point in the next column", () => {
    expect(pageForX(400, 0, 418, 390)).toBe(1);
    expect(pageForX(100, 418, 418, 390)).toBe(1);
    expect(pageForX(-30, 418, 418, 390)).toBe(0);
  });
});
