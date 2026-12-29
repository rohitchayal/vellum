import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/demo/demo", () => ({ DEMO: false, DEMO_DB: "vellum-demo" }));
const ocr = vi.hoisted(() => vi.fn());
vi.mock("../src/ink/Ink", () => ({ recognise: ocr }));

import { encodeStroke } from "../shared/ink";
import { mergeNoteInk, type NoteInk } from "../shared/noteInk";
import { mergeFields } from "../shared/sync";
import { applyRemote, getHighlight, mutateHighlight, putHighlight, type Highlight } from "../src/storage/db";
import { appendComment, closeCommentEditor, closeNoteInk, openCommentEditor, saveComment, saveNoteInk, takeAdditions, transcribeNoteInk, type CommentChange } from "../src/notes/comments";
import { clampNoteHeight, noteCardBounds } from "../src/notes/NoteCard";

const stroke = (n: number) => encodeStroke([[n, 2, 0.5], [n + 10, 12, 0.6]]);
const block = (id: string, createdAt: number, n = 1): NoteInk => ({ id, w: 30, h: 30, strokes: [stroke(n)], createdAt });
let counter = 0;
let id = "";
let original: Highlight;

beforeEach(async () => {
  id = "note-" + (++counter);
  ocr.mockReset();
  original = {
    id, bookId: "book", spineIndex: 0, start: 0, end: 5, text: "Quote", chapterTitle: "One", createdAt: 1,
    note: "Existing comment",
    ink: { w: 10, h: 10, strokes: [stroke(20)], createdAt: 1, text: "Margin" },
    voice: { audio: "voice-abc.webm", mime: "audio/webm", ms: 1000, transcript: "Old recording", state: "done", at: 1 },
  };
  await putHighlight(original);
});

describe("comment handwriting", () => {
  it("transcribes only on close and keeps previous ink and text when more is written", async () => {
    await saveNoteInk(id, block("a", 10));
    await transcribeNoteInk(id);
    expect(ocr).not.toHaveBeenCalled();

    ocr.mockResolvedValueOnce({ text: "First handwriting" });
    await closeNoteInk(id, ["a"]);
    let row = (await getHighlight(id))!;
    expect(row.note).toBe("Existing comment\nOld recording\nMargin\nFirst handwriting");

    await mutateHighlight(id, (current) => ({ ...current, note: "Edited comment" }));
    await saveNoteInk(id, block("b", 20, 3));
    ocr.mockResolvedValueOnce({ text: "Second handwriting" });
    await closeNoteInk(id, ["b"]);
    row = (await getHighlight(id))!;
    expect(row.note).toBe("Edited comment\nSecond handwriting");
    expect(row.noteInk?.map((b) => b.strokes)).toEqual([[stroke(1)], [stroke(3)]]);
    expect(ocr).toHaveBeenCalledTimes(2);
    expect(ocr.mock.calls[1][0].id).toBe("b");

    await closeNoteInk(id);
    expect(ocr).toHaveBeenCalledTimes(2);
    expect(row.ink).toEqual(original.ink);
    expect(row.voice).toEqual(original.voice);
  });

  it("keeps handwriting after failed OCR and retries it later", async () => {
    await saveNoteInk(id, block("a", 10));
    ocr.mockResolvedValueOnce({ text: "" });
    await closeNoteInk(id);
    let row = (await getHighlight(id))!;
    expect(row.noteInk?.[0].strokes).toEqual([stroke(1)]);
    expect(row.noteInk?.[0].transcribed).toBeFalsy();
    expect(row.note).toBe("Existing comment");

    ocr.mockResolvedValueOnce({ text: "Read now" });
    await transcribeNoteInk(id);
    row = (await getHighlight(id))!;
    expect(row.note).toBe("Existing comment\nOld recording\nMargin\nRead now");
  });

  it("preserves comment ink when a stale copy of the highlight is written", async () => {
    await saveNoteInk(id, block("a", 10));
    await putHighlight({ ...original, note: "Changed elsewhere" });
    const row = (await getHighlight(id))!;
    expect(row.noteInk?.map((b) => b.id)).toEqual(["a"]);
    await putHighlight({ ...original, noteInk: [] });
    expect((await getHighlight(id))!.noteInk?.length).toBe(1);
  });

  it("merges handwriting written on two devices during sync", async () => {
    const a = block("a", 10), b = block("b", 20, 4);
    const merged = mergeFields({ noteInk: [[a], 100] }, { noteInk: [[b], 200] });
    expect((merged.merged.noteInk[0] as NoteInk[]).map((x) => x.id)).toEqual(["a", "b"]);
    const removal = mergeFields(merged.merged, { noteInk: [null, 300] });
    expect(removal.merged.noteInk[0]).toHaveLength(2);

    await saveNoteInk(id, a);
    await applyRemote([{ kind: "highlight", id, f: { noteInk: [[b], Date.now()] }, seq: 1 }]);
    expect((await getHighlight(id))!.noteInk?.map((x) => x.id)).toEqual(["a", "b"]);
    expect(mergeNoteInk([block("a", 10)], [{ ...block("a", 10), strokes: [stroke(1), stroke(2)] }])[0].strokes).toHaveLength(2);
  });

  it("keeps a transcription when an open editor saves an older draft, without duplicating it", async () => {
    const editor = openCommentEditor(id);
    await appendComment(id, "Dictated words");
    await saveComment(editor, id, "My unsaved typing");
    expect((await getHighlight(id))!.note).toBe("My unsaved typing\nOld recording\nMargin\nDictated words");

    closeCommentEditor(editor);
  });

  it("delivers each addition to an editor only once", async () => {
    const editor = openCommentEditor(id);
    // The listener receives the same change that browsers receive through the comment event.
    const events: CommentChange[] = [];
    const { COMMENT_CHANGED } = await import("../src/notes/comments");
    const fake = new EventTarget();
    vi.stubGlobal("window", fake);
    fake.addEventListener(COMMENT_CHANGED, (e) => events.push((e as CustomEvent<CommentChange>).detail));
    try {
      await appendComment(id, "Spoken");
      const first = takeAdditions(editor, events.find((e) => e.added)!);
      expect(first).toEqual(["Spoken"]);
      expect(takeAdditions(editor, events.find((e) => e.added)!)).toEqual([]);
      editor.integratedSeen = events.find((e) => e.integrated)!.integrated!.seq;
      await saveComment(editor, id, "Existing comment\nSpoken and edited");
      expect((await getHighlight(id))!.note).toBe("Existing comment\nSpoken and edited");
    } finally {
      vi.unstubAllGlobals();
      closeCommentEditor(editor);
    }
  });
});

describe("note card size", () => {
  const view = { width: 390, height: 844, visible: 844, top: 0, keyboard: 0 };
  it("opens at half the screen and limits resizing", () => {
    expect(noteCardBounds(view).defaultHeight).toBe(422);
    expect(clampNoteHeight(10, view)).toBe(260);
    expect(clampNoteHeight(2000, view)).toBe(noteCardBounds(view).max);
  });
  it("stays above the keyboard", () => {
    const keyboard = { ...view, visible: 524, keyboard: 320 };
    const b = noteCardBounds(keyboard);
    const h = clampNoteHeight(700, keyboard);
    expect(844 - b.bottom - h).toBeGreaterThanOrEqual(12);
    expect(844 - b.bottom).toBeLessThanOrEqual(524);
  });
});
