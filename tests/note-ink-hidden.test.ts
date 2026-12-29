/** @vitest-environment jsdom */
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { encodeStroke } from "../shared/ink";
import { legacyInkConverted, makeMarginTranscription } from "../shared/inkTranscription";
import { diffFields, materialize, mergeFields } from "../shared/sync";
import { backfillMarginTranscriptions, enqueueMarginOcrJobs, processMarginOcrQueue } from "../src/margins/convert";
import { getHighlight, putHighlight, setMeta, type Highlight } from "../src/storage/db";


const ink = { w: 30, h: 30, strokes: [encodeStroke([[1, 1, .5], [10, 12, .5]])], createdAt: 1 };
function highlight(id: string): Highlight {
  return {
    id, bookId: "book-" + id, spineIndex: 0, start: 0, end: 10, text: "A passage", chapterTitle: "I",
    createdAt: 1, updatedAt: 1, source: "margin", note: "Existing comment",
    ink: structuredClone(ink),
    noteInk: [{ ...structuredClone(ink), id: "note", closed: true, transcribed: true }],
  };
}
async function queue(h: Highlight) {
  await enqueueMarginOcrJobs([{ id: "ocr-" + h.id, highlightId: h.id, bookId: h.bookId, image: "fake", clusterSig: "n:0", createdAt: 1 }], h.bookId, 0);
}

describe("converted margin handwriting", () => {
  it("keeps ink unchanged and syncs whether conversion is pending, failed or done", async () => {
    const h = highlight("mhl-track");
    h.marginTranscription = makeMarginTranscription(h.ink!, [{ sig: "n:0", state: "pending" }]);
    await putHighlight(h, { silent: true });
    await queue(h);
    expect(legacyInkConverted((await getHighlight(h.id))!)).toBe(false);

    await processMarginOcrQueue(async () => ({ text: "", networkError: true }));
    let row = (await getHighlight(h.id))!;
    expect(row.marginTranscription?.state).toBe("failed");
    expect(legacyInkConverted(row)).toBe(false);

    await processMarginOcrQueue(async () => ({ text: "Recognized handwriting" }));
    row = (await getHighlight(h.id))!;
    expect(row.marginTranscription?.state).toBe("done");
    expect(legacyInkConverted(row)).toBe(true);
    expect(row.ink).toEqual(h.ink);
    expect(row.noteInk).toEqual(h.noteInk);
    expect(row.note).toBe("Existing comment\nRecognized handwriting");

    // Saving an older copy cannot bring back the old conversion status.
    await putHighlight({ ...h, note: row.note }, { silent: true });
    expect((await getHighlight(h.id))!.marginTranscription?.state).toBe("done");

    const synced = mergeFields(diffFields(undefined, h as never, 1), diffFields(h as never, row as never, 2)).merged;
    expect(legacyInkConverted(materialize<Highlight>(h.id, synced))).toBe(true);

    const changed = { ...row, ink: { ...row.ink!, strokes: [...row.ink!.strokes, row.ink!.strokes[0]] } };
    expect(legacyInkConverted(changed)).toBe(false);
  });

  it("shares the status of older conversions stored on the original device", async () => {
    const h = highlight("mhl-old");
    await putHighlight(h, { silent: true });
    await setMeta("margin-converted:" + h.bookId + ":0", { marks: { [h.id]: "m:n:0" }, ocr: { "n:0": "" } });
    await backfillMarginTranscriptions();
    const row = (await getHighlight(h.id))!;
    expect(row.marginTranscription?.state).toBe("failed");
    expect(legacyInkConverted(row)).toBe(false);
    expect(row.ink).toEqual(h.ink);

    expect(legacyInkConverted({ ...h, marginTranscription: undefined })).toBe(true);
    expect(legacyInkConverted({ ...h, note: "#todo" })).toBe(false);
    expect(legacyInkConverted({ id: "page", ink })).toBe(false);
    expect(legacyInkConverted({ id: "page", ink: { ...ink, text: "Recognized" } })).toBe(true);
  });
});
