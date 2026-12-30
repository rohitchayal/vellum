import { describe, expect, it } from "vitest";
import { classifyStroke } from "../shared/marginConvert";
import { underlineContinuesAcrossPage } from "../src/margins/convert";
import fixture from "./fixtures/underline-across-pages.json";

type Pt = [number, number];
const strokes = fixture as unknown as Record<string, Pt[]>;

// Word boxes measured on the page, in the same units as the strokes, with no text.
const line = (y0: number, y1: number, x0 = 0, x1 = 430) => [{ x0, x1, y0, y1, cy: (y0 + y1) / 2 }];
const lineHeight = 24.08;

describe("underline drawn low under the last line of a page", () => {
  it("treats the low stroke under the last line as an underline", () => {
    // Stroke sits under its line: line top is the anchor, words run from 0 to about 17.8.
    const points = strokes["md3dkc:1"];
    expect(classifyStroke(points, "pen", line(0, 17.8), lineHeight)).toBe("underline");
  });

  it("treats the low stroke under the following line as an underline", () => {
    const points = strokes["w5fbwz:1"];
    expect(classifyStroke(points, "pen", line(0, 17.8), lineHeight)).toBe("underline");
  });

  it("still treats the earlier strokes on those lines as underlines", () => {
    expect(classifyStroke(strokes["md3dkc:0"], "pen", line(-31.5, -13.7), lineHeight)).toBe("underline");
    expect(classifyStroke(strokes["w5fbwz:0"], "pen", line(-31.5, -13.7), lineHeight)).toBe("underline");
  });

  it("does not treat a flat stroke far below the text as an underline", () => {
    const points = strokes["md3dkc:1"].map(([x, y]) => [x, y + 40] as Pt);
    expect(classifyStroke(points, "pen", line(0, 17.8), lineHeight)).toBe("handwriting");
  });
});

describe("joining an underline continued onto the next page", () => {
  const base = {
    previousEnd: 4249,
    previousPageEnd: 4249,
    nextStart: 4250,
    nextPageStart: 4250,
    gap: " ",
    sameChapter: true,
    consecutivePages: true,
  };

  it("joins when the first part ends at the page end and the next starts at the next page start", () => {
    expect(underlineContinuesAcrossPage(base)).toBe(true);
  });

  it("keeps separate underlines when the first stops before the end of the page", () => {
    expect(underlineContinuesAcrossPage({ ...base, previousEnd: 4198 })).toBe(false);
  });

  it("keeps separate underlines when the next starts after the first word of the next page", () => {
    expect(underlineContinuesAcrossPage({ ...base, nextStart: 4305 })).toBe(false);
  });

  it("does not join across a chapter boundary", () => {
    expect(underlineContinuesAcrossPage({ ...base, sameChapter: false })).toBe(false);
  });

  it("does not join when words remain between the two underlined parts", () => {
    expect(underlineContinuesAcrossPage({ ...base, gap: " and " })).toBe(false);
  });
});
