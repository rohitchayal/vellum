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
  it("opens the full note card immediately on iPad and iPhone without adding a small comment prompt", () => {
    const reader = readFileSync("src/reader/ReaderPage.tsx", "utf8");
    const start = reader.indexOf("async function saveToVault()");
    const save = reader.slice(start, reader.indexOf("// Track text selection inside any Ask", start));
    expect(save.match(/setNoteOpen\(true\)/g)?.length).toBe(2);
    expect(save).not.toContain("setNoteOpen(false)");
    expect(reader).not.toContain('data-testid="add-comment"');
    expect(reader).toContain('ipadPanel !== "saved"');
  });
  it("uses a solid background for reader popovers", () => {
    const css = readFileSync("src/app.css", "utf8");
    const rule = css.match(/\.pop:not\(\.menu\):not\(\.note-sheet\)\s*\{([^}]*)\}/)?.[1];
    expect(rule).toMatch(/background:\s*var\(--card\);/);
  });
});
