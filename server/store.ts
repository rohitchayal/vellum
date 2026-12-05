import { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync, createReadStream } from "node:fs";
import { join } from "node:path";
import { FIELD_NAME, FILE_NAME, ID_NAME, isKind, mergeFields, type Change, type Fields, type Kind, type SyncRecord } from "../shared/sync";

/**
 * The durable store: one SQLite database (WAL, synchronous=FULL) plus book files on disk, named by their
 * SHA-256 so the same file is stored once. Nothing is ever hard-deleted by the app: deleting an entry
 * writes a tombstone field, and a record only leaves the database through the `purge` admin command.
 */

export const MAX_FILE_BYTES = 200 * 1024 * 1024;
export const MAX_FIELD_BYTES = 4 * 1024 * 1024;

export type Counts = { book: number; highlight: number; settings: number; figureInk: number; marginInk: number; files: number; seq: number };

export class Store {
  readonly db: DatabaseSync;
  readonly root: string;
  readonly filesDir: string;
  /** Called after a batch of writes was committed (the embedding worker listens here, so every writer is covered). */
  onChange: ((changed: number) => void) | null = null;

  constructor(root: string) {
    this.root = root;
    this.filesDir = join(root, "books");
    mkdirSync(this.filesDir, { recursive: true });
    this.db = new DatabaseSync(join(root, "vellum.db"));
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;");
    this.migrate();
  }

  /** Forward-only migrations, each run once inside a transaction (safe to start on existing data). */
  private migrate() {
    const version = (this.db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
    const steps: string[] = [
      `CREATE TABLE records (kind TEXT NOT NULL, id TEXT NOT NULL, f TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (kind, id)) WITHOUT ROWID;
       CREATE INDEX records_seq ON records (seq);
       CREATE TABLE files (book_id TEXT NOT NULL, name TEXT NOT NULL, sha256 TEXT NOT NULL, size INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (book_id, name)) WITHOUT ROWID;
       CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
       INSERT INTO meta VALUES ('seq', '0');`,
      // Capture keys for the iOS Shortcut: only a hash of each secret is kept; a key can be revoked.
      `CREATE TABLE capture_tokens (id TEXT PRIMARY KEY, label TEXT NOT NULL, hash TEXT NOT NULL, created_at INTEGER NOT NULL, last_used_at INTEGER, uses INTEGER NOT NULL DEFAULT 0, revoked_at INTEGER) WITHOUT ROWID;`,
    ];
    for (let i = version; i < steps.length; i++) {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        this.db.exec(steps[i]);
        this.db.exec(`PRAGMA user_version = ${i + 1}`);
        this.db.exec("COMMIT");
      } catch (error) {
        this.db.exec("ROLLBACK");
        throw error;
      }
    }
  }

  /** Identifies this lineage of the data. Devices that see it change (a restore from backup) push everything they hold again. */
  epoch(): string {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = 'epoch'").get() as { value: string } | undefined;
    return row?.value || this.newEpoch();
  }

