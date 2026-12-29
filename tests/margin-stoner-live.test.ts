import { describe, expect, it } from "vitest";
import { MARGIN_LAYOUT, type MarginInk } from "../shared/margins";
import { classifyStroke, extractPageStrokes, pairPageMarks, type ExistingHighlightAnchor, type TextWordBox } from "../shared/marginConvert";
import { decodeStroke } from "../shared/ink";
import fixture from "./fixtures/stoner-margin.json";

type Fx = { notes: Record<string, { id: string; strokes: { p: string; t: "pen" | "marker"; c: string }[] }>; pages: Record<string, { words: TextWordBox[]; lineHeight: number }> };
const fx = fixture as unknown as Fx;

const note = (short: string): MarginInk => ({
  id: fx.notes[short].id,
  bookId: "826c8a7832bc639b6144",
  spineIndex: 18,
  anchor: { start: 0, prefix: "" },
  strokes: fx.notes[short].strokes as MarginInk["strokes"],
  layout: MARGIN_LAYOUT,
  createdAt: 1,
  updatedAt: 1,
});

const box = (x0: number, y0: number, x1: number, y1: number) => ({ x0, y0, x1, y1, w: x1 - x0, h: y1 - y0, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 });

const CONCERN = "mhl-826c8a7832bc639b6144-18-1opw6fbodz178";
const SUDDENLY = "mhl-826c8a7832bc639b6144-18-npssic5thl8h";

describe("Rohit's real Stoner Margin Mode strokes", () => {
  it("classifies his retraced Pencil underlines (00:31) as underlines", () => {
    const origins: Record<string, number> = { my7wvl5p54tg: 251.5, my7wvni1o52s: 282.5, my7wvrpv6xsj: 345.5, my7wvtrxyq63: 395.5 };
    for (const short of Object.keys(origins)) {
      const placed = [{ note: note(short), originYUnits: origins[short] }];
      const strokes = extractPageStrokes(placed, fx.pages["5"].words, fx.pages["5"].lineHeight);
      expect(strokes.length).toBeGreaterThan(0);
      for (const s of strokes) expect(s.kind, short + ":" + s.strokeIndex).toBe("underline");
    }
  });

  it("still treats his real handwriting as handwriting, not underlines", () => {
    const shorts = ["my7wzx785oyl", "my7x0dlzjvc5", "my7x0y4g6q04", "my7pg2djwfnl", "my7ph8qjbmmy", "my7peyui5hvv"];
    for (const short of shorts) {
      if (!fx.notes[short]) continue;
      for (const st of fx.notes[short].strokes) {
        const pts = decodeStroke(st.p).map(([x, y]) => [x, y] as [number, number]);
        expect(classifyStroke(pts, "pen"), short).not.toBe("underline");
      }
    }
  });

  it("groups the five retraced underlines into one passage", () => {
    const origins: Record<string, number> = { my7wvl5p54tg: 251.5, my7wvni1o52s: 282.5, my7wvrpv6xsj: 345.5, my7wvtrxyq63: 395.5 };
    const placed = Object.keys(origins).map((s) => ({ note: note(s), originYUnits: origins[s] }));
    const strokes = extractPageStrokes(placed, fx.pages["5"].words, fx.pages["5"].lineHeight);
    expect(strokes.filter((s) => s.kind === "underline")).toHaveLength(5);
    const marks = pairPageMarks(strokes, fx.pages["5"].lineHeight);
    const groups = marks.filter((m) => m.kind === "underline");
    expect(groups).toHaveLength(1);
  });

  it("attaches the page-9 arrow + 'Until now' margin note to the existing concern highlight", () => {
    const placed = [
      { note: note("my7peqxrvjyj"), originYUnits: 939.5 },
      { note: note("my7peyui5hvv"), originYUnits: 939.5 },
    ];
    const strokes = extractPageStrokes(placed, fx.pages["8"].words, fx.pages["8"].lineHeight);
    const anchors: ExistingHighlightAnchor[] = [{ id: CONCERN, start: 13185, end: 13296, box: box(188, 940, 436, 958) }];
    const marks = pairPageMarks(strokes, fx.pages["8"].lineHeight, anchors);
    const hit = marks.find((m) => m.kind === "existing" && m.highlightId === CONCERN);
    expect(hit).toBeTruthy();
    expect(marks.filter((m) => m.kind === "margin")).toHaveLength(0);
  });

  it("attaches the page-10 margin note (starting between the lines) to the concern highlight, not the next paragraph", () => {
    const origins: Record<string, number> = {
      my7pemn3ph39: 12.5, my7pf5ykt3sx: 44.5, my7pfkcmkwet: 44.5, my7pfozhk2w6: 44.5, my7pfw4cpb9a: 44.5,
      my7pg2djwfnl: 44.5, my7pgcsog2cn: 44.5, my7pgprz2o5v: 251.5, my7ph8qjbmmy: 125.5, my7phjaodpqw: 220, my7phkuoomcz: 219.5,
    };
    const placed = Object.keys(origins).map((s) => ({ note: note(s), originYUnits: origins[s] }));
    const lh = fx.pages["9"].lineHeight;
    const strokes = extractPageStrokes(placed, fx.pages["9"].words, lh);
    expect(strokes.filter((s) => s.noteId.endsWith("my7pemn3ph39")).every((s) => s.kind === "underline")).toBe(true);
    const anchors: ExistingHighlightAnchor[] = [
      { id: CONCERN, start: 13185, end: 13296, box: box(0, 13, 434, 63) },
      { id: SUDDENLY, start: 13300, end: 13360, box: box(0, 94, 370, 144) },
    ];
    const marks = pairPageMarks(strokes, lh, anchors);
    const concern = marks.find((m) => m.kind === "existing" && m.highlightId === CONCERN);
    expect(concern?.kind).toBe("existing");
    if (concern?.kind === "existing") {
      const keys = concern.handwriting.flatMap((c) => c.strokes.map((s) => s.key));
      expect(keys.some((k) => k.includes("my7pg2djwfnl"))).toBe(true);
      expect(keys.some((k) => k.includes("my7pf5ykt3sx"))).toBe(true);
    }
    const suddenly = marks.find((m) => m.kind === "existing" && m.highlightId === SUDDENLY);
    expect(suddenly).toBeUndefined();
    expect(marks.filter((m) => m.kind === "margin")).toHaveLength(0);
  });
});
