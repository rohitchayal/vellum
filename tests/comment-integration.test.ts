import "fake-indexeddb/auto";
import { describe, expect, it, vi } from "vitest";

vi.mock("../src/demo/demo", () => ({ DEMO: false, DEMO_DB: "vellum-demo" }));
vi.mock("../src/ink/Ink", () => ({ recognise: vi.fn() }));

import { integrateComment, voiceInComment } from "../shared/commentIntegration";
import { savedVoiceTranscript } from "../shared/voiceTranscript";
import { encodeStroke } from "../shared/ink";
import { getHighlight, putHighlight, rememberCommentTimes, type Highlight } from "../src/storage/db";
import { appendComment, closeCommentEditor, combineComment, openCommentEditor, saveComment } from "../src/notes/comments";

let n = 0;
function fixture(extra: Partial<Highlight> = {}): Highlight {
  return {
    id: "combined-" + (++n), bookId: "book", spineIndex: 0, start: 0, end: 5, text: "Quote", chapterTitle: "One", createdAt: 1,
    voice: { audio: "voice.webm", mime: "audio/webm", ms: 1000, transcript: "Spoken first", state: "done", at: 20 },
    ...extra,
  };
}

describe("combining older transcripts into the comment", () => {
  it("orders entries chronologically, keeps the recording, and does not repeat after an edit", async () => {
    const ink = { id: "b", w: 20, h: 20, strokes: [encodeStroke([[1, 1, 0.5], [10, 10, 0.5]])], createdAt: 30, text: "Written later", transcribed: true, closed: true };
    const h = fixture({ note: "Written later", noteInk: [ink] });
    await putHighlight(h);
    await combineComment(h.id);
    let row = (await getHighlight(h.id))!;
    expect(row.note).toBe("Spoken first\nWritten later");
    expect(row.voice).toEqual(h.voice);
    expect(row.noteInk?.[0].strokes).toEqual(ink.strokes);
    expect(voiceInComment(row)).toBe(true);
    expect(savedVoiceTranscript(row, row.note || "")).toBe("");

    const editor = openCommentEditor(h.id);
    await saveComment(editor, h.id, "Edited in place", false, true);
    closeCommentEditor(editor);
    await combineComment(h.id);
    await appendComment(h.id, "Newest");
    row = (await getHighlight(h.id))!;
    expect(row.note).toBe("Edited in place\nNewest");
    expect(row.voice).toEqual(h.voice);
  });

  it("uses the last comment edit time when there is no other history", async () => {
    const before = fixture({ note: "Typed" });
    const after = fixture({ note: "Typed" });
    await putHighlight(before);
    await putHighlight(after);
    await rememberCommentTimes([{ id: before.id, at: 10 }, { id: after.id, at: 30 }]);
    await combineComment(before.id);
    await combineComment(after.id);
    expect((await getHighlight(before.id))!.note).toBe("Typed\nSpoken first");
    expect((await getHighlight(after.id))!.note).toBe("Spoken first\nTyped");
  });

  it("does not duplicate an identical transcript and leaves standalone voice notes alone", () => {
    const same = integrateComment(fixture({ note: "Spoken first" }))!;
    expect(same.note).toBe("Spoken first");
    expect(integrateComment(same)).toBeNull();
    expect(integrateComment(fixture({ kind: "voice" }))).toBeNull();
    expect(integrateComment(fixture({ bookId: "inbox" }))).toBeNull();
  });

  it("records text written before and during a pending transcription", async () => {
    const h = fixture({ note: "Before recording", voice: undefined });
    await putHighlight(h);
    const voice = { audio: "new.webm", mime: "audio/webm", ms: 1000, transcript: "", state: "transcribing" as const, at: Date.now() + 10 };
    let row = (await getHighlight(h.id))!;
    await putHighlight({ ...row, voice });
    row = (await getHighlight(h.id))!;
    await putHighlight({ ...row, voice: { ...voice, transcript: "Spoken", state: "done" } });
    await combineComment(h.id);
    expect((await getHighlight(h.id))!.note).toBe("Before recording\nSpoken");
  });
});
