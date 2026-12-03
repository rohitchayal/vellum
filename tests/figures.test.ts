import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeStroke } from "../shared/ink";
import { boxHeight, compositeSvg, distanceTo, figureId, FIG_W, shortHash, strokesMarkup, type FigureStroke } from "../shared/figures";
import { ID_NAME } from "../shared/sync";
import { Store } from "../server/store";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const stroke = (points: [number, number][], t: FigureStroke["t"] = "pen", c: FigureStroke["c"] = "ink"): FigureStroke => ({ p: encodeStroke(points.map(([x, y]) => [x, y, 0.5])), t, c });

describe("ink on figures", () => {
  it("names a figure the same way everywhere, within the record-id alphabet", () => {
    const id = figureId("49ccdfc44f25cbdf2f38", 3, "OEBPS/Images/fig one (2).png", 1);
    expect(id).toBe(figureId("49ccdfc44f25cbdf2f38", 3, "OEBPS/Images/fig one (2).png", 1));
    expect(ID_NAME.test(id)).toBe(true);
    expect(id).not.toBe(figureId("49ccdfc44f25cbdf2f38", 3, "OEBPS/Images/fig two.png", 1));
    expect(shortHash("a")).toMatch(/^[0-9a-z]+$/);
  });

  it("keeps strokes relative to the picture (1000 across, height from the aspect ratio)", () => {
    expect(boxHeight(1200, 560)).toBe(467);
    expect(boxHeight(0, 0)).toBe(FIG_W);
    const svg = compositeSvg("data:image/png;base64,AAAA", 1200, 560, [stroke([[10, 10], [500, 200]]), stroke([[0, 0], [100, 0]], "marker")]);
    expect(svg).toContain('width="1200" height="560" viewBox="0 0 1000 467"');
    expect(svg).toContain('href="data:image/png;base64,AAAA"');
    expect((svg.match(/<path /g) || []).length).toBe(2);
    expect(strokesMarkup([stroke([[0, 0], [10, 10]], "pen", "red")])).toContain('stroke="#c2412d"');
  });

  it("finds the stroke under the eraser", () => {
    const s = stroke([[0, 0], [100, 0]]);
    expect(distanceTo(s, 50, 3)).toBeCloseTo(3, 0);
    expect(distanceTo(s, 150, 0)).toBeCloseTo(50, 0);
  });

  it("the server keeps figure-ink records, counts them, and drops them with their book", () => {
    const dir = mkdtempSync(join(tmpdir(), "vellum-fig-"));
    dirs.push(dir);
    const s = new Store(dir);
    const id = figureId("b1", 0, "OEBPS/images/a.png", 0);
    expect(s.apply([{ kind: "book", id: "b1", f: { title: ["T", 1] } }, { kind: "figure-ink", id, f: { bookId: ["b1", 2], strokes: [[stroke([[1, 1], [2, 2]])], 2], w: [100, 2], h: [50, 2] } }])).toBe(2);
    expect(s.counts().figureInk).toBe(1);
    expect(s.pull(0).records.some((row) => row.kind === "figure-ink" && row.id === id)).toBe(true);
    expect(s.purgeBook("b1").records).toBe(2);
    expect(s.counts().figureInk).toBe(0);
    s.close();
  });
});
