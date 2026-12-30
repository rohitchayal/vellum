import "fake-indexeddb/auto";
import { beforeEach, expect, it, vi } from "vitest";
vi.mock("../src/demo/demo", () => ({ DEMO: false, DEMO_DB: "vellum-demo" }));
vi.mock("../src/ink/Ink", () => ({ recognise: vi.fn() }));

import { encodeStroke } from "../shared/ink";
import { diffFields, mergeFields } from "../shared/sync";
import { applyRemote, getHighlight, mutateHighlight, putHighlight, type Highlight } from "../src/storage/db";
import * as comments from "../src/notes/comments";

const stroke = (n: number) => encodeStroke([[n, 2, .5], [n + 10, 12 + n, .6], [n + 3, 20, .5]]);
let n = 0;
let row: Highlight;
beforeEach(async () => {
  row = {
    id: "undo-" + (++n), bookId: "book", spineIndex: 0, start: 0, end: 5, text: "Quote", chapterTitle: "XIII", createdAt: 1,
    note: "Stoner stays because of Katherine.",
    ink: { w: 100, h: 30, strokes: [stroke(70)], createdAt: 2, text: "His teaching gives the novel its stillness." },
    noteInk: [
      { id: "a", w: 100, h: 30, strokes: [stroke(1)], createdAt: 3, closed: true, transcribed: true, text: "One" },
      { id: "b", w: 100, h: 30, strokes: [stroke(20)], createdAt: 3, closed: true, transcribed: true, text: "Two" },
      { id: "c", w: 100, h: 30, strokes: [stroke(40)], createdAt: 3, closed: true, transcribed: true, text: "Three" },
    ],
    voice: { audio: "voice-1.webm", mime: "audio/webm", ms: 4200, transcript: "Compare this with the scene in the library.", state: "done", at: 5 },
  };
  await putHighlight(row);
});

it.each(["note", "legacy", "voice"] as const)("deletes and restores %s exactly, across stale writes and sync", async (kind) => {
  const target = kind === "note" ? { kind, blockId: "b" } as const : { kind };
  const initial = diffFields(undefined, row as never, 100);
  const { row: deleted, undo } = await comments.deleteVaultHandwriting(row.id, target);
  expect(undo).toBeDefined();
  await putHighlight(row);
  let current = (await getHighlight(row.id))!;
  if (kind === "note") expect(current.noteInk?.map(b => b.id)).toEqual(["a", "c"]);
  if (kind === "legacy") {
    expect(current.ink).toBeUndefined();
    expect(current.note).toContain("His teaching gives the novel its stillness.");
  }
  if (kind === "voice") {
    expect(current.voice).toBeUndefined();
    expect(current.note).toContain("Compare this with the scene in the library.");
  }

  const restored = await comments.undoVaultHandwriting(row.id, undo!);
  expect(restored.noteInk).toEqual(row.noteInk);
  expect(restored.ink).toEqual(row.ink);
  expect(restored.voice).toEqual(row.voice);
  expect(restored.note).toBe(deleted.note);

  await putHighlight(deleted);
  current = (await getHighlight(row.id))!;
  expect(current.noteInk).toEqual(row.noteInk);
  expect(current.ink).toEqual(row.ink);
  expect(current.voice).toEqual(row.voice);

  const deletion = diffFields(row as never, deleted as never, 200);
  const restoration = diffFields(deleted as never, restored as never, 300);
  for (const sequence of [
    [deletion, restoration],
    [restoration, deletion],
  ]) {
    let merged = mergeFields({}, initial).merged;
    for (const change of sequence) merged = mergeFields(merged, change).merged;
    merged = mergeFields(merged, diffFields(undefined, deleted as never, 400)).merged;
    expect(merged.noteInk?.[0]).toEqual(row.noteInk);
    expect(merged.ink?.[0]).toEqual(row.ink);
    expect(merged.voice?.[0]).toEqual(row.voice);
  }

  const other = row.id + "-other";
  await applyRemote([{ kind: "highlight", id: other, f: mergeFields(initial, deletion).merged, seq: 1 }]);
  await applyRemote([{ kind: "highlight", id: other, f: restoration, seq: 2 }]);
  await applyRemote([{ kind: "highlight", id: other, f: deletion, seq: 3 }]);
  const remote = (await getHighlight(other))!;
  expect(remote.noteInk).toEqual(row.noteInk);
  expect(remote.ink).toEqual(row.ink);
  expect(remote.voice).toEqual(row.voice);

  const again = await comments.deleteVaultHandwriting(row.id, target);
  await comments.undoVaultHandwriting(row.id, undo!);
  await putHighlight(restored);
  await applyRemote([{ kind: "highlight", id: row.id, f: restoration, seq: 4 }]);
  current = (await getHighlight(row.id))!;
  if (kind === "note") expect(current.noteInk?.map(b => b.id)).toEqual(["a", "c"]);
  if (kind === "legacy") expect(current.ink).toBeUndefined();
  if (kind === "voice") expect(current.voice).toBeUndefined();
  await comments.undoVaultHandwriting(row.id, again.undo!);
});

it("moves legacy transcription into the comment once and respects later edits", async () => {
  await comments.combineLegacyInk(row.id);
  let current = (await getHighlight(row.id))!;
  expect(current.note?.split("\n").filter(l => l === row.ink!.text)).toHaveLength(1);
  expect(current.ink).toEqual(row.ink);
  // Moving handwriting text alone doesn't change a separate voice transcript.
  expect(current.note).not.toContain(row.voice!.transcript);

  await mutateHighlight(row.id, c => ({ ...c, note: "Rewritten comment." }));
  await comments.combineLegacyInk(row.id);
  current = (await getHighlight(row.id))!;
  expect(current.note).toBe("Rewritten comment.");
});

