import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../server/store";
import { diffFields, materialize, mergeFields } from "../shared/sync";
import { allPages, keywordMentions, layout, linkInto, linkedIds, mergeBack, newPage, noteRefs, pageId, pageKey, splitBlock, textRefs, unlinkFrom, withTag, withoutTag, type PageEntry, type PageRecord } from "../shared/tagPages";
import { tagsOf, writing } from "../shared/vault";

const note = (id: string, fields: Record<string, unknown>) => ({ id, bookId: "b1", text: "", ...fields });
const idea = (id: string, text: string, extra: Record<string, unknown> = {}) => ({ id, bookId: "inbox", kind: "idea", text, ...extra });

describe("tag pages: one page per name", () => {
  it("#x and [[x]] are the same page, whatever the case or spacing", () => {
    expect(pageKey("#Recipes")).toBe("recipes");
    expect(pageKey("[[recipes]]".slice(2, -2))).toBe("recipes");
    expect(pageKey("Mental Models")).toBe(pageKey("mental-models"));
    expect(pageKey("mental_models")).toBe("mental-models");
    expect(pageId(pageKey("#Recipes"))).toBe(pageId(pageKey("recipes")));
    expect(pageId("a")).not.toBe(pageId("b"));
    expect(pageId(pageKey("Café ideas"))).toMatch(/^[A-Za-z0-9._:-]{1,128}$/);
    const a = note("a", { note: "great one #Recipes" });
    const b = idea("b", "Try this soon [[recipes]]");
    expect([...noteRefs(a)]).toEqual(["recipes"]);
    expect([...noteRefs(b)]).toEqual(["recipes"]);
    expect(linkedIds([a, b, note("c", { note: "nothing" })], newPage("Recipes"))).toEqual(new Set(["a", "b"]));
  });
  it("the tags field links a note without touching its text, and counts as a #tag elsewhere", () => {
    const n = note("n", { note: "plain comment", tags: ["recipes"] });
    expect(noteRefs(n).has("recipes")).toBe(true);
    expect(textRefs(n).has("recipes")).toBe(false);
    expect(tagsOf(...writing(n))).toContain("recipes");
  });
});

describe("tag pages: linking and unlinking", () => {
  const body: PageEntry[] = [{ t: "b", id: "p1", text: "First paragraph" }, { t: "n", id: "x" }, { t: "b", id: "p2", text: "Last paragraph" }];
  it("the chain puts a card after the last block, never at the top", () => {
    const page = linkInto({ body, hidden: undefined }, "new");
    expect(page.body.map((e) => e.id)).toEqual(["p1", "x", "p2", "new"]);
    expect(withTag(["other"], "recipes")).toEqual(["other", "recipes"]);
    expect(withTag(["Recipes"], "recipes")).toEqual(["recipes"]);
  });
  it("linked notes not placed yet go after the last block; unlinked ones drop out of the page", () => {
    expect(layout({ body }, new Set(["x", "y"])).map((e) => e.id)).toEqual(["p1", "x", "p2", "y"]);
    expect(layout({ body }, new Set(["y"])).map((e) => e.id)).toEqual(["p1", "p2", "y"]);
  });
  it("unlinking moves a card back to Unlinked without deleting the note", () => {
    const items = [note("x", { tags: ["recipes"] }), note("t", { note: "#recipes in my words" })];
    let page: PageRecord = { ...newPage("recipes"), body: [...body, { t: "n", id: "t" }] };
    page = unlinkFrom(page, "x", false);
    const afterX = [{ ...items[0], tags: withoutTag(items[0].tags as string[], "recipes") }, items[1]];
    expect(afterX[0].tags).toBeUndefined();
    page = unlinkFrom(page, "t", true);
    expect(page.hidden).toEqual(["t"]);
    expect(linkedIds(afterX, page).size).toBe(0);
    expect(layout(page, linkedIds(afterX, page)).map((e) => e.id)).toEqual(["p1", "p2"]);
    // Linking it again clears the hide.
    expect(linkInto(page, "t").hidden).toBeUndefined();
    expect(afterX).toHaveLength(2);
  });
});

describe("tag pages: unlinked keyword mentions", () => {
  it("finds the page name as a plain word, not as a tag, and skips linked notes", () => {
    const items = [
      note("a", { text: "My favourite recipes use lemon." }),
      note("b", { note: "#recipes" }),
      note("c", { text: "Prerecipes is not a word" }),
      idea("d", "Thinking in mental models helps"),
      note("e", { text: "recipes again", deleted: true }),
      note("f", { text: "linked recipes" }),
    ];
    expect(keywordMentions(items, "recipes", new Set(["f"]))).toEqual(["a"]);
    expect(keywordMentions(items, "mental-models", new Set())).toEqual(["d"]);
  });
});

describe("tag pages: blocks", () => {
  it("Enter splits at the caret; Backspace at the start merges back or drops an empty block", () => {
    const body: PageEntry[] = [{ t: "b", id: "a", text: "Hello world" }, { t: "n", id: "card" }];
    const split = splitBlock(body, "a", 5, "b");
    expect(split).toEqual([{ t: "b", id: "a", text: "Hello" }, { t: "b", id: "b", text: " world" }, { t: "n", id: "card" }]);
    const merged = mergeBack(split, "b");
    expect(merged.body).toEqual(body);
    expect(merged.focus).toBe("a");
    expect(merged.caret).toBe(5);
    expect(mergeBack(body, "a").body).toBe(body);
  });
  it("lists every page: from notes, the tags field and words written on pages", () => {
    const page: PageRecord = { ...newPage("Recipes"), body: [{ t: "b", id: "1", text: "See also #baking" }] };
    const rows = allPages([note("a", { note: "#recipes" }), note("b", { tags: ["recipes"] }), idea("c", "[[Mental Models]]")], [page]);
    expect(rows.map((r) => [r.key, r.notes])).toEqual([["recipes", 2], ["mental-models", 1], ["baking", 0]]);
    expect(rows[0].written).toBe(true);
  });
});

describe("tag pages: sync of the page record", () => {
  it("the server stores page records and devices merge them field by field", () => {
    const s = new Store(mkdtempSync(join(tmpdir(), "vellum-pages-")));
    const page: PageRecord = { ...newPage("Recipes", 1000), body: [{ t: "b", id: "1", text: "Hi" }, { t: "n", id: "h1" }] };
    const f = diffFields(undefined, page as never, 1000);
    expect(s.apply([{ kind: "page", id: page.id, f }])).toBe(1);
    const later = { ...page, body: [...page.body, { t: "b" as const, id: "2", text: "More" }], updatedAt: 2000 };
    s.apply([{ kind: "page", id: page.id, f: diffFields(page as never, later as never, 2000) }]);
    const pulled = s.pull(0).records.find((r) => r.kind === "page")!;
    const back = materialize<PageRecord>(pulled.id, pulled.f);
    expect(back.body.map((e) => e.id)).toEqual(["1", "h1", "2"]);
    expect(back.key).toBe("recipes");
    // An older write from another device does not undo the newer body.
    const stale = mergeFields(pulled.f, { body: [[{ t: "b", id: "x", text: "old" }], 1500] });
    expect(stale.changed).toBe(false);
    s.close();
  });
});
