import { describe, expect, it } from "vitest";
import { clampSize, frameCss, pickTheme, readingPrefs, reflows, resolveTheme, THEMES, THEME_ORDER, SIZE_MAX, SIZE_MIN } from "../src/reader/prefs";
import { dimOf } from "../src/display";

const hex = (value: string): number[] => {
  const m = value.match(/^#([0-9a-f]{6})$/i);
  if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
  const r = value.match(/rgba?\(([^)]+)\)/)!;
  return r[1].split(",").map(Number);
};
const lum = ([r, g, b]: number[]) => {
  const f = (c: number) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
const ratio = (a: number[], b: number[]) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const over = (top: number[], base: number[]) => { const alpha = top[3] ?? 1; return base.map((c, i) => top[i] * alpha + c * (1 - alpha)); };

describe("reading prefs", () => {
  it("clamps size to the wide range", () => {
    expect(clampSize(3)).toBe(SIZE_MIN);
    expect(clampSize(99)).toBe(SIZE_MAX);
    expect(clampSize(Number.NaN)).toBe(20);
    expect(clampSize(21.6)).toBe(22);
  });
  it("auto follows the system with separate day and night choices", () => {
    const base = { theme: "sepia" as const, auto: true, dayTheme: "sepia" as const, nightTheme: "grey" as const };
    expect(resolveTheme(base, false)).toBe("sepia");
    expect(resolveTheme(base, true)).toBe("grey");
    expect(resolveTheme({ theme: "light", auto: true }, true)).toBe("dark");
    expect(resolveTheme({ theme: "black", auto: false }, false)).toBe("black");
    expect(pickTheme({ ...base, fontSize: 20, view: "paged" } as never, "black").nightTheme).toBe("black");
  });
  it("a theme alone never reflows; type and layout do", () => {
    const a = readingPrefs({ theme: "light", fontSize: 20 } as never);
    expect(reflows(a, { ...a, theme: "black" })).toBe(false);
    for (const change of [{ fontSize: 21 }, { font: "literata" }, { spacing: "loose" }, { margins: "wide" }, { justify: true }, { hyphens: false }]) expect(reflows(a, { ...a, ...change } as never)).toBe(true);
    expect(frameCss(a)).toContain("hyphens");
  });
  it("every theme meets WCAG AA for text, muted text and highlighted text", () => {
    for (const id of THEME_ORDER) {
      const t = THEMES[id];
      const paper = hex(t.paper);
      expect(ratio(hex(t.read), paper), `${id} text`).toBeGreaterThanOrEqual(4.5);
      expect(ratio(hex(t.muted), paper), `${id} muted`).toBeGreaterThanOrEqual(4.5);
      expect(ratio(hex(t.muted), hex(t.panel)), `${id} muted/panel`).toBeGreaterThanOrEqual(4.5);
      expect(ratio(hex(t.read), over(hex(t.hl), paper)), `${id} highlight`).toBeGreaterThanOrEqual(4.5);
    }
  });
  it("brightness maps to an overlay that goes to 90% black and none at 100%", () => {
    expect(dimOf(100)).toBe(0);
    expect(dimOf(0)).toBeCloseTo(0.9);
    expect(dimOf(50)).toBeCloseTo(0.45);
  });
  it("dusk, ink and moon use the given colours; grain is off by default and does not reflow", () => {
    expect(THEMES.dusk.paper).toBe("#b2afa7");
    expect(THEMES.dusk.read).toBe("#26231f");
    expect(THEMES.ink.paper).toBe("#1d1d1b");
    expect(THEMES.ink.read).toBe("#aeada6");
    expect(THEMES.moon.paper).toBe("#22262b");
    expect(THEMES.moon.read).toBe("#cfcac1");
    const a = readingPrefs({ theme: "dusk", fontSize: 20 } as never);
    expect(a.grain).toBe(false);
    expect(reflows(a, { ...a, grain: true })).toBe(false);
    expect(frameCss({ ...a, grain: true })).toContain("background-image");
    expect(frameCss(a)).not.toContain("background-image");
    expect(pickTheme({ theme: "light", auto: true, fontSize: 20, view: "grid" } as never, "dusk").nightTheme).toBe("dusk");
  });
});
