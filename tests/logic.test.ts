import { strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { chipsFor, wordCount } from "../shared/chips";
import { bookFraction, pageCount, pageForOffset } from "../shared/pages";
import { clip, userPrompt } from "../shared/prompts";
import { candidates, stem } from "../src/dict/lookup";
import { chunkPiles, placement } from "../src/spine/layout";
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
    expect(chipsFor("acknowledged").map((chip) => chip.label)).toEqual(["Meaning", "Use in a sentence", "Synonyms"]);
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
  });

  it("places every book with a readable tilt", () => {
    const piles = chunkPiles([1, 2, 3, 4, 5, 6, 7], 6);
    expect(piles).toHaveLength(2);
    const place = placement("abc", 80000, 1);
    expect(Math.abs(place.tilt)).toBeLessThanOrEqual(5.2);
    expect(["ink", "deboss", "foil"]).toContain(place.finish);
    expect(place.thick).toBeGreaterThan(40);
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
