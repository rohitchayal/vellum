import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { migratable, questionFromNote } from "../shared/questions";
import { deleteQuestion, getQuestionRaw, listAllHighlights, listQuestions, migrateQuestionHighlights, putHighlight, type Highlight } from "../src/storage/db";

const hl = (id: string, note: string | undefined, over: Partial<Highlight> = {}): Highlight => ({
  id, bookId: "b02506b1da240066f859", spineIndex: 16, start: 100, end: 160, text: "Passage " + id, chapterTitle: "Chapter 4", createdAt: 1, note,
  prefix: "before ", suffix: " after", cfi: "epubcfi(/6/34!/4,:100,:160)", sourceTitle: "Poor Charlie's Almanack", ...over,
});

describe("#question highlight migration", () => {
  it("strips the tag and falls back to Explain this", () => {
    expect(questionFromNote("#question")).toBe("Explain this");
    expect(questionFromNote("#Question how did know that it will go to buyers? Because of the competition?")).toBe("how did know that it will go to buyers? Because of the competition?");
    expect(questionFromNote("Get those incentives correct? #question")).toBe("Get those incentives correct?");
    expect(migratable(hl("a", "#questionable"))).toBe(false);
  });

  it("moves #question highlights into the queue once, removes them, and leaves the others", async () => {
    await putHighlight(hl("h1", "#question"));
    await putHighlight(hl("h2", "Get those incentives correct. Understand the incentives? #question"));
    await putHighlight(hl("h3", "#mental-models"));
    await putHighlight(hl("h4", undefined));
    await putHighlight(hl("h5", "#question", { deleted: true }));

    expect(await migrateQuestionHighlights()).toBe(2);
    let qs = await listQuestions();
    expect(qs.map((q) => q.id).sort()).toEqual(["migrated-q-h1", "migrated-q-h2"]);
    const q1 = qs.find((q) => q.id === "migrated-q-h1")!;
    expect(q1).toMatchObject({ status: "queued", question: "Explain this", itemId: "b02506b1da240066f859", spineIndex: 16, start: 100, end: 160, passage: "Passage h1", prefix: "before " });
    expect(qs.find((q) => q.id === "migrated-q-h2")!.question).toBe("Get those incentives correct. Understand the incentives?");

    const live = (await listAllHighlights()).map((h) => h.id).sort();
    expect(live).toEqual(["h3", "h4"]);

    // Again: nothing new, no duplicates.
    expect(await migrateQuestionHighlights()).toBe(0);
    expect((await listQuestions()).length).toBe(2);

    // Saved or dismissed later, then the old highlight arrives again from an old device: stays gone.
    await deleteQuestion("migrated-q-h1");
    await putHighlight(hl("h1", "#question"));
    await migrateQuestionHighlights();
    expect((await getQuestionRaw("migrated-q-h1"))!.deleted).toBe(true);
    qs = await listQuestions();
    expect(qs.map((q) => q.id)).toEqual(["migrated-q-h2"]);
    expect((await listAllHighlights()).map((h) => h.id).sort()).toEqual(["h3", "h4"]);
  });
});
