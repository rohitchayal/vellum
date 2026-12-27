import { describe, expect, it } from "vitest";
import { newPage, renamePageRecords, renameTagInNote, renameTagInText, pageId } from "../shared/tagPages";

describe("renaming a tag in text", () => {
  it("rewrites #old and [[old]] exactly", () => {
    expect(renameTagInText("read #idea today", "idea", "ideas")).toBe("read #ideas today");
    expect(renameTagInText("see [[idea]] and [[ Idea ]]", "idea", "ideas")).toBe("see [[ideas]] and [[ideas]]");
  });
  it("does not touch longer tags that start with the old name", () => {
    expect(renameTagInText("#idea #ideas #ideal #idea-x", "idea", "insight")).toBe("#insight #ideas #ideal #idea-x");
    expect(renameTagInText("[[ideas]] [[ideal]]", "idea", "insight")).toBe("[[ideas]] [[ideal]]");
  });
  it("is case-insensitive and matches dash/space variants of the same page", () => {
    expect(renameTagInText("#Idea #IDEA [[IDEA]]", "idea", "ideas")).toBe("#ideas #ideas [[ideas]]");
    expect(renameTagInText("#mental_models [[Mental Models]]", "mental-models", "models")).toBe("#models [[models]]");
  });
  it("keeps punctuation and rewrites every occurrence", () => {
    expect(renameTagInText("see #idea, #idea. \n#idea", "idea", "ideas")).toBe("see #ideas, #ideas. \n#ideas");
  });
  it("does not treat a # inside a word as a tag", () => {
    expect(renameTagInText("a#idea", "idea", "ideas")).toBe("a#idea");
  });
  it("rewrites note fields, handwriting, transcripts and the old tags field", () => {
    const patch = renameTagInNote({ text: "idea #idea", note: "x #ideas", ink: { text: "[[idea]]" }, tags: ["idea", "ideas"] }, "idea", "insights");
    expect(patch).toEqual({ text: "idea #insights", ink: { text: "[[insights]]" }, tags: ["insights", "ideas"] });
    expect(renameTagInNote({ note: "nothing here" }, "idea", "insights")).toBeNull();
  });
});

describe("renaming a tag page record", () => {
  it("moves the page to the new id and leaves a tombstone for the old one", () => {
    const old = { ...newPage("idea"), body: [{ t: "b" as const, id: "b1", text: "about #idea and [[idea]]" }] };
    const result = renamePageRecords(old, undefined, "idea", "insights", 50);
    expect(result.merged).toBe(false);
    expect(result.next.id).toBe(pageId("insights"));
    expect(result.next.name).toBe("insights");
    expect(result.next.body).toEqual([{ t: "b", id: "b1", text: "about #insights and [[insights]]" }]);
    expect(result.tombstone).toMatchObject({ id: pageId("idea"), deleted: true });
  });
  it("merges into an existing page without losing writing, order or dismissed notes", () => {
    const old = { ...newPage("idea"), body: [{ t: "b" as const, id: "b1", text: "old writing #idea" }, { t: "n" as const, id: "h1" }], hidden: ["h9"], dismissed: ["d1"] };
    const target = { ...newPage("ideas"), body: [{ t: "b" as const, id: "b2", text: "ideas writing" }], dismissed: ["d2"] };
    const result = renamePageRecords(old, target, "idea", "ideas", 60);
    expect(result.merged).toBe(true);
    expect(result.next.id).toBe(pageId("ideas"));
    expect(result.next.body).toEqual([{ t: "b", id: "b2", text: "ideas writing" }, { t: "b", id: "b1", text: "old writing #ideas" }, { t: "n", id: "h1" }]);
    expect(result.next.hidden).toEqual(["h9"]);
    expect(result.next.dismissed).toEqual(["d2", "d1"]);
    expect(result.tombstone).toMatchObject({ id: pageId("idea"), deleted: true });
  });
  it("treats a deleted target page as absent", () => {
    const old = { ...newPage("idea"), body: [{ t: "b" as const, id: "b1", text: "mine" }] };
    const target = { ...newPage("ideas"), deleted: true, body: [{ t: "b" as const, id: "gone", text: "gone" }] };
    const result = renamePageRecords(old, target, "idea", "ideas", 70);
    expect(result.merged).toBe(false);
    expect(result.next.deleted).toBeUndefined();
    expect(result.next.body).toEqual([{ t: "b", id: "b1", text: "mine" }]);
  });
});
