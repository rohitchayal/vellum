// @vitest-environment node
import { describe, expect, it } from "vitest";
import { ideaText, readerComment } from "../shared/ideaText";

describe("idea text for tag suggestions", () => {
  it("uses the reader's comment and drops hashtags", () => {
    const text = ideaText({ bookId: "b", text: "A passage about the sea", note: "Loneliness is the real subject #reels" }, { title: "Stoner", author: "John Williams" });
    expect(text).toContain("Loneliness");
    expect(text).not.toContain("#reels");
    expect(text).not.toContain("sea");
    expect(text).not.toContain("Stoner");
  });

  it("falls back to the quote when there is no comment", () => {
    expect(ideaText({ bookId: "b", text: "Write the dream down as a plan", note: "#reels" }, { title: "Dream Life" })).toContain("Write the dream down");
  });

  it("falls back to the quote when the comment is only reel planning", () => {
    const text = ideaText({ bookId: "b", text: "End the conversation after a high point", note: "For next reel" });
    expect(text).toContain("high point");
  });

  it("removes the source title from the idea text", () => {
    const text = ideaText({ bookId: "b", text: "Stoner sat alone", note: "" }, { title: "Stoner" });
    expect(text.toLowerCase()).not.toContain("stoner");
    expect(readerComment({ note: "#todo" })).toBe("");
  });
});
