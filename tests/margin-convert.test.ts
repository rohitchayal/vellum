import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { encodeStroke, type InkPoint } from "../shared/ink";
import { MARGIN_COLUMN, MARGIN_LAYOUT, type MarginInk } from "../shared/margins";
import {
  classifyStroke,
  composeMarginNote,
  extractPageStrokes,
  hashtagsFromWords,
  marginHighlightId,
  markSignature,
  pairPageMarks,
} from "../shared/marginConvert";
import { enqueueMarginOcrJobs, listMarginOcrJobs, processMarginOcrQueue } from "../src/margins/convert";
import { getHighlight, putHighlight, type Highlight } from "../src/storage/db";

const line = (x0: number, x1: number, y: number, steps = 10): [number, number][] =>
  Array.from({ length: steps }, (_, i) => [x0 + ((x1 - x0) * i) / (steps - 1), y + Math.sin(i) * 0.6]);

const circle = (cx: number, cy: number, rx: number, ry: number, steps = 24): [number, number][] =>
  Array.from({ length: steps + 1 }, (_, i) => {
    const a = (i / steps) * Math.PI * 2;
    return [cx + Math.cos(a) * rx, cy + Math.sin(a) * ry];
  });

const scribble = (x: number, y: number): [number, number][] => [
  [x, y], [x + 4, y + 10], [x + 8, y + 2], [x + 12, y + 11], [x + 16, y + 3],
];

const toStroke = (pts: [number, number][], tool: "pen" | "marker" = "pen") => ({
  p: encodeStroke(pts.map(([x, y]) => [x, y, 0.5] as InkPoint)),
  t: tool,
  c: "ink" as const,
});

const noteOf = (id: string, strokes: ReturnType<typeof toStroke>[]): MarginInk => ({
  id,
  bookId: "book-1",
  spineIndex: 2,
  anchor: { start: 100, prefix: "The model I like" },
  strokes,
  layout: MARGIN_LAYOUT,
  createdAt: 1,
  updatedAt: 1,
});

