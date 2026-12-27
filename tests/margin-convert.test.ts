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
import { enqueueMarginOcrJobs, handwritingInkFromClusters, isBelowChapterEnd, listMarginOcrJobs, listPendingOcrHighlightIds, processMarginOcrQueue } from "../src/margins/convert";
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

describe("Word-first handwriting classification (no false underlines/circles)", () => {
  const textLine = (y0: number, y1: number) => [
    { x0: 10, y0, x1: 80, y1, cy: (y0 + y1) / 2 },
    { x0: 90, y0, x1: 180, y1, cy: (y0 + y1) / 2 },
    { x0: 190, y0, x1: 290, y1, cy: (y0 + y1) / 2 },
    { x0: 300, y0, x1: 420, y1, cy: (y0 + y1) / 2 },
  ];

  it("keeps 100% of multi-line handwriting below chapter end (with o-loops and t-crossbars) as one chapter note", () => {
    // Last line of chapter at y = 0..20 (like Stoner Ch. VIII ending in "now and then.")
    const pageWords = [
      ...textLine(-32, -12),
      { x0: 10, y0: 0, x1: 90, y1: 20, cy: 10 },
      { x0: 100, y0: 0, x1: 180, y1: 20, cy: 10 },
      { x0: 190, y0: 0, x1: 245, y1: 20, cy: 10 },
    ];
    // Synthetic 6-line handwritten note spanning x = -7..574, y = 35..330,
    // deliberately containing horizontal t-crossbars and closed o-loops inside the text x-column!
    const hwStrokes = [
      // Line 1 (y ~ 34..56), spanning x = 0..490 with T-crossbar, o-loop, t-crossbar
      toStroke(line(0, 29, 34)),          // T crossbar
      toStroke(scribble(10, 36)),
      toStroke(scribble(44, 38)),
      toStroke(scribble(82, 38)),
      toStroke(circle(125, 44, 14, 12)),  // 'o' loop
      toStroke(scribble(158, 38)),
      toStroke(scribble(198, 40)),
      toStroke(scribble(236, 40)),
      toStroke(line(276, 304, 36)),       // 't' crossbar
      toStroke(scribble(280, 40)),
      toStroke(scribble(318, 40)),
      toStroke(scribble(356, 40)),
      toStroke(scribble(394, 42)),
      toStroke(scribble(432, 42)),
      toStroke(scribble(470, 44)),        // extends into right margin
      // Line 2 (y ~ 68..86), starts in left margin at x = -7
      toStroke(scribble(-7, 68)),
      toStroke(scribble(30, 68)),
      toStroke(scribble(68, 70)),
      toStroke(circle(110, 74, 12, 11)),  // 'a'/'o' loop
      toStroke(scribble(142, 70)),
      // Line 3 (y ~ 102..118)
      toStroke(scribble(5, 102)),
      toStroke(scribble(42, 104)),
      toStroke(circle(84, 108, 11, 10)),  // loop
    ];
    const note = noteOf("ch8-freewrite", hwStrokes);
    const strokes = extractPageStrokes([{ note, originYUnits: 0 }], pageWords, 28);

    // Every single stroke must be classified as handwriting — zero false underlines or circles!
    expect(strokes).toHaveLength(hwStrokes.length);
    expect(strokes.every((s) => s.kind === "handwriting")).toBe(true);

    const paired = pairPageMarks(strokes, 28);
    const margins = paired.filter((m) => m.kind === "margin");
    expect(margins).toHaveLength(1);
    expect(margins[0].cluster.strokes).toHaveLength(hwStrokes.length);
    expect(isBelowChapterEnd(margins[0].cluster.box.y0, pageWords, true, 28)).toBe(true);

    // Vector Ink preview is non-empty and preserves every stroke
    const ink = handwritingInkFromClusters([margins[0].cluster], 1000);
    expect(ink?.strokes).toHaveLength(hwStrokes.length);
  });

  it("classifies side-margin handwriting without any underline/circle as a standalone margin note", () => {
    const pageWords = [...textLine(20, 40), ...textLine(50, 70), ...textLine(80, 100)];
    const note = noteOf("side-only", [
      toStroke(scribble(MARGIN_COLUMN + 20, 52)),
      toStroke(circle(MARGIN_COLUMN + 50, 58, 10, 10)), // 'o' in right margin
      toStroke(line(MARGIN_COLUMN + 65, MARGIN_COLUMN + 95, 55)), // 't' crossbar in right margin
    ]);
    const strokes = extractPageStrokes([{ note, originYUnits: 0 }], pageWords, 28);
    expect(strokes.every((s) => s.kind === "handwriting")).toBe(true);
    const paired = pairPageMarks(strokes, 28);
    expect(paired).toHaveLength(1);
    expect(paired[0].kind).toBe("margin");
    if (paired[0].kind === "margin") {
      expect(paired[0].cluster.strokes).toHaveLength(3);
    }
  });

  it("still recognizes real underlines and circles directly over book text words", () => {
    const pageWords = [...textLine(20, 40), ...textLine(52, 72)];
    expect(classifyStroke(line(20, 260, 42), "pen", pageWords, 28)).toBe("underline");
    expect(classifyStroke(circle(135, 30, 36, 13), "pen", pageWords, 28)).toBe("circle");
    // Same shapes in blank space below text -> handwriting, not underline/circle!
    expect(classifyStroke(line(20, 260, 130), "pen", pageWords, 28)).toBe("handwriting");
    expect(classifyStroke(circle(135, 130, 36, 13), "pen", pageWords, 28)).toBe("handwriting");
  });

  it("exposes pending OCR highlight IDs while jobs wait in the queue", async () => {
    await enqueueMarginOcrJobs([{
      id: "ocr-pending-check",
      highlightId: "mhl-pending-1",
      bookId: "book-ocr",
      image: "fake",
      clusterSig: "sig-p",
      createdAt: 1,
    }], "book-ocr", 1);
    const pending = await listPendingOcrHighlightIds();
    expect(pending.has("mhl-pending-1")).toBe(true);
    // Clean up queue for subsequent tests
    await processMarginOcrQueue(async () => ({ text: "" }));
    expect((await listPendingOcrHighlightIds()).has("mhl-pending-1")).toBe(false);
  });
});
