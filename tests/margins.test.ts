import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeStroke } from "../shared/ink";
import { MARGIN_COLUMN, findAnchor, marginColour, marginGeometry, marginId, marginMarkup, strokesNear, type MarginStroke } from "../shared/margins";
import { marginPrefs, readingPrefs, reflows, frameCss } from "../src/reader/prefs";
import { ID_NAME } from "../shared/sync";
import { Store } from "../server/store";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const stroke = (points: [number, number][], t: MarginStroke["t"] = "pen", c: MarginStroke["c"] = "ink"): MarginStroke => ({ p: encodeStroke(points.map(([x, y]) => [x, y, 0.5])), t, c });

describe("margin mode", () => {
  it("lays the text out in margin units: the same column in units on every screen, wide margins on a tablet", () => {
    const ipad = marginGeometry(744);
    expect(ipad.side).toBeGreaterThanOrEqual(148);
    expect(ipad.column / ipad.scale).toBeCloseTo(MARGIN_COLUMN, -1);
    const phone = marginGeometry(390);
    expect(phone.side).toBeGreaterThanOrEqual(24);
    expect(phone.scale).toBeLessThan(1);
    const laptop = marginGeometry(1280);
    expect(laptop.scale).toBe(1.25);
    expect(laptop.side).toBeGreaterThan(300);
  });

  it("locks the layout (size, font, spacing) but keeps the theme; turning it on or off reflows", () => {
    const base = readingPrefs({ theme: "sepia", fontSize: 26, view: "grid", font: "atkinson", spacing: "loose", justify: true });
    const locked = marginPrefs(base);
    expect(locked).toMatchObject({ theme: "sepia", fontSize: 18, font: "newsreader", spacing: "normal", justify: false, margin: true });
    expect(reflows(base, locked)).toBe(true);
    expect(reflows(locked, { ...locked, theme: "dark" })).toBe(false);
    expect(frameCss(locked)).toContain("calc(var(--mu, 1) * 18px)");
    expect(frameCss(base)).not.toContain("--mu");
  });

  it("names notes within the record-id alphabet, one per note", () => {
    const a = marginId("49ccdfc44f25cbdf2f38", 7, 1764800000000);
    const b = marginId("49ccdfc44f25cbdf2f38", 7, 1764800000000);
    expect(ID_NAME.test(a)).toBe(true);
    expect(a).toMatch(/\.m7\./);
    expect(a).not.toBe(b);
  });

  it("re-finds the anchor line by its text when the offset no longer matches (another edition)", () => {
    const text = "It is a truth universally acknowledged, that a single man in possession of a good fortune";
    const at = text.indexOf("a single man");
    expect(findAnchor(text, at, "a single man in")).toBe(at);
    expect(findAnchor("Preface. " + text, at, "a single man in")).toBe(at + 9);
    expect(findAnchor(text, at, "not in this text")).toBe(at);
  });

  it("draws strokes in units with their colours; ink follows the text colour on a dark page; the eraser finds strokes", () => {
    const strokes = [stroke([[-120, 4], [-60, 10]]), stroke([[10, 2], [200, 2]], "marker"), stroke([[0, 0], [5, 5]], "pen", "red")];
    const svg = marginMarkup(strokes);
    expect((svg.match(/<path /g) || []).length).toBe(3);
    expect(svg).toContain('stroke="#f2c94c"');
    expect(svg).toContain('stroke="#c2412d"');
    expect(marginColour({ t: "pen", c: "ink" }, "#e3ddd2")).toBe("#e3ddd2");
    expect(marginColour({ t: "pen", c: "blue" })).toBe("#2c5f9e");
    expect(marginColour({ t: "pen", c: "blue" }, "#e3ddd2")).toBe("#8db4ec");
    expect(strokesNear(strokes, -90, 9, 6)).toEqual([0]);
    expect(strokesNear(strokes, 100, 40, 6)).toEqual([]);
  });

  it("the server keeps margin-ink records, counts them, and drops them with their book", () => {
    const dir = mkdtempSync(join(tmpdir(), "vellum-margin-"));
    dirs.push(dir);
    const s = new Store(dir);
    const id = marginId("b1", 2);
    expect(s.apply([{ kind: "book", id: "b1", f: { title: ["T", 1] } }, { kind: "margin-ink", id, f: { bookId: ["b1", 2], spineIndex: [2, 2], anchor: [{ start: 40, prefix: "a single man" }, 2], strokes: [[stroke([[-50, 0], [-20, 8]])], 2], layout: ["m1", 2] } }])).toBe(2);
    expect(s.counts().marginInk).toBe(1);
    expect(s.pull(0).records.some((row) => row.kind === "margin-ink" && row.id === id)).toBe(true);
    expect(s.purgeBook("b1").records).toBe(2);
    expect(s.counts().marginInk).toBe(0);
    s.close();
  });
});
