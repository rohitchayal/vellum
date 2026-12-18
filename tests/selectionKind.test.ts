import { describe, expect, it } from "vitest";
import { selectionKind } from "../shared/selectionKind";
import { chipsFor } from "../shared/chips";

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
    expect(chipsFor("enteral valve").map((chip) => chip.label)).toEqual(["Meaning", "Explain"]);
    expect(chipsFor("one two three four five").map((chip) => chip.id)).toContain("author-intent");
  });
});
