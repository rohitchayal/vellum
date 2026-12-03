// @vitest-environment node
import { describe, expect, it, afterEach } from "vitest";
import { mkdtempSync, rmSync, readdirSync, existsSync, statSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Store } from "../server/store";
import { createBackup, listBackups, prune, restoreBackup, selectKeep, verifyBackup } from "../server/backup";
import { diffFields, materialize, mergeFields } from "../shared/sync";

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "vellum-test-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe("field merge", () => {
  it("keeps the newer write per field, so two devices editing different fields both survive", () => {
    const a = mergeFields({}, { note: ["from ipad", 100], answer: [null, 100] }).merged;
    const b = mergeFields(a, { tags: ["x", 150], note: ["older", 50] }).merged;
    expect(materialize("h", b)).toEqual({ id: "h", note: "from ipad", tags: "x" });
    // same field: newest wins whichever order they arrive in
    const x = mergeFields(mergeFields({}, { note: ["one", 10] }).merged, { note: ["two", 20] }).merged;
    const y = mergeFields(mergeFields({}, { note: ["two", 20] }).merged, { note: ["one", 10] }).merged;
    expect(x).toEqual(y);
    // an exact tie keeps what is stored (the server orders writes; devices then take its value)
    const p = mergeFields(mergeFields({}, { note: ["a", 5] }).merged, { note: ["b", 5] }).merged;
    expect(p.note[0]).toBe("a");
  });
  it("a tombstone is a field and loses to a later write only on other fields", () => {
    const m = mergeFields(mergeFields({}, { text: ["quote", 1] }).merged, { deleted: [true, 9], note: ["late edit", 12] }).merged;
    expect(materialize("h", m)).toMatchObject({ deleted: true, note: "late edit", text: "quote" });
  });
  it("diffFields finds changed, added and removed fields", () => {
    expect(diffFields({ id: "1", a: 1, b: [1], c: "x" }, { id: "1", a: 1, b: [1, 2], d: true }, 7)).toEqual({ b: [[1, 2], 7], c: [null, 7], d: [true, 7] });
  });
});