it("doesn't duplicate existing text and doesn't mistake a partial word for it", async () => {
  await mutateHighlight(row.id, c => ({ ...c, note: "I wrote: His teaching gives the novel its stillness. Yes." }));
  await comments.combineLegacyInk(row.id);
  expect((await getHighlight(row.id))!.note).toBe("I wrote: His teaching gives the novel its stillness. Yes.");

  const short = { ...row, id: row.id + "-short", note: "I know this.", ink: { ...row.ink!, text: "no" } };
  await putHighlight(short);
  await comments.combineLegacyInk(short.id);
  expect((await getHighlight(short.id))!.note).toContain("no");
  expect((await getHighlight(short.id))!.note?.split("\n")).toContain("no");

  const inbox: Highlight = { ...row, id: row.id + "-inbox", bookId: "inbox", kind: "idea", text: "An idea", note: undefined };
  await putHighlight(inbox);
  await comments.combineLegacyInk(inbox.id);
  expect((await getHighlight(inbox.id))!.text).toBe("An idea\nHis teaching gives the novel its stillness.");
});

it("keeps a voice transcript that arrives after the recording was deleted", async () => {
  await mutateHighlight(row.id, c => ({ ...c, voice: { ...c.voice!, transcript: "", state: "transcribing" } }));
  const { undo } = await comments.deleteVaultHandwriting(row.id, { kind: "voice" });
  await comments.keepDeletedVoiceTranscript(row.id, row.voice!.audio, "A later transcript.", 5);
  let current = (await getHighlight(row.id))!;
  expect(current.voice).toBeUndefined();
  expect(current.note).toContain("A later transcript.");
  current = await comments.undoVaultHandwriting(row.id, undo!);
  expect(current.voice?.transcript).toBe("A later transcript.");
  expect(current.note?.split("\n").filter(l => l === "A later transcript.")).toHaveLength(1);
});

it("keeps a deleted voice transcript on a standalone voice card", async () => {
  const voice: Highlight = { ...row, id: row.id + "-voice", bookId: "inbox", kind: "voice", text: row.voice!.transcript, note: undefined };
  await putHighlight(voice);
  const { row: deleted } = await comments.deleteVaultHandwriting(voice.id, { kind: "voice" });
  expect(deleted.text).toBe(row.voice!.transcript);
  expect(deleted.voice).toBeUndefined();
});

it("integrates Vault voice transcripts into the comment once and preserves them through deletion and undo", async () => {
  await comments.combineVaultTranscripts(row.id);
  const combined = (await getHighlight(row.id))!;
  expect(combined.note).toContain("Stoner stays because of Katherine.");
  expect(combined.note?.split("\n").filter(l => l === row.voice!.transcript)).toHaveLength(1);
  expect(combined.note?.split("\n").filter(l => l === row.ink!.text)).toHaveLength(1);
  expect(combined.voice).toEqual(row.voice);

  await comments.combineVaultTranscripts(row.id);
  expect((await getHighlight(row.id))!.note).toBe(combined.note);

  await putHighlight({ ...row, note: row.note + "\nAnother thought." });
  expect((await getHighlight(row.id))!.note).toContain(row.voice!.transcript);
  expect((await getHighlight(row.id))!.note).toContain("Another thought.");

  const { row: deleted, undo } = await comments.deleteVaultHandwriting(row.id, { kind: "voice" });
  expect(deleted.voice).toBeUndefined();
  expect(deleted.note?.split("\n").filter(l => l === row.voice!.transcript)).toHaveLength(1);
  const restored = await comments.undoVaultHandwriting(row.id, undo!);
  expect(restored.voice).toEqual(row.voice);
  expect(restored.note).toBe(deleted.note);

  await mutateHighlight(row.id, c => ({ ...c, note: "Edited comment." }));
  await comments.combineVaultTranscripts(row.id);
  expect((await getHighlight(row.id))!.note).toBe("Edited comment.");
});

it("avoids duplicate voice text and leaves standalone recordings, Inbox and pending transcriptions alone", async () => {
  const duplicate = { ...row, id: row.id + "-duplicate", ink: undefined, note: "My thought: " + row.voice!.transcript };
  await putHighlight(duplicate);
  await comments.combineVaultTranscripts(duplicate.id);
  expect((await getHighlight(duplicate.id))!.note).toBe(duplicate.note);

  for (const extra of [{ bookId: "inbox", kind: "voice" as const }, { bookId: "inbox", kind: "idea" as const }]) {
    const item: Highlight = { ...row, id: row.id + "-" + extra.kind, ink: undefined, text: row.voice!.transcript, ...extra };
    await putHighlight(item);
    const before = await getHighlight(item.id);
    await comments.combineVaultTranscripts(item.id);
    expect(await getHighlight(item.id)).toEqual(before);
  }

  const pending: Highlight = { ...row, id: row.id + "-pending", ink: undefined, voice: { ...row.voice!, transcript: "", state: "transcribing" } };
  await putHighlight(pending);
  await comments.combineVaultTranscripts(pending.id);
  expect((await getHighlight(pending.id))!.note).toBe(row.note);
});
