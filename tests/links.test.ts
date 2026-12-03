import { describe, expect, it } from "vitest";
import { applySuggestion, cardTitle, commentParts, connections, linkWorld, linksOf, suggest, triggerAt } from "../shared/links";

const cards = [
  { id: "a", text: "Attention is the rarest and purest form of generosity.", note: "#attention love this [[Slow reading]]", createdAt: 1 },
  { id: "b", text: "The margin is where understanding happens in place.", note: "see [[Attention is the rarest and purest form of]] #margins", createdAt: 2 },
  { id: "c", text: "Reading slowly is a kind of listening.", note: "[[slow reading]] #attention", createdAt: 3 },
  { id: "d", text: "Unrelated passage about weather.", createdAt: 4 },
];

describe("#tags and [[links]]", () => {
  it("finds the token at the caret", () => {
    expect(triggerAt("love #att", 9)).toEqual({ kind: "tag", start: 5, end: 9, query: "att" });
    expect(triggerAt("see [[The mar", 13)).toEqual({ kind: "link", start: 4, end: 13, query: "The mar" });
    expect(triggerAt("see [[done]] more", 17)).toBeNull();
    expect(triggerAt("a#b", 3)).toBeNull();
    expect(triggerAt("#", 1)).toEqual({ kind: "tag", start: 0, end: 1, query: "" });
  });
  it("replaces the token and adds a space", () => {
    const t = triggerAt("see [[The mar", 13)!;
    expect(applySuggestion("see [[The mar", t, { kind: "card", value: "The margin is where", label: "" })).toEqual({ text: "see [[The margin is where]] ", caret: 28 });
    const tag = triggerAt("x #att y", 6)!;
    expect(applySuggestion("x #att y", tag, { kind: "tag", value: "attention", label: "" }).text).toBe("x #attention y");
  });
  it("suggests tags, cards and concepts", () => {
    const world = linkWorld(cards);
    expect(world.concepts).toEqual(["Slow reading"]);
    expect(suggest(world, triggerAt("#a", 2)!).map((s) => s.value)).toEqual(["attention"]);
    const links = suggest(world, triggerAt("[[slow", 6)!);
    expect(links[0]).toMatchObject({ kind: "concept", value: "Slow reading" });
    expect(suggest(world, triggerAt("[[margin", 8)!).some((s) => s.kind === "card" && s.id === "b")).toBe(true);
    expect(suggest(world, triggerAt("[[Zebra", 7)!).at(-1)).toMatchObject({ kind: "concept", value: "Zebra", detail: "New concept" });
    expect(suggest(world, triggerAt("[[slow", 6)!).some((s) => s.detail === "New concept")).toBe(false);
  });
  it("connects cards by link, concept and tag", () => {
    const map = connections(cards);
    expect(map.get("a")!.map((c) => c.id)).toEqual(["b", "c"]);
    expect(map.get("a")![0].via).toContain("link");
    expect(map.get("c")!.find((c) => c.id === "a")!.via.sort()).toEqual(["#attention", "[[Slow reading]]"]);
    expect(map.get("d")).toBeUndefined();
  });
  it("titles, links and display parts", () => {
    expect(cardTitle("Attention is the rarest and purest form of generosity, it said")).toBe("Attention is the rarest and purest form of");
    expect(linksOf("[[A]] and [[a]] and [[B c]]")).toEqual(["A", "B c"]);
    expect(commentParts("love #this see [[X y]].").map((p) => p.kind)).toEqual(["text", "tag", "text", "link", "text"]);
  });
});