describe("store", () => {
  it("applies batches idempotently and pulls by cursor", () => {
    const s = new Store(tmp());
    const change = { kind: "highlight" as const, id: "h1", f: { text: ["hello", 10] as [unknown, number], bookId: ["b1", 10] as [unknown, number] } };
    expect(s.apply([change])).toBe(1);
    expect(s.apply([change])).toBe(0);
    s.apply([{ kind: "highlight", id: "h1", f: { note: ["n", 20] } }, { kind: "book", id: "b1", f: { title: ["T", 1] } }]);
    const first = s.pull(0);
    expect(first.records.map((r) => `${r.kind}:${r.id}`)).toEqual(["highlight:h1", "book:b1"]);
    expect(first.records[0].f).toMatchObject({ text: ["hello", 10], note: ["n", 20] });
    expect(s.pull(first.seq).records).toEqual([]);
    s.apply([{ kind: "book", id: "b1", f: { title: ["T2", 5] } }]);
    expect(s.pull(first.seq).records.map((r) => r.id)).toEqual(["b1"]);
    s.close();
  });
  it("rejects malformed changes and clamps future clocks", () => {
    const s = new Store(tmp());
    const now = 1_000_000;
    expect(s.apply([{ kind: "nope" as never, id: "x", f: { a: [1, 1] } }, { kind: "book", id: "bad id!", f: { a: [1, 1] } }, { kind: "book", id: "ok", f: { "bad-field": [1, 1], good: [1, 9e15] } }], now)).toBe(1);
    expect(s.all()[0].f.good[1]).toBe(now + 5 * 60_000);
    s.close();
  });
  it("stores each file once by SHA-256 and serves it back", () => {
    const root = tmp();
    const s = new Store(root);
    const bytes = new TextEncoder().encode("an epub, pretend");
    const one = s.putFile("book-a", "book.epub", bytes);
    const two = s.putFile("book-b", "book.epub", bytes);
    expect(one.deduped).toBe(false);
    expect(two.deduped).toBe(true);
    expect(one.sha256).toBe(two.sha256);
    const blobs = readdirSync(join(root, "books"), { recursive: true }).filter((f) => !String(f).includes(".tmp") && String(f).length > 40);
    expect(blobs).toHaveLength(1);
    expect(s.fileInfo("book-b", "book.epub")?.size).toBe(bytes.length);
    expect(() => s.putFile("../x", "book.epub", bytes)).toThrow();
    const before = readdirSync(join(root, "books"), { recursive: true }).filter((f) => !String(f).includes(".tmp") && String(f).length > 40);
    expect(() => s.putFile("book-c", "book.epub", bytes, "0".repeat(64))).toThrow(/Checksum mismatch/);
    const after = readdirSync(join(root, "books"), { recursive: true }).filter((f) => !String(f).includes(".tmp") && String(f).length > 40);
    expect(after).toEqual(before);
    s.close();
  });
  it("reopens existing data and keeps migrating forward safely", () => {
    const root = tmp();
    const s = new Store(root);
    s.apply([{ kind: "book", id: "b", f: { title: ["Kept", 1] } }]);
    s.close();
    const again = new Store(root);
    expect(again.all()[0].f.title[0]).toBe("Kept");
    expect(again.db.prepare("PRAGMA journal_mode").get()).toMatchObject({ journal_mode: "wal" });
    again.close();
  });
  it("purge removes one book's records and its unshared files", () => {
    const s = new Store(tmp());
    s.apply([{ kind: "book", id: "t", f: { title: ["Test", 1] } }, { kind: "highlight", id: "h", f: { bookId: ["t", 1] } }, { kind: "highlight", id: "k", f: { bookId: ["real", 1] } }, { kind: "book", id: "real", f: { title: ["Real", 1] } }]);
    s.putFile("t", "book.epub", new Uint8Array([1, 2, 3]));
    s.putFile("real", "book.epub", new Uint8Array([9, 9]));
    expect(s.purgeBook("t")).toEqual({ records: 2, files: 1 });
    expect(s.all().map((r) => r.id).sort()).toEqual(["k", "real"]);
    expect(s.fileInfo("real", "book.epub")).not.toBeNull();
    s.close();
  });
});

