import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../server/store";
import { diffFields, materialize, mergeFields } from "../shared/sync";
import { dismiss, hiddenIds, pruneDismissed, undismiss, allPages, keywordMentions, layout, linkInto, linkedIds, mergeBack, newPage, noteRefs, pageId, pageKey, splitBlock, textRefs, unlinkFrom, withTag, withoutTag, appendPageTag, removePageTag, migrateTagsField, type PageEntry, type PageRecord } from "../shared/tagPages";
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
describe("tag pages: dismiss from Unlinked (Not for this page)", () => {
  it("dismiss and show again persist on the page record, synced, and never touch the note", () => {
    const s = new Store(mkdtempSync(join(tmpdir(), "vellum-dismiss-")));
    const n = note("n-dal", { text: "Call Maa and write down her dal recipes." });
    let page = newPage("recipes", 1000);
    page = { ...dismiss(page, "n-dal"), updatedAt: 1100 };
    s.apply([{ kind: "page", id: page.id, f: diffFields(undefined, page as never, 1100) }]);
    let back = materialize<PageRecord>(page.id, s.pull(0).records.find((r) => r.kind === "page")!.f);
    expect(back.dismissed).toEqual(["n-dal"]);
    const items = [n];
    expect(keywordMentions(items, "recipes", new Set()).filter((id) => !hiddenIds(items, back, new Set()).includes(id))).toEqual([]);
    // Another device reads the same record.
    expect(hiddenIds(items, back, new Set())).toEqual(["n-dal"]);
    const again = { ...undismiss(back, "n-dal"), updatedAt: 1200 };
    s.apply([{ kind: "page", id: page.id, f: diffFields(back as never, again as never, 1200) }]);
    back = materialize<PageRecord>(page.id, s.pull(0).records.find((r) => r.kind === "page")!.f);
    expect(back.dismissed).toBeUndefined();
    expect(hiddenIds(items, back, new Set())).toEqual([]);
    expect(n).toEqual(note("n-dal", { text: "Call Maa and write down her dal recipes." }));
    s.close();
  });
  it("is per page: the same note can be hidden on one page and shown on another", () => {
    const items = [note("n1", { text: "Recipes and mental models both need practice." })];
    const recipes = dismiss(newPage("recipes"), "n1");
    const models = newPage("mental-models");
    expect(hiddenIds(items, recipes, new Set())).toEqual(["n1"]);
    expect(hiddenIds(items, models, new Set())).toEqual([]);
    expect(recipes.id).not.toBe(models.id);
  });
  it("an explicit link wins: a dismissed note that becomes linked shows as linked and drops out of dismissed", () => {
    const page = dismiss(newPage("recipes"), "n1");
    const linkedLater = [note("n1", { text: "recipes", tags: ["recipes"] })];
    const linked = linkedIds(linkedLater, page);
    expect(linked.has("n1")).toBe(true);
    expect(hiddenIds(linkedLater, page, linked)).toEqual([]);
    expect(pruneDismissed(page, linked)).toBeUndefined();
    const stillHidden = [note("n1", { text: "my recipes" })];
    expect(pruneDismissed(page, linkedIds(stillHidden, page))).toEqual(["n1"]);
  });
});

describe("hashtag-only tags (v51)", () => {
  it("the chain writes #page into the comment, on its own last line, and never into a passage", () => {
    const n = note("n", { text: "a book passage", note: "my thought" });
    const linked = { ...n, ...appendPageTag(n, "recipes") };
    expect(linked.note).toBe("my thought\n#recipes");
    expect(linked.text).toBe("a book passage");
    expect(noteRefs(linked).has("recipes")).toBe(true);
    expect(appendPageTag(linked, "recipes")).toEqual(linked);
    const empty = note("e", {});
    expect(appendPageTag(empty, "recipes").note).toBe("#recipes");
  });

  it("an Inbox note with no passage gets the hashtag in its text", () => {
    const i = idea("i", "Buy rice");
    expect(appendPageTag(i, "recipes").text).toBe("Buy rice\n#recipes");
  });

  it("unlinking removes an appended tag whole, and only the # from a circled inline tag", () => {
    const appended = note("a", { note: "my thought\n#recipes" });
    const r1 = removePageTag(appended, "recipes");
    expect({ ...appended, ...r1.patch }.note).toBe("my thought");
    expect(r1.stillCarried).toBe(false);
    const inline = idea("q", "build better #habits");
    const r2 = removePageTag(inline, "habits");
    expect({ ...inline, ...r2.patch }.text).toBe("build better habits");
    const photo = idea("p", "Read slowly.\n\n#focus");
    expect({ ...photo, ...removePageTag(photo, "focus").patch }.text).toBe("Read slowly.");
  });

  it("deleting a #tag by hand takes the note out of Linked, and it is Unlinked again if it still matches", () => {
    const linked = note("m", { note: "cook more #recipes" });
    const page = newPage("recipes");
    expect(linkedIds([linked], page).has("m")).toBe(true);
    const edited = { ...linked, note: "cook more recipes" };
    expect(linkedIds([edited], page).has("m")).toBe(false);
    expect(keywordMentions([edited], "recipes", linkedIds([edited], page))).toEqual(["m"]);
  });

  it("migrates the old tags field once, into hashtags in the comment, losing nothing", () => {
    const n = note("n", { note: "c", tags: ["recipes", "focus"] });
    const once = migrateTagsField(n)!;
    expect(once.note).toBe("c\n#recipes\n#focus");
    expect(once.tags).toBeUndefined();
    expect(migrateTagsField({ ...n, ...once })).toBeNull();
    expect(migrateTagsField(note("x", {}))).toBeNull();
    const already = note("y", { note: "see #recipes", tags: ["recipes"] });
    expect(migrateTagsField(already)!.note).toBe("see #recipes");
  });
});
