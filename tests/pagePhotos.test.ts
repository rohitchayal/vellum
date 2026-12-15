import { describe, expect, it } from "vitest";
import { wholePageNote, highlightBody, highlightsFrom, normTag, parsePageMarks, tagsOfHighlight, withTag, withoutTag } from "../shared/pagePhotos";
import { tagsOf } from "../shared/vault";
import { MARKS_PROMPT } from "../server/gemini";

const page = (data: unknown) => highlightsFrom(parsePageMarks(JSON.stringify(data)));

describe("photos of paper pages", () => {
  it("normalises tags like page names", () => {
    expect(normTag("Mental Models")).toBe("mental-models");
    expect(normTag("#Habits!")).toBe("habits");
    expect(normTag("slow_reading")).toBe("slow-reading");
    expect(normTag("  ")).toBe("");
  });

  it("makes one highlight per underline, never merging, even with the same word circled twice", () => {
    const out = page({
      underlines: [
        { id: "u1", text: "We build better habits slowly.", circled_words: ["habits"], comment: "" },
        { id: "u2", text: "Habits are the compound interest of self-improvement.", circled_words: ["Habits"], comment: "" },
        { id: "u3", text: "Nothing circled here.", circled_words: [], comment: "" },
      ],
      margin_circles: [], loose_circles: [], title: "Atomic Habits", author: "James Clear",
    });
    expect(out).toHaveLength(3);
    expect(highlightBody(out[0])).toBe("We build better #habits slowly.");
    expect(highlightBody(out[1])).toBe("#habits are the compound interest of self-improvement.");
    expect(highlightBody(out[2])).toBe("Nothing circled here.");
  });

  it("turns a circled word into a tag in place, which the tag parser reads", () => {
    const [h] = page({ underlines: [{ id: "u1", text: "Build better habits, then mental models.", circled_words: ["habits", "mental models"], comment: "" }] });
    const body = highlightBody(h);
    expect(body).toBe("Build better #habits, then #mental-models.");
    expect(tagsOf(body)).toEqual(["habits", "mental-models"]);
    expect(tagsOfHighlight(h)).toEqual(["habits", "mental-models"]);
  });

  it("tags several underlines from one margin circle, at the end, and keeps a margin remark as the comment", () => {
    const out = page({
      underlines: [
        { id: "u1", text: "Attention is generosity.", circled_words: [], comment: "so true" },
        { id: "u2", text: "Slow reading is a form of listening.", circled_words: [], comment: "" },
        { id: "u3", text: "Unrelated line.", circled_words: [], comment: "" },
      ],
      margin_circles: [{ word: "Deep Work", underline_ids: ["u1", "u2", "u9"] }],
    });
    expect(highlightBody(out[0])).toBe("Attention is generosity.\n\nso true\n\n#deep-work");
    expect(highlightBody(out[1])).toBe("Slow reading is a form of listening.\n\n#deep-work");
    expect(highlightBody(out[2])).toBe("Unrelated line.");
  });

  it("falls back sensibly for a lone circle and never invents text", () => {
    const one = page({ underlines: [{ id: "u1", text: "Only one underline.", circled_words: [], comment: "" }], loose_circles: [{ word: "focus", nearest_underline_id: "" }] });
    expect(highlightBody(one[0])).toBe("Only one underline.\n\n#focus");
    const two = page({ underlines: [{ id: "u1", text: "First.", circled_words: [], comment: "" }, { id: "u2", text: "Second.", circled_words: [], comment: "" }], loose_circles: [{ word: "focus", nearest_underline_id: "u2" }, { word: "lost", nearest_underline_id: "" }] });
    expect(two.map(highlightBody)).toEqual(["First.", "Second.\n\n#focus"]);
    expect(page({ underlines: [], loose_circles: [{ word: "focus", nearest_underline_id: "" }] })).toEqual([]);
  });

  it("puts a circled word that is not in the sentence at the end, and lets the reader fix tags", () => {
    const [h] = page({ underlines: [{ id: "u1", text: "Read slowly.", circled_words: ["patience", "slowly"], comment: "" }] });
    expect(highlightBody(h)).toBe("Read #slowly.\n\n#patience");
    const fixed = withTag(withoutTag(h, "slowly"), "Deep Work");
    expect(highlightBody(fixed)).toBe("Read slowly.\n\n#patience #deep-work");
    expect(withTag(fixed, "#patience")).toBe(fixed);
  });

  it("reads fenced or broken model output without throwing", () => {
    expect(parsePageMarks("not json")).toEqual({ underlines: [], margin: [], loose: [], title: "", author: "", pageTitle: "", pageText: "", pageCircled: [] });
    const fenced = parsePageMarks("```json\n{\"underlines\":[{\"id\":\"u1\",\"text\":\" Hi  there \"},{\"text\":\"\"}],\"title\":\"Unknown\",\"author\":\"Ada\"}\n```");
    expect(fenced.underlines).toEqual([{ id: "u1", text: "Hi there", circled: [], comment: "" }]);
    expect(fenced.title).toBe("");
    expect(fenced.author).toBe("Ada");
  });

  it("asks the model for separate underlines and in-place circles", () => {
    expect(MARKS_PROMPT).toContain("Never merge underlines");
    expect(MARKS_PROMPT).toContain("circled_words");
    expect(MARKS_PROMPT).toContain("underline_ids");
  });
});

describe("a handwritten notebook page (no underlines)", () => {
  it("is one whole-page note: top title apart, line breaks kept, circles and handwritten #words as inline tags, margin tags at the end", () => {
    const page = parsePageMarks(JSON.stringify({
      underlines: [], margin_circles: [{ word: "ideas", underline_ids: [] }], loose_circles: [], title: "", author: "",
      page_title: "Morning pages", page_text: "Write every day.\nBuild better habits slowly.\n\nPlan the reel #content", page_circled_words: ["habits"],
    }));
    expect(wholePageNote(page)).toEqual({ title: "Morning pages", text: "Write every day.\nBuild better #habits slowly.\n\nPlan the reel #content\n\n#ideas" });
  });
  it("is not used when the page has underlines", () => {
    expect(wholePageNote(parsePageMarks(JSON.stringify({ underlines: [{ id: "u1", text: "Read slowly.", circled_words: [], comment: "" }], page_text: "x" })))).toBeNull();
  });
});
