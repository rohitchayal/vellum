import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/demo/demo", () => ({ DEMO: false, DEMO_DB: "vellum-demo" }));
const ocr = vi.hoisted(() => vi.fn());
vi.mock("../src/ink/Ink", () => ({ recognise: ocr }));

import { encodeStroke } from "../shared/ink";
import { mergeFields, diffFields, type Fields } from "../shared/sync";
import type { NoteInk } from "../shared/noteInk";
import { applyRemote, getHighlight, mutateHighlight, outboxItems, putHighlight, type Highlight } from "../src/storage/db";
import * as comments from "../src/notes/comments";

const stroke = (n: number, dy = 0) => encodeStroke([[n, 2 + dy, 0.5], [n + 10, 12 + dy, 0.6], [n + 3, 20 + dy, 0.5]]);
let counter = 0;
let id = "";
let original: Highlight;
const block = (name: string, n: number, extra: Partial<NoteInk> = {}): NoteInk => ({
  id: name, w: 200, h: 60, strokes: [stroke(n), stroke(n + 20)], createdAt: n, closed: true, transcribed: true, ...extra,
});

beforeEach(async () => {
  id = "delete-ink-" + (++counter);
  ocr.mockReset();
  original = {
    id, bookId: "book", spineIndex: 0, start: 0, end: 5, text: "Quote", chapterTitle: "One", createdAt: 1,
    note: "Keep this typed comment",
    ink: { w: 100, h: 60, strokes: [stroke(70, 10), stroke(100, 10)], createdAt: 1 },
    noteInk: [block("a", 1), block("b", 40)],
    answer: { intent: "explain", label: "Explain", text: "Previously saved answer" },
  };
  await putHighlight(original);
});

