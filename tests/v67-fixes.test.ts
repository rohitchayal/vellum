import { describe, expect, it, vi } from "vitest";
import { detectIPad } from "../shared/device";
import { navFor } from "../src/shell/Nav";
import { loadFrameDocument } from "../src/reader/engine";
import { isEpub } from "../server/books";
import { looksLikeSharedFilename } from "../server/capture";
import { tagPageFileName, tagPageMarkdown, type PageEntry, type TagExportItem } from "../shared/tagPages";

describe("Item 1: loadFrameDocument never stalls on OPENING", () => {
  it("attaches onload BEFORE assigning srcdoc so synchronous loads resolve immediately", async () => {
    let onloadFn: (() => void) | null = null;
    const fakeFrame = {
      get onload() { return onloadFn; },
      set onload(fn: (() => void) | null) { onloadFn = fn; },
      set srcdoc(_html: string) {
        // Simulate a browser firing onload immediately when srcdoc is set
        onloadFn?.();
      },
      contentDocument: null,
    } as unknown as HTMLIFrameElement;

    // Stub minimal window timers in node environment
    if (typeof window === "undefined") {
      vi.stubGlobal("window", { setTimeout, clearTimeout, setInterval, clearInterval });
    }
    const res = await loadFrameDocument(fakeFrame, "<html></html>", { timeoutMs: 200 });
    expect(res).toBe("load");
    vi.unstubAllGlobals();
  });

  it("falls back after timeout when iframe.onload never fires (e.g. hung external image)", async () => {
    const fakeFrame = {
      onload: null as (() => void) | null,
      srcdoc: "",
      contentDocument: null,
    } as unknown as HTMLIFrameElement;
    if (typeof window === "undefined") {
      vi.stubGlobal("window", { setTimeout, clearTimeout, setInterval, clearInterval });
    }
    const res = await loadFrameDocument(fakeFrame, "<html></html>", { timeoutMs: 40 });
    expect(res).toBe("timeout");
    vi.unstubAllGlobals();
  });

  it("resolves as stale when superseded by a newer chapter switch", async () => {
    let stale = false;
    const fakeFrame = {
      onload: null as (() => void) | null,
      srcdoc: "",
      contentDocument: null,
    } as unknown as HTMLIFrameElement;
    if (typeof window === "undefined") {
      vi.stubGlobal("window", { setTimeout, clearTimeout, setInterval, clearInterval });
    }
    const p = loadFrameDocument(fakeFrame, "<html></html>", { timeoutMs: 500, isStale: () => stale });
    stale = true;
    const res = await p;
    expect(res).toBe("stale");
    vi.unstubAllGlobals();
  });
});

describe("Item 2: iPad detection & slim rail enforcement", () => {
  const macUa = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15";
  const iphoneUa = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1";

  it("detects iPad in desktop UA mode, with Magic Keyboard (pointer: fine + any-pointer: coarse), and standalone PWA", () => {
    expect(detectIPad({ userAgent: macUa, platform: "MacIntel", maxTouchPoints: 5, coarse: true })).toBe(true);
    // Magic Keyboard / trackpad attached: primary pointer is fine, any-pointer is coarse
    expect(detectIPad({ userAgent: macUa, platform: "MacIntel", maxTouchPoints: 5, coarse: false, anyCoarse: true })).toBe(true);
    // Even if maxTouchPoints drops to 1 or 0 with anyCoarse/hasTouch/standalone
    expect(detectIPad({ userAgent: macUa, platform: "MacIntel", maxTouchPoints: 1, coarse: false })).toBe(true);
    expect(detectIPad({ userAgent: macUa, platform: "MacIntel", maxTouchPoints: 0, coarse: false, anyCoarse: true })).toBe(true);
    expect(detectIPad({ userAgent: macUa, platform: "MacIntel", maxTouchPoints: 0, coarse: false, hasTouch: true })).toBe(true);
    expect(detectIPad({ userAgent: macUa, platform: "MacIntel", maxTouchPoints: 0, coarse: false, standalone: true })).toBe(true);
  });

  it("always chooses slim rail on iPad in portrait and landscape, and never on Mac desktop or iPhone", () => {
    // iPad portrait (744, 820) & landscape (1024, 1180, 1366) -> always "rail", never "sidebar"
    expect(navFor(744, true)).toBe("rail");
    expect(navFor(820, true)).toBe("rail");
    expect(navFor(1024, true)).toBe("rail");
    expect(navFor(1180, true)).toBe("rail");
    expect(navFor(1366, true)).toBe("rail");
    // Narrow Split View -> null (phone tab bar)
    expect(navFor(500, true)).toBe(null);

    // Real Mac desktop -> not iPad (gets laptop sidebar)
    expect(detectIPad({ userAgent: macUa, platform: "MacIntel", maxTouchPoints: 0, coarse: false, anyCoarse: false, hasTouch: false, standalone: false })).toBe(false);
    expect(navFor(1440, false)).toBe(null);

    // iPhone -> not iPad (gets bottom tab bar)
    expect(detectIPad({ userAgent: iphoneUa, platform: "iPhone", maxTouchPoints: 5, coarse: true, anyCoarse: true, hasTouch: true })).toBe(false);
    expect(navFor(390, false)).toBe(null);
  });
});