describe("backups", () => {
  it("a backup restores to the same data and verifies, even while the live database is open", () => {
    const root = tmp();
    const s = new Store(root);
    for (let i = 0; i < 50; i++) s.apply([{ kind: "highlight", id: `h${i}`, f: { text: [`quote ${i}`, i + 1], bookId: ["b", 1] } }]);
    s.apply([{ kind: "book", id: "b", f: { title: ["Book", 1] } }, { kind: "settings", id: "settings", f: { theme: ["dark", 1] } }]);
    s.putFile("b", "book.epub", new Uint8Array(5000).fill(7));
    s.putFile("b", "cover", new Uint8Array(100).fill(3));
    const backups = join(tmp(), "backups");
    const made = createBackup(root, backups, new Date("2026-12-02T03:30:00Z"));
    expect(made.manifest.counts).toMatchObject({ highlight: 50, book: 1, settings: 1, files: 2 });
    expect(made.manifest.sha256s).toHaveLength(2);
    const listed = spawnSync("tar", ["-tzf", made.path], { encoding: "utf8" }).stdout;
    expect(listed).toContain("vellum.db.gz");
    expect(listed).not.toMatch(/\bbooks\//);
    // changes after the backup are not in it
    s.apply([{ kind: "highlight", id: "later", f: { text: ["x", 99] } }]);
    const verified = verifyBackup(made.path);
    expect(verified.counts).toMatchObject({ highlight: 50, book: 1, files: 2 });
    const target = join(tmp(), "restored");
    restoreBackup(made.path, target);
    const restored = new Store(target);
    expect(restored.all().filter((r) => r.kind === "highlight")).toHaveLength(50);
    expect(restored.all().find((r) => r.id === "h7")?.f.text[0]).toBe("quote 7");
    const info = restored.fileInfo("b", "book.epub")!;
    expect(info.size).toBe(5000);
    restored.close();
    s.close();
    expect(() => restoreBackup(made.path, target)).toThrow(/not empty/);
  });
  it("a damaged backup is refused", () => {
    const root = tmp();
    const s = new Store(root);
    s.apply([{ kind: "book", id: "b", f: { title: ["Book", 1] } }]);
    s.putFile("b", "book.epub", new Uint8Array(300).fill(1));
    s.close();
    const made = createBackup(root, join(tmp(), "bk"));
    const raw = new DatabaseSync(":memory:");
    raw.close();
    // corrupt the archive
    const fs = require("node:fs") as typeof import("node:fs");
    const buf = fs.readFileSync(made.path);
    buf[Math.floor(buf.length / 2)] ^= 0xff;
    fs.writeFileSync(made.path, buf);
    expect(() => verifyBackup(made.path)).toThrow();
  });
  it("keeps 14 daily and 8 weekly", () => {
    const dir = tmp();
    const s = new Store(dir);
    s.close();
    const backups = join(dir, "bk");
    const start = new Date("2026-06-01T03:30:00Z").getTime();
    // 200 nightly backups (cheap: tiny db) plus a second one on some days
    for (let i = 0; i < 200; i++) createBackup(dir, backups, new Date(start + i * 86_400_000));
    createBackup(dir, backups, new Date(start + 199 * 86_400_000 + 3600_000));
    expect(listBackups(backups)).toHaveLength(201);
    const removed = prune(backups);
    const left = listBackups(backups);
    expect(left).toHaveLength(14 + 8);
    expect(removed).toHaveLength(201 - 22);
    // the newest 14 days are all there, newest first
    expect(left[0].time.toISOString()).toBe(new Date(start + 199 * 86_400_000 + 3600_000).toISOString());
    expect(selectKeep(left).size).toBe(22);
    expect(existsSync(join(backups, left[0].name))).toBe(true);
  }, 60_000);

  it("stores an unchanged file once across backups, as a hard link when possible", () => {
    const root = tmp();
    const s = new Store(root);
    s.apply([{ kind: "book", id: "b", f: { title: ["Book", 1] } }]);
    s.putFile("b", "book.epub", new Uint8Array(80_000).fill(11));
    const backups = join(tmp(), "backups");
    const one = createBackup(root, backups, new Date("2026-12-01T03:30:00Z"));
    const two = createBackup(root, backups, new Date("2026-12-02T03:30:00Z"));
    const sha = one.manifest.sha256s![0];
    const shared = join(backups, "blobs", sha.slice(0, 2), sha);
    const live = s.fileInfo("b", "book.epub")!.path;
    expect(one.manifest.sha256s).toEqual(two.manifest.sha256s);
    expect(readdirSync(join(backups, "blobs", sha.slice(0, 2))).filter((name) => !name.endsWith(".tmp"))).toHaveLength(1);
    expect(statSync(shared).ino).toBe(statSync(live).ino);
    expect(statSync(shared).nlink).toBeGreaterThanOrEqual(2);
    expect(statSync(one.path).size).toBeLessThan(16_384);
    expect(statSync(two.path).size).toBeLessThan(16_384);
    const target = join(tmp(), "from-second");
    restoreBackup(two.path, target);
    expect(statSync(new Store(target).fileInfo("b", "book.epub")!.path).size).toBe(80_000);
    s.close();
  });

  it("pruning an old snapshot never deletes a blob still named by a kept backup or the live store", () => {
    const root = tmp();
    const s = new Store(root);
    s.apply([{ kind: "book", id: "b", f: { title: ["Book", 1] } }]);
    const backups = join(tmp(), "bk");
    s.putFile("b", "book.epub", new Uint8Array(1000).fill(1));
    const first = createBackup(root, backups, new Date("2026-01-01T03:30:00Z"));
    const shaA = first.manifest.sha256s![0];
    s.putFile("b", "book.epub", new Uint8Array(1000).fill(2));
    const start = new Date("2026-06-01T03:30:00Z").getTime();
    let last = first;
    for (let i = 0; i < 80; i++) last = createBackup(root, backups, new Date(start + i * 86_400_000));
    const shaB = last.manifest.sha256s![0];
    expect(shaA).not.toBe(shaB);
    expect(existsSync(join(backups, "blobs", shaA.slice(0, 2), shaA))).toBe(true);
    const removed = prune(backups, root);
    expect(removed).toContain("vellum-20260101-033000.tar.gz");
    expect(existsSync(join(backups, "blobs", shaA.slice(0, 2), shaA))).toBe(false);
    expect(existsSync(join(backups, "blobs", shaB.slice(0, 2), shaB))).toBe(true);
    const target = join(tmp(), "restored-pruned");
    restoreBackup(last.path, target);
    const restored = new Store(target);
    expect(restored.fileInfo("b", "book.epub")!.sha256).toBe(shaB);
    restored.close();
    s.close();
  }, 60_000);

  it("still restores a tarball that embeds the books tree", () => {
    const root = tmp();
    const s = new Store(root);
    s.apply([{ kind: "book", id: "b", f: { title: ["Legacy", 1] } }]);
    s.putFile("b", "book.epub", new Uint8Array(400).fill(9));
    const stage = join(tmp(), "old-stage");
    mkdirSync(stage);
    const live = new DatabaseSync(join(root, "vellum.db"));
    live.exec("PRAGMA busy_timeout = 5000");
    live.exec(`VACUUM INTO '${join(stage, "vellum.db").replace(/'/g, "''")}'`);
    live.close();
    const dbSha = createHash("sha256").update(readFileSync(join(stage, "vellum.db"))).digest("hex");
    writeFileSync(join(stage, "manifest.json"), JSON.stringify({ createdAt: "2026-11-01T00:00:00.000Z", schema: 1, dbSha256: dbSha, counts: { book: 1, files: 1 }, blobs: 1 }));
    const old = join(tmp(), "vellum-20261101-000000.tar.gz");
    const packed = spawnSync("tar", ["-czf", old, "-C", stage, "vellum.db", "manifest.json", "-C", root, "books"]);
    expect(packed.status).toBe(0);
    const target = join(tmp(), "from-old");
    const result = restoreBackup(old, target);
    expect(result.counts).toMatchObject({ book: 1, files: 1 });
    expect(new Store(target).fileInfo("b", "book.epub")!.size).toBe(400);
    s.close();
  });
});

describe("removing a book from the library", () => {
  it("frees the files only once the book is marked removed, and keeps the records and shared bytes", () => {
    const root = tmp();
    const s = new Store(root);
    const bytes = new TextEncoder().encode("shared book bytes");
    s.putFile("book-a", "book.epub", bytes);
    s.putFile("book-b", "book.epub", bytes);
    s.apply([{ kind: "book", id: "book-a", f: { title: ["A", 1] } }, { kind: "book", id: "book-b", f: { title: ["B", 1] } }]);
    expect(() => s.deleteBookFiles("book-a")).toThrow(/still in the library/);
    s.apply([{ kind: "book", id: "book-a", f: { deleted: [true, 5] } }]);
    expect(s.deleteBookFiles("book-a")).toEqual({ files: 1 });
    expect(s.fileInfo("book-a", "book.epub")).toBeNull();
    // The other book still has the same bytes.
    expect(s.fileInfo("book-b", "book.epub")).not.toBeNull();
    expect(s.counts().book).toBe(2);
    // Repeating is harmless; a book put back (deleted cleared) is protected again.
    expect(s.deleteBookFiles("book-a")).toEqual({ files: 0 });
    s.apply([{ kind: "book", id: "book-a", f: { deleted: [null, 9] } }]);
    expect(() => s.deleteBookFiles("book-a")).toThrow();
    s.apply([{ kind: "book", id: "book-b", f: { deleted: [true, 10] } }]);
    s.deleteBookFiles("book-b");
    expect(s.listFiles()).toEqual([]);
    expect(readdirSync(join(root, "books")).flatMap((d) => readdirSync(join(root, "books", d))).length).toBe(0);
  });
});
