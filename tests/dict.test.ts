import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { candidates, lookup, synonymsFor } from "../src/dict/lookup";

beforeAll(() => {
  globalThis.fetch = (async (url: string) => {
    const file = String(url).replace(/^\//, "public/");
    try { return new Response(readFileSync(file, "utf8"), { status: 200 }); } catch { return new Response("", { status: 404 }); }
  }) as typeof fetch;
});

describe("offline dictionary", () => {
  it("finds words across all letters, including ones missing before", async () => {
    for (const word of ["book", "child", "discharge", "meaning", "small", "time", "valve"]) expect((await lookup(word))?.d, word).toBeTruthy();
  });
  it("falls back to the base form of inflected words", async () => {
    for (const [word, base] of [["discharged", "discharge"], ["valves", "valve"], ["running", "run"], ["happily", "happy"], ["recognized", "recognize"], ["recognised", "recognise"], ["bigger", "big"]]) {
      const hit = await lookup(word);
      expect(hit?.d, word).toBeTruthy();
      expect(candidates(word), word).toContain(base);
    }
  });
  it("returns synonyms", async () => {
    expect((await synonymsFor("happy")).length).toBeGreaterThan(0);
    expect((await synonymsFor("bigger")).length).toBeGreaterThan(0);
  });
  it("returns nothing for a made-up word", async () => {
    expect(await lookup("zorbleflux")).toBeNull();
  });
});