describe("Item 3: EPUB share detection", () => {
  it("detects EPUB zips even when META-INF/container.xml precedes mimetype and name/mime are generic", () => {
    const header = new Uint8Array([0x50, 0x4b, 0x03, 0x04, ...new Array(26).fill(0)]);
    const body = new TextEncoder().encode("__MACOSX/._book META-INF/container.xml OEBPS/content.opf");
    const zip = new Uint8Array(header.length + body.length);
    zip.set(header, 0);
    zip.set(body, header.length);
    expect(isEpub(zip, "file", "application/octet-stream")).toBe(true);

    // Non-EPUB zip (e.g. docx) is not treated as an EPUB
    const docxBody = new TextEncoder().encode("[Content_Types].xml word/document.xml");
    const docx = new Uint8Array(header.length + docxBody.length);
    docx.set(header, 0);
    docx.set(docxBody, header.length);
    expect(isEpub(docx, "file", "application/octet-stream")).toBe(false);
  });

  it("identifies shared filenames including file:// paths without flagging normal sentences", () => {
    expect(looksLikeSharedFilename("Poor Charlies Almanack.epub")).toBe(true);
    expect(looksLikeSharedFilename("file:///private/var/mobile/Book.epub")).toBe(true);
    expect(looksLikeSharedFilename("ThinkingInSystems")).toBe(true);
    expect(looksLikeSharedFilename("Remember to check incentives first.")).toBe(false);
  });
});

describe("Item 4: single #hashtag page Markdown export", () => {
  it("exports page notes, linked cards, and visible unlinked matches while excluding other tags & dismissed cards", () => {
    const byId = new Map<string, TagExportItem>([
      ["linked-1", {
        id: "linked-1",
        bookId: "b1",
        text: "Show me the incentive and I will show you the outcome.",
        note: "Core mental model #ideas",
        sourceTitle: "Poor Charlie's Almanack",
        sourceAuthor: "Charles T. Munger",
        chapterTitle: "Chapter 4",
      }],
      ["unlinked-1", {
        id: "unlinked-1",
        bookId: "b1",
        text: "Good ideas compound when written down clearly.",
        note: "Revisit this next week",
        sourceTitle: "Poor Charlie's Almanack",
        sourceAuthor: "Charles T. Munger",
      }],
      ["dismissed-1", {
        id: "dismissed-1",
        bookId: "b1",
        text: "Dismissed passage should never appear.",
      }],
      ["other-tag-1", {
        id: "other-tag-1",
        bookId: "b2",
        text: "Belongs only to #focus, not #ideas.",
        note: "#focus",
      }],
    ]);
    const titles = new Map([["b1", "Poor Charlie's Almanack"], ["b2", "Deep Work"]]);
    const entries: PageEntry[] = [
      { t: "b", id: "b-1", text: "My synthesis on how strong ideas form." },
      { t: "n", id: "linked-1" },
    ];
    const md = tagPageMarkdown({
      name: "ideas",
      entries,
      unlinkedIds: ["unlinked-1"], // dismissed-1 already excluded by page view
      byId,
      titles,
    });

    expect(tagPageFileName("Mental Models")).toBe("mental-models.md");
    expect(md).toContain("# #ideas");
    expect(md).toContain("My synthesis on how strong ideas form.");
    expect(md).toContain("> Show me the incentive and I will show you the outcome.");
    expect(md).toContain("— Poor Charlie's Almanack · Charles T. Munger · Chapter 4");
    expect(md).toContain("Core mental model #ideas");
    expect(md).toContain("## Unlinked");
    expect(md).toContain("> Good ideas compound when written down clearly.");
    expect(md).toContain("Revisit this next week");
    expect(md).not.toContain("Dismissed passage should never appear.");
    expect(md).not.toContain("Belongs only to #focus");
  });
});
