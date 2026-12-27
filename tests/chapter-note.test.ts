import { describe, expect, it } from "vitest";
import { isBelowChapterEnd, looksLikeChapterStart, pageEndsChapter } from "../src/margins/convert";

const words = [{ y1: 100 }, { y1: 140 }, { y1: 180 }];

describe("free-writing below the end of a chapter", () => {
  it("is a chapter note when written below the last line on the last page", () => {
    expect(isBelowChapterEnd(200, words, true, 28)).toBe(true);
  });
  it("stays attached to the nearest line when written beside the last line", () => {
    expect(isBelowChapterEnd(160, words, true, 28)).toBe(false);
    expect(isBelowChapterEnd(185, words, true, 28)).toBe(false);
  });
  it("is not a chapter note on an earlier page or an earlier chunk", () => {
    expect(isBelowChapterEnd(240, words, false, 28)).toBe(false);
  });
  it("is not a chapter note on a page with no text", () => {
    expect(isBelowChapterEnd(240, [], true, 28)).toBe(false);
  });
});

describe("which page ends a chapter", () => {
  const full = "Chapter II text. Chapter III starts here and continues.";
  it("ends the chapter on the page before the next chapter heading", () => {
    expect(pageEndsChapter(3, 7, [0, 4], full.length, full)).toBe(true);
    expect(pageEndsChapter(2, 7, [0, 4], full.length, full)).toBe(false);
  });
  it("does not treat the last page of a window as a chapter end when the chapter continues", () => {
    const continued = "end of this window. Oh, my dear Mr. Bennet, as she entered the room.";
    const chunkEnd = continued.indexOf("Oh,");
    expect(pageEndsChapter(7, 7, [1, 4], chunkEnd, continued)).toBe(false);
  });
  it("treats the last page of a window as a chapter end when the next window opens a chapter", () => {
    const next = "end of chapter. CHAPTER IV. When Jane and Elizabeth were alone.";
    const chunkEnd = next.indexOf("CHAPTER IV");
    expect(pageEndsChapter(2, 2, [], chunkEnd, next)).toBe(true);
  });
  it("treats the last page of the spine file as a chapter end", () => {
    expect(pageEndsChapter(2, 2, [], full.length, full)).toBe(true);
  });
  it("recognises chapter openings", () => {
    expect(looksLikeChapterStart("CHAPTER IV. WHEN Jane")).toBe(true);
    expect(looksLikeChapterStart("He rode a black horse. CHAPTER III.")).toBe(true);
    expect(looksLikeChapterStart("Oh, my dear Mr. Bennet,")).toBe(false);
  });
});