describe("Margin Mode stroke classification & pairing", () => {
  it("classifies underlines, circles, and margin handwriting accurately", () => {
    expect(classifyStroke(line(20, 260, 40))).toBe("underline");
    expect(classifyStroke(line(20, 120, 40), "marker")).toBe("underline");
    expect(classifyStroke(circle(150, 30, 34, 14))).toBe("circle");
    // Left margin handwriting
    expect(classifyStroke(scribble(-90, 32))).toBe("handwriting");
    // Right margin handwriting
    expect(classifyStroke(scribble(MARGIN_COLUMN + 30, 32))).toBe("handwriting");
    // Even a horizontal-ish stroke in the margin is handwriting, not an underline
    expect(classifyStroke(line(-110, -20, 40))).toBe("handwriting");
  });

  it("merges consecutive multi-line underlines and pairs overlapping circles + aligned margin notes", () => {
    const note = noteOf("n1", [
      // 3-line underline passage (y = 40, 68, 96)
      toStroke(line(40, 420, 40)),
      toStroke(line(10, 420, 68)),
      toStroke(line(10, 260, 96)),
      // Circle around a word on line 2
      toStroke(circle(180, 58, 36, 13)),
      // Right margin handwriting beside lines 1-2 (2 strokes clustered together)
      toStroke(scribble(MARGIN_COLUMN + 28, 48)),
      toStroke(scribble(MARGIN_COLUMN + 48, 50)),
      // Separate standalone underline much further down (y = 260)
      toStroke(line(20, 300, 260)),
    ]);

    const strokes = extractPageStrokes([{ note, originYUnits: 0 }]);
    const paired = pairPageMarks(strokes, 28);
    const underlines = paired.filter((m) => m.kind === "underline");

    expect(underlines).toHaveLength(2);
    // First group merged all 3 lines + 1 circle + 1 clustered margin note (of 2 strokes)
    expect(underlines[0].group.lines).toHaveLength(3);
    expect(underlines[0].group.circles).toHaveLength(1);
    expect(underlines[0].group.handwriting).toHaveLength(1);
    expect(underlines[0].group.handwriting[0].strokes).toHaveLength(2);
    // Second group is separate
    expect(underlines[1].group.lines).toHaveLength(1);
    expect(underlines[1].group.circles).toHaveLength(0);
    expect(underlines[1].group.handwriting).toHaveLength(0);
  });

  it("handles standalone circles and standalone margin notes cleanly", () => {
    const note = noteOf("n2", [
      toStroke(circle(120, 40, 32, 13)),
      toStroke(scribble(-85, 220)),
    ]);
    const paired = pairPageMarks(extractPageStrokes([{ note, originYUnits: 0 }]), 28);
    expect(paired.filter((m) => m.kind === "circle")).toHaveLength(1);
    expect(paired.filter((m) => m.kind === "margin")).toHaveLength(1);
  });

  it("normalizes circled words to #hashtags and composes notes without duplicates", () => {
    expect(hashtagsFromWords(["Incentives", "Pari-Mutuel", "incentives", "Mental Models!"])).toEqual([
      "#incentives",
      "#pari-mutuel",
      "#mental-models",
    ]);
    const first = composeMarginNote({ comment: "Core mental model", tags: ["Incentives"] });
    expect(first).toBe("Core mental model #incentives");
    // Re-applying same comment & tag is idempotent
    expect(composeMarginNote({ existing: first, comment: "Core mental model", tags: ["incentives"] })).toBe(first);
    // Adding a second tag appends cleanly
    expect(composeMarginNote({ existing: first, tags: ["Pari-Mutuel"] })).toBe("Core mental model #incentives #pari-mutuel");
  });

  it("produces deterministic IDs and stable mark signatures for idempotency", () => {
    const id1 = marginHighlightId("book-1", 4, 100, 260);
    const id2 = marginHighlightId("book-1", 4, 100, 260);
    const id3 = marginHighlightId("book-1", 4, 100, 261);
    expect(id1).toBe(id2);
    expect(id1).not.toBe(id3);
    expect(/^[A-Za-z0-9._:-]{1,128}$/.test(id1)).toBe(true);

    const nA = noteOf("n1", [toStroke(line(20, 240, 40))]);
    const nB = noteOf("n1", [toStroke(line(20, 240, 40)), toStroke(circle(100, 32, 28, 12))]);
    const sigA1 = markSignature(pairPageMarks(extractPageStrokes([{ note: nA, originYUnits: 0 }]))[0]);
    const sigA2 = markSignature(pairPageMarks(extractPageStrokes([{ note: nA, originYUnits: 0 }]))[0]);
    const sigB = markSignature(pairPageMarks(extractPageStrokes([{ note: nB, originYUnits: 0 }]))[0]);
    expect(sigA1).toBe(sigA2);
    expect(sigB).not.toBe(sigA1);
  });
});

describe("Margin Mode offline handwriting OCR queue", () => {
  it("keeps handwriting queued on network failure and appends comment to highlight when online", async () => {
    const hlId = marginHighlightId("book-ocr", 1, 10, 80);
    const hl: Highlight = {
      id: hlId,
      bookId: "book-ocr",
      spineIndex: 1,
      start: 10,
      end: 80,
      text: "So getting the incentives right is a very, very important lesson",
      chapterTitle: "Chapter 4",
      createdAt: 100,
      note: "#incentives",
    };
    await putHighlight(hl, { silent: true });

    await enqueueMarginOcrJobs([{
      id: "ocr-job-1",
      highlightId: hlId,
      bookId: "book-ocr",
      image: "fake-base64-png",
      clusterSig: "n1:3|n1:4",
      createdAt: 100,
    }], "book-ocr", 1);

    // First attempt: simulated network error -> stays queued
    const first = await processMarginOcrQueue(async () => ({ text: "", networkError: true }));
    expect(first).toBe(0);
    expect(await listMarginOcrJobs()).toHaveLength(1);
    expect((await getHighlight(hlId))?.note).toBe("#incentives");

    // Second attempt: back online -> transcribes and appends comment while preserving #incentives
    const second = await processMarginOcrQueue(async () => ({ text: "Key takeaway on motivation" }));
    expect(second).toBe(1);
    expect(await listMarginOcrJobs()).toHaveLength(0);
    const updated = await getHighlight(hlId);
    expect(updated?.note).toBe("#incentives\nKey takeaway on motivation");
  });
});
