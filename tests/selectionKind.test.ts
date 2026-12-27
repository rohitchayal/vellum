import { describe, expect, it } from "vitest";
import { selectionKind } from "../shared/selectionKind";
import { chipsFor } from "../shared/chips";
import { userPrompt } from "../shared/prompts";

describe("selection menu classification", () => {
  it("treats capitalised names as people", () => {
    expect(selectionKind("Inés")).toBe("person");
    expect(selectionKind("Marlene,")).toBe("person");
    expect(selectionKind("Jane Austen")).toBe("person");
    expect(chipsFor("Inés").map((chip) => chip.label)).toEqual(["Who is this?", "Meaning"]);
  });
  it("keeps regular words and handles short phrases", () => {
    expect(chipsFor("valve").map((chip) => chip.label)).toEqual(["Meaning", "Synonyms"]);
    expect(chipsFor("NASA").length).toBe(2);
    expect(chipsFor("enteral valve").map((chip) => chip.label)).toEqual(["Meaning here", "Background"]);
    expect(selectionKind("one two three four five")).toBe("phrase");
    expect(chipsFor("one two three four five")).toEqual([
      { id: "meaning", label: "Meaning here" },
      { id: "learn", label: "Background" },
    ]);
    expect(chipsFor("It is a truth universally acknowledged.")).toEqual([
      { id: "explain", label: "Explain simply" },
      { id: "author-intent", label: "Author's point" },
      { id: "learn", label: "Background" },
    ]);
  });

  it("keeps a two-word meaning prompt on the highlighted words", () => {
    const prompt = userPrompt({
      intent: "meaning",
      bookTitle: "Pride and Prejudice",
      bookAuthor: "Jane Austen",
      chapterTitle: "Chapter 1",
      selectedText: "single man",
      surroundingText: "It is a truth universally acknowledged, that a single man",
    });
    expect(prompt).toContain("Focus strictly on what those exact highlighted words mean in this specific sentence");
    expect(prompt).toContain("Do not summarize, paraphrase, or explain the surrounding paragraph");
    expect(prompt).toContain("under 40 words");
  });
});
