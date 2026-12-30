import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { ipadPopupPanel } from "../src/reader/popupPanel";

const base = { ipad: true, saved: true, mode: "open" as const, noteOpen: false, answer: false };

describe("iPad reader panels", () => {
  it("separates the menu, note card, Ask and newly saved highlight", () => {
    expect(ipadPopupPanel({ ...base, mode: "menu" })).toBe("menu");
    expect(ipadPopupPanel({ ...base, noteOpen: true })).toBe("note");
    expect(ipadPopupPanel({ ...base, mode: "ask" })).toBe("ask");
    expect(ipadPopupPanel({ ...base, answer: true })).toBe("ask");
    expect(ipadPopupPanel(base)).toBe("saved");
  });
  it("keeps new selections and their answers distinct", () => {
    expect(ipadPopupPanel({ ...base, saved: false })).toBe("selection");
    expect(ipadPopupPanel({ ...base, saved: false, answer: true })).toBe("ask");
  });
  it("does not use iPad panels on iPhone or desktop", () => {
    for (const mode of ["menu", "open", "ask"] as const)
      expect(ipadPopupPanel({ ...base, ipad: false, mode })).toBe("other");
  });
  it("uses a solid background for reader popovers", () => {
    const css = readFileSync("src/app.css", "utf8");
    const rule = css.match(/\.pop:not\(\.menu\):not\(\.note-sheet\)\s*\{([^}]*)\}/)?.[1];
    expect(rule).toMatch(/background:\s*var\(--card\);/);
  });
});