describe("deleting handwriting", () => {
  it("deletes one block and keeps the comment, other blocks and legacy ink", async () => {
    await comments.deleteHandwriting(id, { kind: "note", blockId: "a" });
    const row = (await getHighlight(id))!;
    expect(row.noteInk?.map((b) => b.id)).toEqual(["b"]);
    expect(row.note).toBe(original.note);
    expect(row.ink).toEqual(original.ink);
    expect(row.answer).toEqual(original.answer);

    await putHighlight(original);
    await mutateHighlight(id, (current) => ({ ...current, noteInk: original.noteInk }));
    expect((await getHighlight(id))!.noteInk?.map((b) => b.id)).toEqual(["b"]);

    const queued = (await outboxItems()).find((o) => o.key === "record:highlight:" + id);
    expect(queued?.type === "record" && queued.f.inkDeleted?.[0]).toEqual(row.inkDeleted);
  });

  it("deletes legacy ink and blocks stale copies and regenerated margin previews", async () => {
    await comments.deleteHandwriting(id, { kind: "legacy" });
    let row = (await getHighlight(id))!;
    expect(row.ink).toBeUndefined();
    expect(row.note).toBe(original.note);
    expect(row.noteInk).toHaveLength(2);

    await putHighlight(original);
    row = (await getHighlight(id))!;
    expect(row.ink).toBeUndefined();

    const translated = { ...original.ink!, createdAt: 999, strokes: [stroke(100, 30), stroke(130, 30)] };
    await putHighlight({ ...row, ink: translated });
    expect((await getHighlight(id))!.ink).toBeUndefined();

    const fresh = encodeStroke([[300, 100, 0.5], [310, 140, 0.5], [340, 120, 0.5], [350, 160, 0.5]]);
    await putHighlight({ ...row, ink: { ...translated, strokes: [...translated.strokes, fresh] } });
    expect((await getHighlight(id))!.ink?.strokes).toEqual([fresh]);
  });

  it("syncs deletions in either order and rejects newer stale writes", async () => {
    const initial = diffFields(undefined, original as never, 100);
    await comments.deleteHandwriting(id, { kind: "note", blockId: "a" });
    await comments.deleteHandwriting(id, { kind: "legacy" });
    const deleted = (await getHighlight(id))!;
    const deletion = diffFields(original as never, deleted as never, 200);
    const stale = diffFields(undefined, original as never, 300);

    for (const result of [
      mergeFields(mergeFields(initial, deletion).merged, stale),
      mergeFields(mergeFields({}, stale).merged, deletion),
    ]) {
      expect((result.merged.noteInk![0] as NoteInk[]).map((b) => b.id)).toEqual(["b"]);
      expect(result.merged.ink![0]).toBeNull();
      expect(result.merged.inkDeleted![0]).toEqual(deleted.inkDeleted);
    }

    // A device that still has the old handwriting receives the deletion.
    const other = "remote-" + id;
    await putHighlight({ ...original, id: other });
    const remote: Fields = mergeFields(initial, deletion).merged;
    await applyRemote([{ kind: "highlight", id: other, f: remote, seq: 1 }]);
    let row = (await getHighlight(other))!;
    expect(row.noteInk?.map((b) => b.id)).toEqual(["b"]);
    expect(row.ink).toBeUndefined();
    await applyRemote([{ kind: "highlight", id: other, f: stale, seq: 2 }]);
    row = (await getHighlight(other))!;
    expect(row.noteInk?.map((b) => b.id)).toEqual(["b"]);
    expect(row.ink).toBeUndefined();
    expect(row.note).toBe(original.note);
  });

  it("keeps concurrent deletions from two devices", () => {
    const t1 = { blocks: ["a"] };
    const t2 = { blocks: ["b"] };
    const one = mergeFields({}, { noteInk: [original.noteInk, 100], inkDeleted: [t1, 200] }).merged;
    const both = mergeFields(one, { inkDeleted: [t2, 150] }).merged;
    expect(both.inkDeleted![0]).toEqual({ blocks: ["a", "b"] });
    expect(both.noteInk![0]).toEqual([]);
  });

  it("erases individual unconverted strokes and never erases converted handwriting", async () => {
    const pending = block("c", 150, { closed: false, transcribed: false });
    await comments.saveNoteInk(id, pending);
    await comments.deleteHandwriting(id, { kind: "strokes", targets: [{ blockId: "c", strokes: [pending.strokes[0]] }] });
    expect((await getHighlight(id))!.noteInk?.find((b) => b.id === "c")?.strokes).toEqual([pending.strokes[1]]);

    await comments.saveNoteInk(id, pending);
    await comments.rememberNoteInk(id, pending);
    await comments.recoverNoteInk();
    expect((await getHighlight(id))!.noteInk?.find((b) => b.id === "c")?.strokes).toEqual([pending.strokes[1]]);

    await comments.deleteHandwriting(id, { kind: "strokes", targets: [{ blockId: "a", strokes: original.noteInk![0].strokes }] });
    expect((await getHighlight(id))!.noteInk?.find((b) => b.id === "a")?.strokes).toEqual(original.noteInk![0].strokes);

    await comments.deleteHandwriting(id, { kind: "strokes", targets: [{ blockId: "c", strokes: [pending.strokes[1]] }] });
    await comments.saveNoteInk(id, pending);
    expect((await getHighlight(id))!.noteInk?.some((b) => b.id === "c")).toBe(false);
    expect((await getHighlight(id))!.note).toBe(original.note);
  });

  it("does not add a transcription when handwriting is deleted while it is being read", async () => {
    const pending = block("c", 150, { closed: true, transcribed: false });
    await comments.saveNoteInk(id, pending);
    let release!: (value: { text: string }) => void;
    ocr.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    const job = comments.transcribeNoteInk(id);
    await vi.waitFor(() => expect(ocr).toHaveBeenCalled());
    await comments.deleteHandwriting(id, { kind: "note", blockId: "c" });
    release({ text: "Deleted writing" });
    await job;
    const row = (await getHighlight(id))!;
    expect(row.note).toBe(original.note);
    expect(row.noteInk?.some((b) => b.id === "c")).toBe(false);
  });
});
