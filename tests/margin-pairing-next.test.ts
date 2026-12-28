import { describe, expect, it } from "vitest";
import { encodeStroke, type InkPoint } from "../shared/ink";
import { MARGIN_COLUMN, MARGIN_LAYOUT, type MarginInk } from "../shared/margins";
import { extractPageStrokes, pairPageMarks, type ExistingHighlightAnchor } from "../shared/marginConvert";
import { userPrompt } from "../shared/prompts";

const line = (x0: number, x1: number, y: number, steps = 10): [number, number][] =>
  Array.from({ length: steps }, (_, i) => [x0 + ((x1 - x0) * i) / (steps - 1), y + Math.sin(i) * 0.4]);

const diag = (x0: number, y0: number, x1: number, y1: number, steps = 12): [number, number][] =>
  Array.from({ length: steps }, (_, i) => [x0 + ((x1 - x0) * i) / (steps - 1), y0 + ((y1 - y0) * i) / (steps - 1)]);

const scribble = (x: number, y: number): [number, number][] => [
  [x, y], [x + 4, y + 10], [x + 8, y + 2], [x + 12, y + 11], [x + 16, y + 3],
];

const toStroke = (pts: [number, number][]) => ({
  p: encodeStroke(pts.map(([x, y]) => [x, y, 0.5] as InkPoint)),
  t: "pen" as const,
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

const box = (x0: number, y0: number, x1: number, y1: number) => ({
  x0, y0, x1, y1, w: x1 - x0, h: y1 - y0, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2,
});

describe("connector arrows and existing highlights", () => {
  it("classifies an arrow and its arrowhead as connectors and keeps them out of handwriting", () => {
    const note = noteOf("arrow", [
      toStroke(line(40, 280, 48)),
      toStroke(diag(270, 48, 500, 78)),
      toStroke([[500, 78], [486, 70]]),
      toStroke([[500, 78], [488, 88]]),
      toStroke(scribble(MARGIN_COLUMN + 70, 70)),
      toStroke(scribble(MARGIN_COLUMN + 86, 74)),
    ]);
    const strokes = extractPageStrokes([{ note, originYUnits: 0 }]);
    const connectors = strokes.filter((s) => s.kind === "connector");
    expect(connectors.length).toBeGreaterThanOrEqual(2);
    expect(strokes.filter((s) => s.kind === "handwriting").every((s) => s.box.x0 > MARGIN_COLUMN)).toBe(true);
    const paired = pairPageMarks(strokes, 28);
    const underline = paired.find((m) => m.kind === "underline");
    expect(underline?.kind).toBe("underline");
    if (underline?.kind === "underline") {
      expect(underline.group.handwriting).toHaveLength(1);
      expect(underline.group.handwriting[0].strokes.every((s) => s.kind === "handwriting")).toBe(true);
    }
    expect(paired.filter((m) => m.kind === "margin")).toHaveLength(0);
  });

  it("lets a connector override vertical spacing when two underlines and two margin notes share a page", () => {
    const note = noteOf("two", [
      toStroke(line(30, 260, 40)),
      toStroke(line(30, 260, 170)),
      // upper margin note, vertically aligned with the upper underline
      toStroke(scribble(MARGIN_COLUMN + 36, 34)),
      toStroke(scribble(MARGIN_COLUMN + 52, 38)),
      // lower margin note, vertically aligned with the lower underline
      toStroke(scribble(MARGIN_COLUMN + 36, 164)),
      toStroke(scribble(MARGIN_COLUMN + 52, 168)),
      // arrow from the lower underline out to the upper margin note
      toStroke(diag(250, 170, 500, 46)),
    ]);
    const strokes = extractPageStrokes([{ note, originYUnits: 0 }]);
    expect(strokes.some((s) => s.kind === "connector")).toBe(true);
    const paired = pairPageMarks(strokes, 28);
    const underlines = paired.filter((m) => m.kind === "underline");
    expect(underlines).toHaveLength(2);
    const upper = underlines.find((m) => m.kind === "underline" && m.group.box.cy < 100);
    const lower = underlines.find((m) => m.kind === "underline" && m.group.box.cy > 100);
    expect(upper?.kind === "underline" && lower?.kind === "underline").toBe(true);
    if (upper?.kind === "underline" && lower?.kind === "underline") {
      const upperYs = upper.group.handwriting.flatMap((c) => c.strokes.map((s) => s.box.cy));
      const lowerYs = lower.group.handwriting.flatMap((c) => c.strokes.map((s) => s.box.cy));
      // The arrow pulls the upper note onto the lower underline, overriding vertical alignment.
      expect(lowerYs.some((y) => y < 100)).toBe(true);
      expect(upperYs.some((y) => y < 100)).toBe(false);
      // The unlinked lower note still falls back to the underline beside it.
      expect(lowerYs.some((y) => y > 100)).toBe(true);
    }
  });

  it("attaches a margin note beside an existing selected highlight to that highlight", () => {
    const note = noteOf("beside", [
      toStroke(scribble(MARGIN_COLUMN + 30, 46)),
      toStroke(scribble(MARGIN_COLUMN + 46, 50)),
    ]);
    const existing: ExistingHighlightAnchor[] = [{ id: "hl-selected-1", start: 10, end: 40, box: box(40, 36, 260, 52) }];
    const paired = pairPageMarks(extractPageStrokes([{ note, originYUnits: 0 }]), 28, existing);
    const hit = paired.find((m) => m.kind === "existing");
    expect(hit?.kind).toBe("existing");
    if (hit?.kind === "existing") expect(hit.highlightId).toBe("hl-selected-1");
    expect(paired.filter((m) => m.kind === "margin")).toHaveLength(0);
  });

  it("attaches a margin note linked by an arrow to an existing selected highlight", () => {
    const note = noteOf("arrow-hl", [
      toStroke(diag(240, 50, 510, 90)),
      toStroke(scribble(MARGIN_COLUMN + 80, 84)),
    ]);
    const existing: ExistingHighlightAnchor[] = [{ id: "hl-selected-2", start: 10, end: 40, box: box(40, 36, 250, 54) }];
    const strokes = extractPageStrokes([{ note, originYUnits: 0 }]);
    expect(strokes.some((s) => s.kind === "connector")).toBe(true);
    const paired = pairPageMarks(strokes, 28, existing);
    const hit = paired.find((m) => m.kind === "existing");
    expect(hit?.kind).toBe("existing");
    if (hit?.kind === "existing") {
      expect(hit.highlightId).toBe("hl-selected-2");
      expect(hit.handwriting).toHaveLength(1);
    }
    expect(paired.filter((m) => m.kind === "margin")).toHaveLength(0);
  });
});

describe("Ask AI highlight comment", () => {
  const base = {
    intent: "freeform" as const,
    bookTitle: "Stoner",
    bookAuthor: "John Williams",
    chapterTitle: "XII",
    selectedText: "Late one afternoon",
    surroundingText: "Late one afternoon in the early spring",
    question: "What does my note mean?",
  };

  it("includes the reader's highlight comment when provided", () => {
    const prompt = userPrompt({ ...base, note: "This guy's life has been a study of what not to do." });
    expect(prompt).toContain("Reader's note on this passage: This guy's life has been a study of what not to do.");
  });

  it("omits the reader's note cleanly when absent", () => {
    const prompt = userPrompt(base);
    expect(prompt).not.toContain("Reader's note on this passage");
    expect(userPrompt({ ...base, note: "   " })).not.toContain("Reader's note on this passage");
  });
});
