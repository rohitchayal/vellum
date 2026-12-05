// @vitest-environment node
import { describe, expect, it, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../server/store";
import { diffFields, materialize } from "../shared/sync";
import { BIN_MS, binDaysLeft, binEntries, itemLabel, nextNoteHistory, MAX_NOTE_VERSIONS, type VaultItem } from "../shared/vault";

const DAY = 24 * 60 * 60 * 1000;
const base = (over: Partial<VaultItem>): VaultItem => ({ id: "a", bookId: "inbox", spineIndex: 0, start: 0, end: 0, text: "quote", chapterTitle: "Quote", createdAt: 1, ...over } as VaultItem);

describe("Bin entries", () => {
  const now = 100 * DAY;
  it("lists deleted items and cleared comments from the last 30 days, newest first", () => {
    const rows = [
      base({ id: "gone", deleted: true, deletedAt: now - 2 * DAY }),
      base({ id: "old", deleted: true, deletedAt: now - 31 * DAY }),
      base({ id: "legacy", deleted: true }), // deleted before the Bin existed: no time, not listed
      base({ id: "purged", deleted: true, deletedAt: now - DAY, purged: true }),
      base({ id: "cleared", noteHistory: [{ text: "old thought", at: now - DAY }, { text: "ancient", at: now - 40 * DAY }] }),
      base({ id: "fine", note: "keep" }),
    ];
    const out = binEntries(rows, now);
    expect(out.map((e) => e.key)).toEqual([`cleared@${now - DAY}`, "gone"]);
    expect(out[0]).toMatchObject({ type: "note", text: "old thought" });
  });
  it("a cleared comment that is back on the card is not listed", () => {
    expect(binEntries([base({ note: "same", noteHistory: [{ text: "same", at: 5 }] })], 6)).toEqual([]);
  });
  it("counts the days left", () => {
    expect(binDaysLeft(now, now)).toBe(30);
    expect(binDaysLeft(now - 29 * DAY - 1000, now)).toBe(1);
    expect(binDaysLeft(now - BIN_MS + 1, now)).toBe(1);
  });
  it("labels items", () => {
    expect(itemLabel({ kind: "voice" })).toBe("Voice note");
    expect(itemLabel({ kind: "link" })).toBe("Link");
    expect(itemLabel({})).toBe("Passage");
  });
});

describe("note history", () => {
  it("keeps a cleared comment, and drops it again when the text returns", () => {
    const cleared = nextNoteHistory(undefined, "my thought", undefined, 10)!;
    expect(cleared).toEqual([{ text: "my thought", at: 10 }]);
    expect(nextNoteHistory(cleared, undefined, "my thought", 20)).toEqual([]);
  });
  it("does nothing for an ordinary edit or an empty comment", () => {
    expect(nextNoteHistory(undefined, "a", "b", 1)).toBeUndefined();
    expect(nextNoteHistory(undefined, "   ", "", 1)).toBeUndefined();
    expect(nextNoteHistory(undefined, undefined, undefined, 1)).toBeUndefined();
  });
  it("keeps at most the last versions", () => {
    let history: ReturnType<typeof nextNoteHistory>;
    for (let i = 0; i < MAX_NOTE_VERSIONS + 5; i++) history = nextNoteHistory(history, `t${i}`, "", i);
    expect(history).toHaveLength(MAX_NOTE_VERSIONS);
    expect(history![history!.length - 1].text).toBe(`t${MAX_NOTE_VERSIONS + 4}`);
  });
});

describe("Bin through sync", () => {
  const dirs: string[] = [];
  afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
  const open = () => { const d = mkdtempSync(join(tmpdir(), "vellum-bin-")); dirs.push(d); return new Store(d); };

  it("a delete and a later restore both sync; an older restore does not undo a newer delete", () => {
    const store = open();
    const item = base({ id: "n1", note: "hello", updatedAt: 1 });
    store.apply([{ kind: "highlight", id: "n1", f: diffFields(undefined, item as never, 100) }]);
    const gone = { ...item, deleted: true, deletedAt: 200 };
    store.apply([{ kind: "highlight", id: "n1", f: diffFields(item as never, gone as never, 200) }]);
    let row = materialize<VaultItem>("n1", Object.fromEntries(Object.entries(JSON.parse((store.db.prepare("SELECT f FROM records WHERE id='n1'").get() as { f: string }).f))) as never);
    expect(row.deleted).toBe(true);
    expect(row.deletedAt).toBe(200);
    // a restore written before the deletion loses; one written after wins and clears deletedAt
    const back = { ...gone, deleted: false, deletedAt: undefined };
    store.apply([{ kind: "highlight", id: "n1", f: diffFields(gone as never, back as never, 150) }]);
    row = materialize("n1", JSON.parse((store.db.prepare("SELECT f FROM records WHERE id='n1'").get() as { f: string }).f));
    expect(row.deleted).toBe(true);
    store.apply([{ kind: "highlight", id: "n1", f: diffFields(gone as never, back as never, 300) }]);
    row = materialize("n1", JSON.parse((store.db.prepare("SELECT f FROM records WHERE id='n1'").get() as { f: string }).f));
    expect(row.deleted).toBe(false);
    expect(row.deletedAt).toBeUndefined();
    expect(row.note).toBe("hello");
    store.close();
  });
});