  newEpoch(): string {
    const value = randomBytes(8).toString("hex");
    this.db.prepare("INSERT INTO meta (key, value) VALUES ('epoch', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(value);
    return value;
  }

  seq(): number {
    return Number((this.db.prepare("SELECT value FROM meta WHERE key = 'seq'").get() as { value: string }).value);
  }

  counts(): Counts {
    const by = (kind: Kind) => Number((this.db.prepare("SELECT COUNT(*) n FROM records WHERE kind = ?").get(kind) as { n: number }).n);
    return {
      book: by("book"),
      highlight: by("highlight"),
      settings: by("settings"),
      figureInk: by("figure-ink"),
      marginInk: by("margin-ink"),
      files: Number((this.db.prepare("SELECT COUNT(*) n FROM files").get() as { n: number }).n),
      seq: this.seq(),
    };
  }

  /** Validate and merge a batch of changes in one transaction. Returns how many records changed. */
  apply(changes: Change[], now = Date.now()): number {
    const get = this.db.prepare("SELECT f FROM records WHERE kind = ? AND id = ?");
    const put = this.db.prepare("INSERT INTO records (kind, id, f, seq) VALUES (?, ?, ?, ?) ON CONFLICT (kind, id) DO UPDATE SET f = excluded.f, seq = excluded.seq");
    const bump = this.db.prepare("UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'seq' RETURNING value");
    let changed = 0;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const change of changes) {
        const incoming = clean(change, now);
        if (!incoming) continue;
        const row = get.get(incoming.kind, incoming.id) as { f: string } | undefined;
        const current: Fields = row ? JSON.parse(row.f) : {};
        const { merged, changed: did } = mergeFields(current, incoming.f);
        if (!did && row) continue;
        const seq = Number((bump.get() as { value: string }).value);
        put.run(incoming.kind, incoming.id, JSON.stringify(merged), seq);
        changed++;
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    if (changed) { try { this.onChange?.(changed); } catch { /* a listener never fails a write */ } }
    return changed;
  }

  /** Records changed after `since`, oldest first. */
  pull(since: number, limit = 500): { records: SyncRecord[]; seq: number; more: boolean } {
    const rows = this.db.prepare("SELECT kind, id, f, seq FROM records WHERE seq > ? ORDER BY seq LIMIT ?").all(since, limit + 1) as { kind: Kind; id: string; f: string; seq: number }[];
    const more = rows.length > limit;
    const page = rows.slice(0, limit);
    return { records: page.map((row) => ({ kind: row.kind, id: row.id, f: JSON.parse(row.f), seq: row.seq })), seq: page.length ? page[page.length - 1].seq : since, more };
  }

  all(): SyncRecord[] {
    const out: SyncRecord[] = [];
    let since = 0;
    for (;;) {
      const page = this.pull(since, 1000);
      out.push(...page.records);
      since = page.seq;
      if (!page.more) return out;
    }
  }

  // ---- files ----
  private blobPath(sha: string): string {
    return join(this.filesDir, sha.slice(0, 2), sha);
  }

  /** Store a file under (book, name). The bytes are kept once per SHA-256 however many books use them. */
  putFile(bookId: string, name: string, data: Uint8Array, expectedSha?: string): { sha256: string; size: number; deduped: boolean } {
    if (!ID_NAME.test(bookId) || !FILE_NAME.test(name)) throw new StoreError("Bad file name.", 400);
    if (data.byteLength > MAX_FILE_BYTES) throw new StoreError("That file is too large.", 413);
    const sha256 = createHash("sha256").update(data).digest("hex");
    if (expectedSha && expectedSha !== sha256) throw new StoreError("Checksum mismatch.", 422);
    const path = this.blobPath(sha256);
    let deduped = true;
    if (!existsSync(path) || statSync(path).size !== data.byteLength) {
      deduped = false;
      mkdirSync(join(this.filesDir, sha256.slice(0, 2)), { recursive: true });
      const tmp = `${path}.${randomBytes(4).toString("hex")}.tmp`;
      writeFileSync(tmp, data, { flush: true });
      renameSync(tmp, path);
    }
    this.db.prepare("INSERT INTO files (book_id, name, sha256, size, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (book_id, name) DO UPDATE SET sha256 = excluded.sha256, size = excluded.size, updated_at = excluded.updated_at")
      .run(bookId, name, sha256, data.byteLength, Date.now());
    return { sha256, size: data.byteLength, deduped };
  }

  fileInfo(bookId: string, name: string): { sha256: string; size: number; path: string } | null {
    const row = this.db.prepare("SELECT sha256, size FROM files WHERE book_id = ? AND name = ?").get(bookId, name) as { sha256: string; size: number } | undefined;
    if (!row) return null;
    const path = this.blobPath(row.sha256);
    return existsSync(path) ? { ...row, path } : null;
  }

  openFile(path: string) {
    return createReadStream(path);
  }

  listFiles(): { book_id: string; name: string; sha256: string; size: number }[] {
    return this.db.prepare("SELECT book_id, name, sha256, size FROM files ORDER BY book_id, name").all() as never;
  }

  /** Whether the book's record carries the removed marker (set by the app when someone deletes it from the library). */
  isBookRemoved(bookId: string): boolean {
    const row = this.db.prepare("SELECT f FROM records WHERE kind = 'book' AND id = ?").get(bookId) as { f: string } | undefined;
    return row ? (JSON.parse(row.f) as Fields).deleted?.[0] === true : false;
  }

  /** Free a removed book's files (rows and any bytes no other book shares). The records stay: the removal and the Vault passages sync as usual. */
  deleteBookFiles(bookId: string): { files: number } {
    if (!ID_NAME.test(bookId)) throw new StoreError("Bad book id.", 400);
    if (!this.isBookRemoved(bookId)) throw new StoreError("That book is still in the library.", 409);
    const shas = (this.db.prepare("SELECT sha256 FROM files WHERE book_id = ?").all(bookId) as { sha256: string }[]).map((row) => row.sha256);
    const files = Number(this.db.prepare("DELETE FROM files WHERE book_id = ?").run(bookId).changes);
    for (const sha of new Set(shas)) {
      if (!this.db.prepare("SELECT 1 FROM files WHERE sha256 = ?").get(sha)) rmSync(this.blobPath(sha), { force: true });
    }
    return { files };
  }

  /** Admin only: remove everything about one book (records, file rows, and blobs no other book uses). Back up first. */
  purgeBook(bookId: string): { records: number; files: number } {
    this.db.exec("BEGIN IMMEDIATE");
    let records = 0;
    const blobs: string[] = [];
    try {
      const items = this.db.prepare("SELECT kind, id, f FROM records WHERE kind IN ('highlight', 'figure-ink', 'margin-ink')").all() as { kind: string; id: string; f: string }[];
      for (const row of items) {
        if ((JSON.parse(row.f) as Fields).bookId?.[0] === bookId) {
          this.db.prepare("DELETE FROM records WHERE kind = ? AND id = ?").run(row.kind, row.id);
          records++;
        }
      }
      records += Number(this.db.prepare("DELETE FROM records WHERE kind = 'book' AND id = ?").run(bookId).changes);
      for (const file of this.db.prepare("SELECT sha256 FROM files WHERE book_id = ?").all(bookId) as { sha256: string }[]) blobs.push(file.sha256);
      const files = Number(this.db.prepare("DELETE FROM files WHERE book_id = ?").run(bookId).changes);
      this.db.exec("COMMIT");
      for (const sha of new Set(blobs)) {
        const inUse = this.db.prepare("SELECT 1 FROM files WHERE sha256 = ?").get(sha);
        if (!inUse) rmSync(this.blobPath(sha), { force: true });
      }
      return { records, files };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  close() {
    this.db.close();
  }
}

export class StoreError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** Reject anything malformed; clamp write times to a little in the future. */
function clean(change: Change, now: number): Change | null {
  if (!change || !isKind(change.kind) || typeof change.id !== "string" || !ID_NAME.test(change.id) || typeof change.f !== "object" || !change.f) return null;
  const f: Fields = {};
  for (const [name, write] of Object.entries(change.f)) {
    if (!FIELD_NAME.test(name) || !Array.isArray(write) || typeof write[1] !== "number" || !Number.isFinite(write[1])) continue;
    const t = Math.min(Math.max(0, Math.round(write[1])), now + 5 * 60_000);
    const value = write[0] === undefined ? null : write[0];
    if (JSON.stringify(value).length > MAX_FIELD_BYTES) continue;
    f[name] = [value, t];
  }
  return Object.keys(f).length ? { kind: change.kind, id: change.id, f } : null;
}
