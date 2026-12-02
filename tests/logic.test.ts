import { strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { chipsFor, wordCount } from "../shared/chips";
import { bookFraction, pageCount, pageForOffset } from "../shared/pages";
import { clip, userPrompt } from "../shared/prompts";
import { candidates, stem } from "../src/dict/lookup";
import { bookGeometry, chunkPiles, pileGeometry } from "../src/spine/layout";
import { dressPile, knownLook, knownPose, knownType, SWATCHES } from "../src/spine/palette";
import { spineTitle, surname } from "../src/spine/render";
import { clothColor } from "../src/spine/color";
import { displayAuthor, parseEpubBytes, toPlain } from "../src/formats/epub/parse";
import { makeEpub } from "./fixture";

describe("epub", () => {
  it("reads a public-domain style book", () => {
    const { book } = parseEpubBytes(makeEpub());
    expect(book.title).toBe("Pride and Prejudice");
    expect(book.author).toBe("Jane Austen");
    expect(book.spine).toHaveLength(3);
    expect(book.spine[0].title).toBe("Chapter 1");
    expect(book.toc[1].spineIndex).toBe(1);
    expect(book.wordCount).toBeGreaterThan(20);
    expect(book.cover?.mime).toBe("image/png");
    const chapter = new TextDecoder().decode(parseEpubBytes(makeEpub()).files.get("oebps/ch1.xhtml")!);
    expect(toPlain(chapter)).toContain("truth universally acknowledged");
  });

  it("rejects a locked book", () => {
    const bytes = makeEpub();
    const files = unzipSync(bytes);
    files["META-INF/encryption.xml"] = strToU8("<encryption/>");
    expect(() => parseEpubBytes(zipSync(files))).toThrow(/locked/);
  });
});

describe("reader math", () => {
  it("counts pages from column width", () => {
    expect(pageCount(0, 0, 28)).toBe(1);
    expect(pageCount(640, 300, 20)).toBe(2);
  });

  it("keeps a character offset inside the chapter", () => {
    expect(pageForOffset(0, 1000, 10)).toBe(0);
    expect(pageForOffset(500, 1000, 10)).toBe(5);
    expect(pageForOffset(5000, 1000, 10)).toBe(9);
    expect(bookFraction(1000, 500, 100, 2000)).toBeCloseTo(0.55);
  });
});

describe("companion", () => {
  it("offers word chips or passage chips", () => {
    expect(wordCount("acknowledged")).toBe(1);
    expect(chipsFor("acknowledged").map((chip) => chip.label)).toEqual(["Meaning", "Synonyms"]);
    expect(chipsFor("a truth universally acknowledged").map((chip) => chip.id)).toContain("author-intent");
  });

  it("builds a grounded prompt", () => {
    const prompt = userPrompt({
      intent: "author-intent",
      bookTitle: "Pride and Prejudice",
      bookAuthor: "Jane Austen",
      chapterTitle: "Chapter 1",
      selectedText: "truth universally acknowledged",
      surroundingText: "It is a truth universally acknowledged, that a single man",
    });
    expect(prompt).toContain("Pride and Prejudice");
    expect(prompt).toContain("Jane Austen");
    expect(prompt).toContain("truth universally acknowledged");
    expect(clip("a".repeat(20), 10).endsWith("…")).toBe(true);
  });
});

describe("dictionary and spines", () => {
  it("stems inflections", () => {
    expect(candidates("acknowledged")).toContain("acknowledge");
    expect(candidates("neighbourhood")).toContain("neighborhood");
    expect(candidates("horses")).toContain("horse");
    expect(candidates("walking")).toContain("walk");
  });

  it("places every book in a casually messy pile that stays inside its column", () => {
    const piles = chunkPiles([1, 2, 3, 4, 5, 6, 7], 6);
    expect(piles).toHaveLength(2);
    for (const pw of [180, 380]) {
      for (let i = 0; i < 200; i++) {
        const g = bookGeometry(`book-${i}`, 20000 + i * 900, i % 6, pw);
        expect(Math.abs(g.tilt)).toBeLessThanOrEqual(4.6);
        expect(g.w).toBeLessThanOrEqual(pw);
        expect(g.w).toBeGreaterThan(pw * 0.62);
        expect(g.h / g.w).toBeGreaterThan(0.16);
        expect(g.h / g.w).toBeLessThan(0.36);
        expect(g.w / 2 + Math.abs(g.shift) + g.ex).toBeLessThan(pw * 0.72);
        expect(["ink", "deboss", "foil"]).toContain(g.finish);
      }
      const ratios = Array.from({ length: 80 }, (_, i) => {
        const g = bookGeometry(`mix-${pw}-${i}`, 8000 + i * 1100, i % 6, pw);
        return g.h / g.w;
      });
      const widths = Array.from({ length: 80 }, (_, i) => bookGeometry(`mix-${pw}-${i}`, 8000 + i * 1100, i % 6, pw).w);
      expect(Math.max(...ratios) - Math.min(...ratios)).toBeGreaterThan(0.04);
      expect(Math.max(...widths) - Math.min(...widths)).toBeGreaterThan(pw * 0.16);
      const shifts = Array.from({ length: 80 }, (_, i) => Math.abs(bookGeometry(`mix-${pw}-${i}`, 8000 + i * 1100, i % 6, pw).shift));
      expect(Math.max(...shifts)).toBeGreaterThan(pw * 0.05);
    }
  });

  it("puts two piles side by side on a phone", () => {
    const phone = pileGeometry(358, 2); // iPhone 14 width minus 16px side padding
    expect(phone.cols).toBe(2);
    expect(phone.pw * 2 + phone.gap).toBeLessThanOrEqual(358);
    expect(phone.pw).toBeGreaterThanOrEqual(160);
    expect(pileGeometry(1368, 2).pw).toBe(400);
  });

  it("dresses the mockup titles in their approved colours", () => {
    expect(knownLook("Atomic Habits")?.color).toBe("#e05314");
    expect(knownLook("Pride and Prejudice")?.color).toBe("#c4292e");
    expect(knownLook("Piranesi")?.material).toBe("marble");
    expect(knownType("Atomic Habits")?.font).toBe(0);
    expect(knownType("Frankenstein")?.font).toBe(5);
    expect(knownPose("Piranesi")?.tilt).toBeGreaterThan(2);
    expect(knownPose("Atomic Habits")?.shift).toBeGreaterThan(0);
    const dress = dressPile([
      { id: "1", color: "#000", title: "Atomic Habits" },
      { id: "2", color: "#000", title: "Piranesi" },
    ]);
    expect(dress[0].color).toBe("#e05314");
    expect(dress[1].material).toBe("marble");
  });

  it("dresses every pile in clearly different colours", () => {
    for (let n = 0; n < 60; n++) {
      const books = Array.from({ length: 6 }, (_, i) => ({ id: `p${n}-${i}`, color: "#8a3030", coverMime: "image/png" }));
      const dress = dressPile(books);
      expect(new Set(dress.map((d) => d.swatch)).size).toBe(6);
      for (const d of dress) expect(SWATCHES[d.swatch].materials).toContain(d.material);
    }
  });

  it("sets the main title on the spine and the surname at the tail", () => {
    expect(spineTitle("Frankenstein; Or, The Modern Prometheus")).toBe("Frankenstein");
    expect(spineTitle("Moby Dick; Or, The Whale")).toBe("Moby Dick");
    expect(spineTitle("Sapiens: A Brief History of Humankind")).toBe("Sapiens");
    expect(spineTitle("Thinking, Fast and Slow")).toBe("Thinking, Fast and Slow");
    expect(surname("Mary Wollstonecraft Shelley")).toBe("SHELLEY");
  });

  it("turns a cover sample into cloth", () => {
    const cloth = clothColor(180, 40, 40);
    expect(cloth.color.startsWith("#")).toBe(true);
    expect(cloth.ink).toBe("#f4efe6");
  });

  it("displays inverted author names", () => {
    expect(displayAuthor("Austen, Jane")).toBe("Jane Austen");
  });
});
