/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import { passageParagraphs, passageText } from "../shared/passageText";
import { locateQuote } from "../shared/vault";

describe("multi-paragraph highlight text", () => {
  it("keeps paragraph breaks between block elements and collapses spaces inside them", () => {
    document.body.innerHTML = `<div id="flow"><p>First   paragraph\n continues.</p><p>Second paragraph.</p><div>Third<br>line</div></div>`;
    const root = document.getElementById("flow")!;
    const range = document.createRange();
    range.selectNodeContents(root);
    const text = passageText(range);
    expect(text).toBe("First paragraph continues.\n\nSecond paragraph.\n\nThird\n\nline");
    expect(passageParagraphs(text)).toEqual(["First paragraph continues.", "Second paragraph.", "Third", "line"]);
    expect(passageParagraphs("Old line\nNext line")).toEqual(["Old line", "Next line"]);
  });

  it("re-anchors a quote that contains paragraph breaks", () => {
    const chapter = "Intro. First paragraph continues. Second paragraph. After.";
    const quote = "First paragraph continues.\n\nSecond paragraph.";
    const start = chapter.indexOf("First");
    const end = chapter.indexOf(" After.");
    expect(locateQuote(chapter, { start, end, text: quote, prefix: "Intro. ", suffix: " After." })).toEqual({ start, end });
    // Offsets drifted: still found by the words, across the stored paragraph break.
    expect(locateQuote(chapter, { start: 0, end: 4, text: quote, prefix: "Intro. ", suffix: " After." })).toEqual({ start, end });
  });
});
