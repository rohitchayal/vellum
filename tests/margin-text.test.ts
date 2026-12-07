import { describe, expect, it } from "vitest";
import { MARGIN_TEXT, lockedMarginText, marginLayoutId, marginTextOf, type MarginInk } from "../shared/margins";

const note = (over: Partial<MarginInk>): MarginInk => ({ id: "n", bookId: "b", layout: "m1", strokes: [[[1, 2, 0.5]]], createdAt: 1, ...over } as unknown as MarginInk);

describe("margin-mode text per book", () => {
  it("the original layout keeps its id (notes written before v42 are untouched)", () => {
    expect(marginLayoutId(MARGIN_TEXT)).toBe("m1");
    expect(marginTextOf("m1")).toEqual({ size: 18, spacing: "normal" });
    expect(marginTextOf(undefined)).toEqual(MARGIN_TEXT);
  });
  it("a chosen size and spacing round-trip through the layout id", () => {
    expect(marginLayoutId({ size: 21, spacing: "relaxed" })).toBe("m1/21/relaxed");
    expect(marginTextOf("m1/21/relaxed")).toEqual({ size: 21, spacing: "relaxed" });
    expect(marginTextOf("m1/99/loose")).toEqual({ size: 24, spacing: "loose" });
    expect(marginTextOf("nonsense")).toEqual(MARGIN_TEXT);
  });
  it("a book is locked by its earliest live note; none (or only erased ones) leaves it free", () => {
    expect(lockedMarginText([])).toBeNull();
    expect(lockedMarginText([note({ deleted: true } as Partial<MarginInk>), note({ strokes: [] })])).toBeNull();
    expect(lockedMarginText([note({ layout: "m1/20/loose", createdAt: 5 }), note({ layout: "m1", createdAt: 2 })])).toEqual({ size: 18, spacing: "normal" });
  });
});
