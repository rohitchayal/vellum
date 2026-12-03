import { describe, expect, it } from "vitest";
import { paragraphsOf, passageOf, selectedPart, sourceLine, tidyQuote } from "../shared/scan";
import { parseScan } from "../server/gemini";

describe("page scans", () => {
  it("splits paragraphs, joins wrapped lines and undoes hyphenation", () => {
    const paragraphs = paragraphsOf("A book read slowly is a differ-\nent book.\nThe margins fill.\n\n\nSecond one.\n");
    expect(paragraphs).toEqual(["A book read slowly is a different book. The margins fill.", "Second one."]);
    expect(passageOf(["a", "b", "c"], new Set([2, 0]))).toBe("a\n\nc");
  });

  it("tidies quotes, source lines and selections", () => {
    expect(tidyQuote("  “Attention is generosity.”  ")).toBe("Attention is generosity.");
    expect(sourceLine("Ada Marlow", "On Reading Slowly")).toBe("Ada Marlow, On Reading Slowly");
    expect(sourceLine("", "On Reading Slowly")).toBe("On Reading Slowly");
    expect(selectedPart("one two three", 4, 7)).toBe("two");
    expect(selectedPart("one two three", 5, 5)).toBe("one two three");
  });

  it("reads the model's JSON, fenced or not, and drops placeholders", () => {
    expect(parseScan('```json\n{"text":"Hi\\n\\n\\n\\nthere","title":"Unknown","author":"Ada","kind":"book"}\n```')).toEqual({ text: "Hi\n\nthere", title: "", author: "Ada", kind: "book" });
    expect(parseScan("just text")).toEqual({ text: "just text", title: "", author: "", kind: "other" });
  });
});
