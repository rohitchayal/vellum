import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { MARGIN_LAYOUT, type MarginInk } from "../shared/margins";
import { extractPageStrokes, pairPageMarks } from "../shared/marginConvert";
import { enqueueMarginOcrJobs, listMarginOcrJobs, ocrJobId, processMarginOcrQueue, wordsForUnderlineLine } from "../src/margins/convert";
import { getHighlight, putHighlight } from "../src/storage/db";
import fixture from "./fixtures/stoner-margin.json";

type Word = { start: number; end: number; text: string; x0: number; x1: number; y0: number; y1: number; cy: number };
type Page = { words: { t: string; s: number; e: number; x0: number; x1: number; y0: number; y1: number; cy: number }[]; lineHeight: number };
const pages = fixture.pages as unknown as Record<string, Page>;
const notes = fixture.notes as unknown as Record<string, MarginInk>;

function pageWords(page: number): Word[] {
  return pages[page].words.map((w) => ({ start: w.s, end: w.e, text: w.t, x0: w.x0, x1: w.x1, y0: w.y0, y1: w.y1, cy: w.cy }));
}

function passages(origins: Record<string, number>, page: number): string[] {
  const placed = Object.entries(origins).map(([short, originYUnits]) => ({
    note: { ...notes[short], bookId: "book", spineIndex: 18, anchor: { start: 0, prefix: "" }, layout: MARGIN_LAYOUT } as MarginInk,
    originYUnits,
  }));
  const words = pageWords(page);
  const lh = pages[page].lineHeight;
  const strokes = extractPageStrokes(placed, words, lh);
  return pairPageMarks(strokes, lh).filter((m) => m.kind === "underline").map((m) => {
    if (m.kind !== "underline") return "";
    const hit = m.group.lines.flatMap((l) => wordsForUnderlineLine(words, l, lh));
    const start = Math.min(...hit.map((w) => w.start));
    const end = Math.max(...hit.map((w) => w.end));
    return words.filter((w) => w.start >= start && w.end <= end).map((w) => w.text).join(" ");
  });
}

describe("underline ranges on Rohit's Stoner strokes", () => {
  it("starts at William Stoner and ends at another.", () => {
    const result = passages({ my7wvl5p54tg: 251.5, my7wvni1o52s: 282.5, my7wvrpv6xsj: 345.5, my7wvtrxyq63: 395.5 }, 5);
    expect(result).toEqual([
      "William Stoner learned what others, much younger, had learned before him: that the person one loves at first is not the person one loves at last, and that love is not an end but a process through which one person attempts to know another.",
    ]);
  });

  it("maps each of the five retraced underlines to its own words", () => {
    const each = [
      passages({ my7wvl5p54tg: 251.5 }, 5),
      passages({ my7wvni1o52s: 282.5 }, 5),
      passages({ my7wvrpv6xsj: 345.5 }, 5),
      passages({ my7wvtrxyq63: 395.5 }, 5),
    ].flat();
    expect(each).toEqual([
      "William Stoner learned what",
      "others, much younger, had learned before him: that the person one loves at first is not the person one loves at",
      "last, and that love is not an end but a process through",
      "which one person attempts to know another.",
    ]);
  });

  it("maps the separately drawn mark above the first line and the passage beneath it", () => {
    const words = pageWords(9);
    const note = { ...notes.my7pemn3ph39, bookId: "book", spineIndex: 18, anchor: { start: 0, prefix: "" }, layout: MARGIN_LAYOUT } as MarginInk;
    const strokes = extractPageStrokes([{ note, originYUnits: 12.5 }]);
    const ranges = strokes.filter((s) => s.kind === "underline").map((s) =>
      wordsForUnderlineLine(words, s.box, pages[9].lineHeight).map((w) => w.text).join(" "));
    expect(ranges).toEqual([
      "will all work out in time. It really",
      "These things happen. It will all work out in time. It really",
      "isn’t important.”",
    ]);
    expect(passages({ my7pemn3ph39: 12.5 }, 9)).toEqual(["These things happen. It will all work out in time. It really isn’t important.”"]);
  });
});

describe("synthetic partial-line underlines", () => {
  const texts = ["Before", "William", "Stoner", "learned", "a", "lot", "after"];
  let cursor = 0;
  const words: Word[] = texts.map((text, i) => {
    const x0 = 10 + i * 84;
    const w = { start: cursor, end: cursor + text.length, text, x0, x1: x0 + 76, y0: 100, y1: 120, cy: 110 };
    cursor += text.length + 1;
    return w;
  });
  // Give the short word "a" a realistic width.
  words[4] = { ...words[4], x1: words[4].x0 + 8 };

  const select = (x0: number, x1: number) =>
    wordsForUnderlineLine(words, { x0, x1, y0: 122, y1: 124, cy: 123 }, 27).map((w) => w.text).join(" ");

  it("starts in the middle of a line and ends in the middle of a line", () => {
    expect(select(words[1].x0, words[3].x1)).toBe("William Stoner learned");
    expect(select(words[0].x0, words[2].x1)).toBe("Before William Stoner");
    expect(select(words[5].x0, words[6].x1)).toBe("lot after");
  });

  it("includes whole words when the pen starts slightly late or stops slightly early", () => {
    expect(select(words[1].x0 + 10, words[3].x1 - 12)).toBe("William Stoner learned");
    expect(select(words[1].x0 + 45, words[3].x0 + 20)).toBe("William Stoner learned");
  });

  it("excludes neighboring words when the pen stops in the gap or slightly overshoots into them", () => {
    expect(select(words[0].x1 + 2, words[3].x1)).toBe("William Stoner learned");
    expect(select(words[0].x1 - 2, words[3].x1 + 2)).toBe("William Stoner learned");
    expect(select(words[1].x0 - 3, words[3].x1 + 3)).toBe("William Stoner learned");
    expect(select(words[3].x0, words[4].x1 + 2)).toBe("learned a");
    expect(select(words[5].x1 - 30, words[5].x1)).toBe("lot");
  });

  it("includes a short word that is fully underlined and does not select untouched text", () => {
    expect(select(words[4].x0, words[5].x1)).toBe("a lot");
    expect(select(1000, 1100)).toBe("");
  });
});

describe("OCR jobs for separate handwriting attached to one highlight", () => {
  it("transcribes every distinct part on the first conversion and queues identical parts once", async () => {
    const id = "mhl-ocr-parts";
    await putHighlight({ id, bookId: "826c8a7832bc639b6144", spineIndex: 18, start: 1, end: 20, text: "passage", createdAt: 1 }, { silent: true });
    const first = "826c8a7832bc639b6144.m18.first:0";
    const second = "826c8a7832bc639b6144.m18.second:0";
    const job = (sig: string) => ({ id: ocrJobId(id, sig), highlightId: id, bookId: "826c8a7832bc639b6144", image: sig, clusterSig: sig, createdAt: 1 });
    expect(ocrJobId(id, first)).not.toBe(ocrJobId(id, second));
    await enqueueMarginOcrJobs([job(first), job(second)], "826c8a7832bc639b6144", 18);
    await enqueueMarginOcrJobs([job(first)], "826c8a7832bc639b6144", 18);
    expect(await listMarginOcrJobs()).toHaveLength(2);
    await processMarginOcrQueue(async (image) => ({ text: image === first ? "first part" : "second part" }));
    expect((await getHighlight(id))?.note).toBe("first part\nsecond part");
  });
});
