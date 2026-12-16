import { describe, expect, it } from "vitest";
import { blockTags, blocksFromNotes, hasTimeToken, normalizeEditor, parseBlocks, planBlocks, serializeBlocks } from "../shared/videoBlocks";

const stamp = (s: number) => { const m = Math.floor(s / 60); return m + ":" + String(Math.floor(s % 60)).padStart(2, "0"); };

describe("video writing space blocks", () => {
  it("every hyphen line starts a new block; the hyphen is dropped from the text", () => {
    expect(parseBlocks("- one\n- two\n-three")).toEqual(["one", "two", "three"]);
    expect(parseBlocks("• one\n• two")).toEqual(["one", "two"]);
  });
  it("a line without a hyphen continues the block above (multi-line blocks)", () => {
    expect(parseBlocks("- first line\nsecond line\nthird\n- next block")).toEqual(["first line\nsecond line\nthird", "next block"]);
  });
  it("text before any hyphen becomes a block too, so migrated notes lose nothing", () => {
    expect(parseBlocks("old note\nmore\n- later")).toEqual(["old note\nmore", "later"]);
    expect(blocksFromNotes(["Watch this on Sunday", "- a\n- b"])).toEqual(["Watch this on Sunday", "a", "b"]);
  });
  it("an empty page is one empty block, shown as the first bullet", () => {
    expect(parseBlocks("")).toEqual([""]);
    expect(parseBlocks("- ")).toEqual([""]);
    expect(serializeBlocks([])).toBe("- ");
    expect(serializeBlocks(["a\nb", "c"])).toBe("- a\nb\n- c");
    expect(parseBlocks(serializeBlocks(["a\nb", "c"]))).toEqual(["a\nb", "c"]);
  });
  it("hashtags belong to the block they are written in", () => {
    const blocks = parseBlocks("- idea #models\ncontinues #thinking\n- plain\n- other #Models");
    expect(blocks.map(blockTags)).toEqual([["models", "thinking"], [], ["models"]]);
  });
  it("the /time token is recognised and replaced with the timestamp at the caret", () => {
    expect(hasTimeToken("- see /time here")).toBe(true);
    expect(hasTimeToken("- see /timer")).toBe(false);
    const value = "- see /time here";
    const out = normalizeEditor(value, value.length, 754, stamp);
    expect(out.text).toBe("• see 12:34 here");
    expect(out.caret).toBe(out.text.length);
  });
  it("typing a hyphen at a line start shows a bullet", () => {
    expect(normalizeEditor("- a\n-b\nx - y", 3, 0, stamp).text).toBe("• a\n•b\nx - y");
  });
  it("plans vault updates: unchanged blocks keep ids, edits reuse, removed blocks are deleted, no duplicates", () => {
    const existing = [{ id: "1", text: "a" }, { id: "2", text: "b" }, { id: "3", text: "c" }];
    expect(planBlocks(existing, ["c", "a"])).toEqual({ keep: [{ id: "3", text: "c", index: 0, changed: false }, { id: "1", text: "a", index: 1, changed: false }], create: [], remove: ["2"] });
    expect(planBlocks(existing, ["a", "b edited", "c", "d"])).toEqual({ keep: [{ id: "1", text: "a", index: 0, changed: false }, { id: "3", text: "c", index: 2, changed: false }, { id: "2", text: "b edited", index: 1, changed: true }], create: [{ text: "d", index: 3 }], remove: [] });
    expect(planBlocks(existing, [""])).toEqual({ keep: [], create: [], remove: ["1", "2", "3"] });
  });
});
