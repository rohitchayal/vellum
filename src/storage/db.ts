import { DEMO, DEMO_DB } from "../demo/demo";
import { openDB, type DBSchema, type IDBPDatabase, type IDBPObjectStore } from "idb";
import { BIN_MS, INBOX_ID, itemLabel, mergeOneField, nextNoteHistory, type VaultItem } from "../../shared/vault";
import type { FigureInk } from "../../shared/figures";
import type { MarginInk } from "../../shared/margins";
import type { PageRecord } from "../../shared/tagPages";
import { mergeNoteInk, type NoteInk } from "../../shared/noteInk";
import { enforceInkDeletions, mergeInkDeletions, type InkDeletions } from "../../shared/inkDeletion";
import { combineHighlightContent } from "../../shared/joinHighlights";
import { trackComment, preserveIntegratedComments } from "../../shared/commentIntegration";
import { isOneField } from "../../shared/vault";
import { migrateTagsField as migrateTags } from "../../shared/tagPages";
import type { ReadingSettings } from "../reader/prefs";
import { diffFields, type Fields, type Kind, type SyncRecord } from "../../shared/sync";
import { migratedId, migratable, questionFromHighlight, type AiQuestion } from "../../shared/questions";

export type Locator = { spineIndex: number; charOffset: number; chapterTitle: string; at?: number; device?: string; deviceId?: string; textOffset?: number };

export type BookRecord = {
  id: string;
  title: string;
  author: string;
  addedAt: number;
  wordCount: number;
  color: string;
  ink: string;
  progress: number;
  locator?: Locator;
  spine: { href: string; title: string; chars: number }[];
  toc: { title: string; href: string; spineIndex: number; anchor?: string; find?: string; nth?: number }[];
  coverMime?: string;
  /** A book that is only a title, author and cover so far (Apple Books shares nothing more): it waits for an EPUB to be added. */
  noFile?: boolean;
  /** The id the EPUB file would have made (its SHA-256), set when a file fills in a "no file yet" book, so the same file is not added twice. */
  sha?: string;
  kind?: "book" | "article" | "pdf";
  url?: string;
  /** PDF: number of pages (from the file; filled in on first open when the server could not read it). */
  pages?: number;
  /** PDF: size of book.pdf in bytes and the name it was added under. */
  fileSize?: number;
  fileName?: string;
  /** PDF added on the server (Share sheet): title/pages not yet checked by pdf.js on a device. */
  metaFrom?: "server" | "device";
  siteName?: string;
  /** A Library article opened in Vellum and loaded with readable text (when, ms). From then on it lives in the Library (Unread until 5%), not the Inbox. */
  openedAt?: number;
  /** An article sent back to the Inbox from the Library (when, ms). Back in the Inbox until opened again. */
  returnedAt?: number;
  /** Marked read (true) or unread (false) by hand; unset means "decided by how far you got". */
  read?: boolean;
  /** Tombstone: removed from the library. Kept (small) so the removal reaches the other devices; Vault passages stay. */
  deleted?: boolean;
};

/** A highlight is a Vault item: quote, source, location, note, saved answer. */
export type Highlight = VaultItem;
export type { AiClip } from "../../shared/vault";

export type ChapterSummary = { key: string; bookId: string; spineIndex: number; summary: string; createdAt: number };

export type Settings = ReadingSettings;

/** A local change waiting to reach the server: field writes for a record, or a file to upload. */
export type OutboxItem =
  | { key: string; type: "record"; kind: Kind; id: string; f: Fields }
  | { key: string; type: "file"; bookId: string; name: string };

interface Schema extends DBSchema {
  outbox: { key: string; value: OutboxItem };
  meta: { key: string; value: unknown };
  books: { key: string; value: BookRecord };
  highlights: { key: string; value: Highlight; indexes: { bookId: string } };
  blobs: { key: string; value: ArrayBuffer };
  kv: { key: string; value: Settings };
  summaries: { key: string; value: ChapterSummary; indexes: { bookId: string } };
  figures: { key: string; value: FigureInk; indexes: { bookId: string } };
  margins: { key: string; value: MarginInk; indexes: { bookId: string } };
  pages: { key: string; value: PageRecord };
  questions: { key: string; value: AiQuestion; indexes: { itemId: string } };
}

let dbPromise: Promise<IDBPDatabase<Schema>> | null = null;

function db() {
  if (!dbPromise) {
    dbPromise = openDB<Schema>(DEMO ? DEMO_DB : "vellum", 7, {
      upgrade(database, oldVersion) {
        if (oldVersion < 1) {
          database.createObjectStore("books");
          const highlights = database.createObjectStore("highlights");
          highlights.createIndex("bookId", "bookId");
          database.createObjectStore("blobs");
          database.createObjectStore("kv");
        }
        if (oldVersion < 2) {
          const summaries = database.createObjectStore("summaries");
          summaries.createIndex("bookId", "bookId");
        }
        if (oldVersion < 3) {
          database.createObjectStore("outbox");
          database.createObjectStore("meta");
        }
        if (oldVersion < 4) {
          const figures = database.createObjectStore("figures");
          figures.createIndex("bookId", "bookId");
        }
        if (oldVersion < 5) {
          const margins = database.createObjectStore("margins");
          margins.createIndex("bookId", "bookId");
        }
        if (oldVersion < 6) database.createObjectStore("pages");
        if (oldVersion < 7) {
          const questions = database.createObjectStore("questions");
          questions.createIndex("itemId", "itemId");
        }
      },
    });
  }
  return dbPromise;
}

// ---- sync bookkeeping ----

let clockOffset = 0;
/** Writes are stamped with the server's clock (this device's clock plus the last measured difference). */
export function setClockOffset(ms: number) {
  clockOffset = Math.abs(ms) > 2000 ? ms : 0;
}
export function stamp(): number {
  return Date.now() + clockOffset;
}

const writeListeners = new Set<() => void>();
/** Called after every local write that has something to send. */
export function onLocalWrite(listener: () => void): () => void {
  writeListeners.add(listener);
  return () => writeListeners.delete(listener);
}
function wrote() {
  for (const listener of writeListeners) listener();
}

type Stores = "books" | "highlights" | "kv" | "figures" | "margins" | "pages" | "questions";
const RECORD_STORE: Record<Kind, Stores> = { book: "books", highlight: "highlights", settings: "kv", "figure-ink": "figures", "margin-ink": "margins", page: "pages", question: "questions" };

/** Merge field writes into the outbox entry for a record (newer write per field wins). Run inside a transaction that includes "outbox". */
async function queueFields(outbox: IDBPObjectStore<Schema, ["outbox"] | ["outbox", ...Stores[]], "outbox", "readwrite">, kind: Kind, id: string, f: Fields) {
  if (!Object.keys(f).length) return;
  const key = `record:${kind}:${id}`;
  const existing = (await outbox.get(key)) as Extract<OutboxItem, { type: "record" }> | undefined;
  const merged: Fields = { ...(existing?.f || {}) };
  for (const [name, write] of Object.entries(f)) {
    if (kind === "highlight" && name === "inkDeleted" && merged[name]?.[0] && write[0]) {
      merged[name] = [mergeInkDeletions(merged[name][0] as InkDeletions, write[0] as InkDeletions), Math.max(merged[name][1], write[1])];
    } else if (!merged[name] || write[1] >= merged[name][1]) merged[name] = write;
  }
  await outbox.put({ key, type: "record", kind, id, f: merged }, key);
}

export async function queueFile(bookId: string, name: string): Promise<void> {
  const key = `file:${bookId}/${name}`;
  await (await db()).put("outbox", { key, type: "file", bookId, name }, key);
  wrote();
}

export async function outboxItems(): Promise<OutboxItem[]> {
  return (await db()).getAll("outbox");
}

export async function outboxCount(): Promise<number> {
  return (await db()).count("outbox");
}

/** After a successful push: drop what was sent, unless it was changed again meanwhile. */
export async function clearSent(sent: OutboxItem[]): Promise<void> {
  const database = await db();
  const tx = database.transaction("outbox", "readwrite");
  for (const item of sent) {
    const now = (await tx.store.get(item.key)) as OutboxItem | undefined;
    if (!now) continue;
    if (item.type === "file" || now.type === "file") {
      await tx.store.delete(item.key);
      continue;
    }
    const left: Fields = {};
    for (const [name, write] of Object.entries(now.f)) {
      const was = item.f[name];
      if (!was || was[1] !== write[1] || JSON.stringify(was[0]) !== JSON.stringify(write[0])) left[name] = write;
    }
    if (Object.keys(left).length) await tx.store.put({ ...now, f: left }, item.key);
    else await tx.store.delete(item.key);
  }
  await tx.done;
}

export async function getMeta<T>(key: string): Promise<T | undefined> {
  return (await (await db()).get("meta", key)) as T | undefined;
}

export async function setMeta(key: string, value: unknown): Promise<void> {
  await (await db()).put("meta", value, key);
}

/** Apply records pulled from the server. A field with a newer pending local write is kept; everything else takes the server's value. */
export async function applyRemote(records: SyncRecord[]): Promise<{ books: boolean; highlights: boolean; settings: boolean; figures: boolean; margins: boolean; pages: boolean; questions: boolean }> {
  const touched = { books: false, highlights: false, settings: false, figures: false, margins: false, pages: false, questions: false };
  if (!records.length) return touched;
  const database = await db();
  const tx = database.transaction(["books", "highlights", "kv", "figures", "margins", "pages", "questions", "outbox"], "readwrite");
  for (const record of records) {
    const store = RECORD_STORE[record.kind];
    if (!store) continue;
    const pending = (await tx.objectStore("outbox").get(`record:${record.kind}:${record.id}`)) as Extract<OutboxItem, { type: "record" }> | undefined;
    const key = record.kind === "settings" ? "settings" : record.id;
    const local = ((await tx.objectStore(store).get(key)) as Record<string, unknown> | undefined) || (record.kind === "settings" ? undefined : { id: record.id });
    const row: Record<string, unknown> = { ...(local || {}) };
    let changed = !local;
    for (const [name, [value, t]] of Object.entries(record.f)) {
      const mine = pending?.f[name];
      if (record.kind === "highlight" && name === "noteInk" && (Array.isArray(row.noteInk) || Array.isArray(value))) {
        const union = mergeNoteInk(row.noteInk as NoteInk[] | undefined, Array.isArray(value) ? value as NoteInk[] : []);
        if (union.length && JSON.stringify(row.noteInk) !== JSON.stringify(union)) { row.noteInk = union; changed = true; }
        continue;
      }
      if (record.kind === "highlight" && name === "inkDeleted" && value) {
        const deleted = mergeInkDeletions(row.inkDeleted as InkDeletions | undefined, value as InkDeletions);
        if (JSON.stringify(row.inkDeleted) !== JSON.stringify(deleted)) { row.inkDeleted = deleted; changed = true; }
        continue;
      }
      if (mine && mine[1] > t) continue;
      if (value === null || value === undefined) {
        if (name in row) { delete row[name]; changed = true; }
      } else if (JSON.stringify(row[name]) !== JSON.stringify(value)) {
        row[name] = value;
        changed = true;
      }
    }
    if (record.kind === "highlight" && row.inkDeleted && !row.purged) {
      const previousInk = JSON.stringify([row.ink ?? null, row.noteInk ?? null, row.voice ?? null, row.inkDeleted]);
      enforceInkDeletions(row as never as Highlight);
      if (previousInk !== JSON.stringify([row.ink ?? null, row.noteInk ?? null, row.voice ?? null, row.inkDeleted])) changed = true;
    }
    if (!changed) continue;
    await (tx.objectStore(store) as IDBPObjectStore<Schema, ["books", "highlights", "kv", "figures", "margins", "pages", "questions", "outbox"], Stores, "readwrite">).put(row as never, key as never);
    if (record.kind === "book") touched.books = true;
    else if (record.kind === "highlight") touched.highlights = true;
    else if (record.kind === "figure-ink") touched.figures = true;
    else if (record.kind === "margin-ink") touched.margins = true;
    else if (record.kind === "page") touched.pages = true;
    else if (record.kind === "question") touched.questions = true;
    else touched.settings = true;
  }
  await tx.done;
  return touched;
}

/** Queue every local record and file, stamped with when each was last changed (settings get t=1 so any server value wins). Used once on first sync and after a server restore. */
export async function enqueueEverything(): Promise<number> {
  const database = await db();
  let count = 0;
  const tx = database.transaction(["books", "highlights", "kv", "figures", "margins", "pages", "questions", "outbox"], "readwrite");
  const outbox = tx.objectStore("outbox");
  const queueAll = async (kind: Kind, id: string, row: Record<string, unknown>, t: number) => {
    await queueFields(outbox as never, kind, id, diffFields(undefined, row, t));
    count++;
  };
  for (const book of await tx.objectStore("books").getAll()) await queueAll("book", book.id, book as never, book.addedAt || 1);
  for (const item of await tx.objectStore("highlights").getAll()) await queueAll("highlight", item.id, item as never, item.updatedAt || item.createdAt || 1);
  for (const item of await tx.objectStore("figures").getAll()) await queueAll("figure-ink", item.id, item as never, item.updatedAt || item.createdAt || 1);
  for (const item of await tx.objectStore("margins").getAll()) await queueAll("margin-ink", item.id, item as never, item.updatedAt || item.createdAt || 1);
  for (const item of await tx.objectStore("pages").getAll()) await queueAll("page", item.id, item as never, item.updatedAt || item.createdAt || 1);
  for (const item of await tx.objectStore("questions").getAll()) await queueAll("question", item.id, item as never, item.updatedAt || item.createdAt || 1);
  const settings = await tx.objectStore("kv").get("settings");
  if (settings) await queueAll("settings", "settings", settings as never, 1);
  await tx.done;
  wrote();
  return count;
}

// ---- books, highlights, settings ----

export async function listBooks(): Promise<BookRecord[]> {
  const all = await (await db()).getAll("books");
  return all.filter((book) => !book.deleted).sort((a, b) => b.addedAt - a.addedAt);
}

/** Every record, removed ones included (sync and clean-up need to see them). */
export async function listAllBooks(): Promise<BookRecord[]> {
  return (await db()).getAll("books");
}

export async function getBook(id: string): Promise<BookRecord | undefined> {
  const row = await (await db()).get("books", id);
  return row && !row.deleted ? row : undefined;
}

/** Including a removed one (adding the same file again brings it back). */
export async function getBookRaw(id: string): Promise<BookRecord | undefined> {
  return (await db()).get("books", id);
}

/**
 * Remove a book or article from the library. The record stays as a small tombstone (title, author, kind, link) so the
 * removal syncs and the Vault can still name the source; its passages are kept, stamped with the source's name.
 */
export async function removeBook(id: string): Promise<BookRecord | undefined> {
  const database = await db();
  const book = (await database.get("books", id)) as BookRecord | undefined;
  if (!book || book.deleted) return book;
  const marks = (await database.getAllFromIndex("highlights", "bookId", id)).filter((row) => !row.deleted);
  for (const row of marks) {
    if (row.sourceTitle && row.sourceAuthor !== undefined && row.sourceKind) continue;
    await putHighlight({ ...row, sourceTitle: row.sourceTitle || book.title, sourceAuthor: row.sourceAuthor ?? book.author, sourceKind: row.sourceKind || (book.kind === "pdf" ? "book" : book.kind) || "book", url: row.url || book.url, updatedAt: Date.now() });
  }
  const next: BookRecord = { ...book, deleted: true, spine: [], toc: [], locator: undefined, read: undefined };
  const tx = database.transaction(["books", "outbox"], "readwrite");
  await tx.objectStore("books").put(next, id);
  await queueFields(tx.objectStore("outbox") as never, "book", id, diffFields(book as never, next as never, stamp()));
  // Anything still waiting to upload this book's files is moot.
  for (const key of await tx.objectStore("outbox").getAllKeys()) if (String(key).startsWith(`file:${id}/`)) await tx.objectStore("outbox").delete(key);
  await tx.done;
  wrote();
  return next;
}

/** Drop a book's local blob copies (the OPFS copies are removed by storage/files). */
export async function deleteBlobsOf(id: string): Promise<void> {
  const database = await db();
  const tx = database.transaction("blobs", "readwrite");
  for (const key of await tx.store.getAllKeys()) if (String(key).startsWith(`${id}/`)) await tx.store.delete(key);
  await tx.done;
}

export async function putBook(book: BookRecord): Promise<void> {
  const database = await db();
  const tx = database.transaction(["books", "outbox"], "readwrite");
  const before = (await tx.objectStore("books").get(book.id)) as Record<string, unknown> | undefined;
  await tx.objectStore("books").put(book, book.id);
  await queueFields(tx.objectStore("outbox") as never, "book", book.id, diffFields(before, book as never, stamp()));
  await tx.done;
  wrote();
}

/** Change some fields of a stored book (reading position) without touching the rest. */
export async function patchBook(id: string, patch: Partial<BookRecord>): Promise<BookRecord | undefined> {
  const database = await db();
  const tx = database.transaction(["books", "outbox"], "readwrite");
  const before = (await tx.objectStore("books").get(id)) as BookRecord | undefined;
  if (!before) { await tx.done; return undefined; }
  const next = { ...before, ...patch };
  await tx.objectStore("books").put(next, id);
  await queueFields(tx.objectStore("outbox") as never, "book", id, diffFields(before as never, next as never, stamp()));
  await tx.done;
  wrote();
  return next;
}

export async function putBlob(key: string, data: ArrayBuffer): Promise<void> {
  await (await db()).put("blobs", data, key);
}

export async function getBlob(key: string): Promise<ArrayBuffer | undefined> {
  return (await db()).get("blobs", key);
}

const live = (rows: Highlight[]) => rows.filter((row) => !row.deleted);

export async function listHighlights(bookId: string): Promise<Highlight[]> {
  const rows = await (await db()).getAllFromIndex("highlights", "bookId", bookId);
  return live(rows).sort((a, b) => a.createdAt - b.createdAt);
}

export async function putHighlight(highlight: Highlight, options: { silent?: boolean } = {}): Promise<void> {
  const database = await db();
  const tx = database.transaction(["highlights", "outbox"], "readwrite");
  const before = (await tx.objectStore("highlights").get(highlight.id)) as Highlight | undefined;
  const row: Highlight = { ...highlight };
  // Callers hold copies that may predate the history; never let a stale copy erase it.
  if (row.noteHistory === undefined && before?.noteHistory) row.noteHistory = before.noteHistory;
  if (before?.noteInk?.length && !row.purged) row.noteInk = mergeNoteInk(before.noteInk, row.noteInk);
  enforceInkDeletions(row, before?.inkDeleted);
  // Suggestions and the reader's decisions have their own transactional writer. Ordinary saves of an older
  // copy of a note (for example from the note composer) must neither erase nor restore them.
  if (before && !row.purged) {
    // A stale copy must not forget a transcript that was already moved into the comment.
    // If that copy changed the comment, bring the transcripts it never saw into its text.
    if (before.commentIntegration) {
      const body = isOneField(before) || before.kind === "voice" ? "text" : "note";
      if ((highlight[body] || "") !== (before[body] || "")) {
        const preserved = preserveIntegratedComments(before, highlight, row);
        row.note = preserved.note;
        row.text = preserved.text;
        if (preserved.commentTimeline !== undefined) row.commentTimeline = preserved.commentTimeline;
        if (preserved.note === undefined) {
          if (highlight.note === undefined) delete row.note;
        }
      }
      row.commentIntegration = before.commentIntegration;
    }
    Object.assign(row, trackComment(before, row, stamp()));
  } else if (!before) {
    Object.assign(row, trackComment(undefined, row, stamp()));
  }
  if (before) {
    row.suggestedTags = before.suggestedTags;
    row.handledTagSuggestions = before.handledTagSuggestions;
    if (before.marginTranscription !== undefined) row.marginTranscription = before.marginTranscription;
    else delete row.marginTranscription;
  }
  // A comment that is cleared is kept as a version (recoverable from the Bin); one that comes back stops being "cleared".
  if (before && !row.deleted) {
    const history = nextNoteHistory(row.noteHistory, before.note, row.note, Date.now());
    if (history !== row.noteHistory && JSON.stringify(history) !== JSON.stringify(row.noteHistory)) row.noteHistory = history;
  }
  await tx.objectStore("highlights").put(row, row.id);
  await queueFields(tx.objectStore("outbox") as never, "highlight", row.id, diffFields(before, row as never, stamp()));
  await tx.done;
  wrote();
  if ((before?.note || "").trim() && !(row.note || "").trim() && !row.deleted && !options.silent) announce("vellum:note-cleared", { id: row.id, text: before!.note });
}

/** Change only what `update` changes, on the latest stored copy, in one transaction. */
export async function mutateHighlight(id: string, update: (current: Highlight) => Highlight | null, options: { silent?: boolean; includeDeleted?: boolean } = {}): Promise<Highlight | undefined> {
  const database = await db();
  const tx = database.transaction(["highlights", "outbox"], "readwrite");
  const before = (await tx.objectStore("highlights").get(id)) as Highlight | undefined;
  if (!before || before.purged || (before.deleted && !options.includeDeleted)) {
    await tx.done;
    return undefined;
  }
  const changed = update(before);
  if (!changed) {
    await tx.done;
    return before;
  }
  const row: Highlight = { ...trackComment(before, { ...changed, id: before.id }, stamp()) };
  if (before.noteInk?.length) row.noteInk = mergeNoteInk(before.noteInk, row.noteInk);
  enforceInkDeletions(row, before.inkDeleted);
  if (before && !row.deleted) {
    const history = nextNoteHistory(row.noteHistory, before.note, row.note, Date.now());
    if (history !== row.noteHistory && JSON.stringify(history) !== JSON.stringify(row.noteHistory)) row.noteHistory = history;
  }
  await tx.objectStore("highlights").put(row, row.id);
  await queueFields(tx.objectStore("outbox") as never, "highlight", row.id, diffFields(before, row as never, stamp()));
  await tx.done;
  wrote();
  if ((before.note || "").trim() && !(row.note || "").trim() && !row.deleted && !options.silent) announce("vellum:note-cleared", { id: row.id, text: before.note });
  return row;
}

/**
 * One-field notes (ERE-22): an Inbox idea or quote with a separate comment gets the comment merged into its body
 * (text, blank line, comment). Synced like any edit and safe to run again. Nothing is removed, so there is no
 * Undo toast and no Bin version. Returns how many cards changed.
 */
export async function migrateOneField(): Promise<number> {
  const database = await db();
  const rows = (await database.getAllFromIndex("highlights", "bookId", INBOX_ID)) as Highlight[];
  if (!rows.some((row) => mergeOneField(row))) return 0;
  const tx = database.transaction(["highlights", "outbox"], "readwrite");
  let changed = 0;
  for (const row of rows) {
    const before = (await tx.objectStore("highlights").get(row.id)) as Highlight | undefined;
    const next = before && mergeOneField(before);
    if (!before || !next) continue;
    await tx.objectStore("highlights").put(next, next.id);
    await queueFields(tx.objectStore("outbox") as never, "highlight", next.id, diffFields(before, next as never, stamp()));
    changed++;
  }
  await tx.done;
  if (changed) wrote();
  return changed;
}

/**
 * The hashtag in the text is the only tag: notes linked through the old tags field get those written as hashtags
 * at the end of their comment (or text), and the field is cleared. Saved as a normal edit, so it syncs.
 */
export async function migrateTagsField(): Promise<number> {
  const database = await db();
  const rows = (await database.getAll("highlights")) as Highlight[];
  if (!rows.some((row) => migrateTags(row))) return 0;
  const tx = database.transaction(["highlights", "outbox"], "readwrite");
  let changed = 0;
  for (const row of rows) {
    const before = (await tx.objectStore("highlights").get(row.id)) as Highlight | undefined;
    const next = before && migrateTags(before);
    if (!before || !next) continue;
    await tx.objectStore("highlights").put(next, next.id);
    await queueFields(tx.objectStore("outbox") as never, "highlight", next.id, diffFields(before, next as never, stamp()));
    changed++;
  }
  await tx.done;
  if (changed) wrote();
  return changed;
}

/** Join highlights in one transaction: save all combined content and move the other pieces to the Bin together. */
export async function joinStoredHighlights(primaryId: string, otherIds: string[], range: Pick<Highlight, "start" | "end" | "text" | "prefix" | "suffix" | "cfi">): Promise<Highlight | undefined> {
  const database = await db();
  const tx = database.transaction(["highlights", "outbox"], "readwrite");
  try {
    const store = tx.objectStore("highlights");
    const before = (await store.get(primaryId)) as Highlight | undefined;
    const others: Highlight[] = [];
    for (const id of otherIds) {
      const other = (await store.get(id)) as Highlight | undefined;
      if (!other) throw new Error("join-cancelled");
      others.push(other);
    }
    if (!before) throw new Error("join-cancelled");
    let next: Highlight = { ...before };
    for (const item of [before, ...others]) {
      if (item.deleted || item.purged || item.start < range.start || item.end > range.end || item.mergedInto) throw new Error("join-cancelled");
    }
    for (const other of others) {
      const combined = combineHighlightContent(next, other);
      if (!combined) throw new Error("join-cancelled");
      next = combined;
    }
    next = { ...next, ...range, id: before.id, updatedAt: Date.now() };
    const row: Highlight = { ...trackComment(before, next, stamp()) };
    if (before.noteInk?.length) row.noteInk = mergeNoteInk(before.noteInk, row.noteInk);
    enforceInkDeletions(row, before.inkDeleted);
    await store.put(row, row.id);
    await queueFields(tx.objectStore("outbox") as never, "highlight", row.id, diffFields(before as never, row as never, stamp()));
    for (const other of others) {
      const removed: Highlight = { ...other, deleted: true, deletedAt: Date.now(), mergedInto: before.id };
      await store.put(removed, other.id);
      await queueFields(tx.objectStore("outbox") as never, "highlight", other.id, diffFields(other as never, removed as never, stamp()));
    }
    await tx.done;
    wrote();
    return row;
  } catch (error) {
    try { tx.abort(); } catch { /* already finished */ }
    await tx.done.catch(() => undefined);
    if (error instanceof Error && error.message === "join-cancelled") return undefined;
    throw error;
  }
}

/** Tell the Undo toast (and tests) that something was just removed. */
function announce(name: string, detail: unknown) {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(name, { detail }));
}

/** Includes deleted cards so converting margin ink again never recreates a card the reader removed. */
export async function listBookHighlightsIncludingDeleted(bookId: string): Promise<Highlight[]> {
  return (await (await db()).getAllFromIndex("highlights", "bookId", bookId)) as Highlight[];
}

export async function listAllHighlights(): Promise<Highlight[]> {
  return live(await (await db()).getAll("highlights"));
}

/** Keep the server's time of the last comment edit for notes that have not yet been combined. */
export async function rememberCommentTimes(records: { id: string; at: number }[]): Promise<void> {
  if (!records.length) return;
  const database = await db();
  const tx = database.transaction("meta", "readwrite");
  await Promise.all(records.map((r) => tx.store.put(r.at, "comment-time:" + r.id)));
  await tx.done;
}

export async function commentTime(id: string): Promise<number | undefined> {
  return getMeta<number>("comment-time:" + id);
}

export async function getHighlight(id: string): Promise<Highlight | undefined> {
  const row = await (await db()).get("highlights", id);
  return row && !row.deleted ? row : undefined;
}

/** Including a deleted one (import needs to know). */
export async function getHighlightRaw(id: string): Promise<Highlight | undefined> {
  return (await db()).get("highlights", id);
}

/** Deleting moves it to the Bin: a tombstone with the time it happened, which syncs like any other write. */
export async function deleteHighlight(id: string, options: { silent?: boolean } = {}): Promise<void> {
  const database = await db();
  const tx = database.transaction(["highlights", "outbox"], "readwrite");
  const before = (await tx.objectStore("highlights").get(id)) as Highlight | undefined;
  let gone = false;
  if (before && !before.deleted) {
    const next = { ...before, deleted: true, deletedAt: Date.now() };
    await tx.objectStore("highlights").put(next, id);
    await queueFields(tx.objectStore("outbox") as never, "highlight", id, diffFields(before as never, next as never, stamp()));
    gone = true;
  }
  await tx.done;
  wrote();
  if (gone && !options.silent) announce("vellum:deleted", { id, label: itemLabel(before!) });
}

/** Everything the Bin can show: deleted items and items with cleared comments (read only when the Bin opens). */
export async function listBinSource(): Promise<Highlight[]> {
  const rows = await (await db()).getAll("highlights");
  const since = Date.now() - BIN_MS;
  return rows.filter((row) => !row.purged && (row.deleted ? Boolean(row.deletedAt && row.deletedAt > since) : Boolean(row.noteHistory?.length)));
}

/** Put a deleted item back. The write is newer than the deletion, so every device brings it back. */
export async function restoreHighlight(id: string): Promise<Highlight | undefined> {
  const database = await db();
  const tx = database.transaction(["highlights", "outbox"], "readwrite");
  const before = (await tx.objectStore("highlights").get(id)) as Highlight | undefined;
  let next: Highlight | undefined;
  if (before?.deleted) {
    next = { ...before, deleted: false, deletedAt: undefined, updatedAt: Date.now() };
    await tx.objectStore("highlights").put(next, id);
    await queueFields(tx.objectStore("outbox") as never, "highlight", id, diffFields(before as never, next as never, stamp()));
  }
  await tx.done;
  wrote();
  return next;
}

/** Bring back a cleared comment. If the card has a comment now, the restored text goes in front of it (nothing is overwritten). */
export async function restoreNoteVersion(id: string, at: number): Promise<Highlight | undefined> {
  const before = await (await db()).get("highlights", id);
  const version = before?.noteHistory?.find((v) => v.at === at);
  if (!before || before.deleted || !version) return undefined;
  const note = before.note?.trim() ? `${version.text}\n\n${before.note}` : version.text;
  const next = { ...before, note, noteHistory: (before.noteHistory || []).filter((v) => v.at !== at), updatedAt: Date.now() };
  await putHighlight(next);
  return next;
}

/** Delete for good from the Bin: hidden on every device. (The server's backups still hold a copy until they rotate out.) */
export async function purgeHighlight(id: string, noteAt?: number): Promise<void> {
  const database = await db();
  const tx = database.transaction(["highlights", "outbox"], "readwrite");
  const before = (await tx.objectStore("highlights").get(id)) as Highlight | undefined;
  if (before) {
    const next: Highlight = noteAt === undefined ? { ...before, purged: true } : { ...before, noteHistory: (before.noteHistory || []).filter((v) => v.at !== noteAt) };
    await tx.objectStore("highlights").put(next, id);
    await queueFields(tx.objectStore("outbox") as never, "highlight", id, diffFields(before as never, next as never, stamp()));
  }
  await tx.done;
  wrote();
}

export async function getSummary(bookId: string, spineIndex: number): Promise<ChapterSummary | undefined> {
  return (await db()).get("summaries", `${bookId}:${spineIndex}`);
}

export async function putSummary(summary: ChapterSummary): Promise<void> {
  await (await db()).put("summaries", summary, summary.key);
}

export async function getSettings(): Promise<Settings> {
  return (await (await db()).get("kv", "settings")) || { theme: "light", fontSize: 20, view: "grid" };
}

export async function putSettings(settings: Settings): Promise<void> {
  const database = await db();
  const tx = database.transaction(["kv", "outbox"], "readwrite");
  const before = (await tx.objectStore("kv").get("settings")) as Record<string, unknown> | undefined;
  await tx.objectStore("kv").put(settings, "settings");
  await queueFields(tx.objectStore("outbox") as never, "settings", "settings", diffFields(before, settings as never, stamp()));
  await tx.done;
  wrote();
}

/** Whether this browser still holds the data (a quick look, used after storage was cleared). */
export async function localCounts(): Promise<{ books: number; highlights: number }> {
  const database = await db();
  return { books: await database.count("books"), highlights: await database.count("highlights") };
}

export async function sha256(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("").slice(0, 20);
}

// ---- ink on figures ----

/** The figures of one book that carry ink (cleared ones included only if asked). */
export async function listFigureInk(bookId: string): Promise<FigureInk[]> {
  return (await (await db()).getAllFromIndex("figures", "bookId", bookId)).filter((row) => !row.deleted && row.strokes?.length);
}

export async function getFigureInk(id: string): Promise<FigureInk | undefined> {
  return (await db()).get("figures", id);
}

/** Save one figure's ink. Strokes are one field: the last writer wins for the whole drawing (erase and clear rewrite it). */
export async function putFigureInk(ink: FigureInk): Promise<void> {
  const database = await db();
  const tx = database.transaction(["figures", "outbox"], "readwrite");
  const before = (await tx.objectStore("figures").get(ink.id)) as Record<string, unknown> | undefined;
  await tx.objectStore("figures").put(ink, ink.id);
  await queueFields(tx.objectStore("outbox") as never, "figure-ink", ink.id, diffFields(before, ink as never, stamp()));
  await tx.done;
  wrote();
}

// ---- ink in the margins (margin mode) ----

/** One book's margin notes (erased ones left out). */
export async function listMarginInk(bookId: string): Promise<MarginInk[]> {
  return (await (await db()).getAllFromIndex("margins", "bookId", bookId)).filter((row) => !row.deleted && row.strokes?.length);
}

/** Every margin and figure note, for the JSON export. */
export async function listAllInk(): Promise<{ figures: FigureInk[]; margins: MarginInk[] }> {
  const database = await db();
  const [figures, margins] = await Promise.all([database.getAll("figures"), database.getAll("margins")]);
  return { figures: figures.filter((row) => !row.deleted && row.strokes?.length), margins: margins.filter((row) => !row.deleted && row.strokes?.length) };
}

export async function getMarginInk(id: string): Promise<MarginInk | undefined> {
  return (await db()).get("margins", id);
}

/** Save a margin note (an erased one is kept as a tombstone with no strokes, so the erase syncs). */
export async function putMarginInk(ink: MarginInk): Promise<void> {
  const database = await db();
  const tx = database.transaction(["margins", "outbox"], "readwrite");
  const before = (await tx.objectStore("margins").get(ink.id)) as Record<string, unknown> | undefined;
  await tx.objectStore("margins").put(ink, ink.id);
  await queueFields(tx.objectStore("outbox") as never, "margin-ink", ink.id, diffFields(before, ink as never, stamp()));
  await tx.done;
  wrote();
}

// ---- tag pages ----

export async function listPages(): Promise<PageRecord[]> {
  return (await (await db()).getAll("pages")).filter((page) => !page.deleted);
}

export async function getPage(id: string): Promise<PageRecord | undefined> {
  return (await db()).get("pages", id);
}

/** Confirm or remove a suggestion in one transaction, starting from the latest stored copy of the note. */
export async function resolveTagSuggestion(id: string, original: string, action: "confirm" | "remove"): Promise<Highlight | undefined> {
  const { confirmSuggestion, removeSuggestion } = await import("../../shared/tagSuggestions");
  const { pageId, pageKey } = await import("../../shared/tagPages");
  const database = await db();
  const tx = database.transaction(["highlights", "pages", "outbox"], "readwrite");
  const highlights = tx.objectStore("highlights");
  const before = await highlights.get(id);
  let next: Highlight | undefined;
  if (before && !before.deleted && !before.purged) {
    const patch = action === "confirm" ? confirmSuggestion(before, original) : removeSuggestion(before, original);
    if (patch) {
      next = { ...before, ...patch, updatedAt: Date.now() };
      if (action === "confirm") {
        const history = nextNoteHistory(next.noteHistory, before.note, next.note, Date.now());
        if (history !== next.noteHistory) next.noteHistory = history;
      }
      await highlights.put(next, id);
      await queueFields(tx.objectStore("outbox") as never, "highlight", id, diffFields(before as never, next as never, stamp()));
      if (action === "confirm") {
        const pages = tx.objectStore("pages");
        const target = await pages.get(pageId(pageKey(original)));
        if (target && !target.deleted && ((target.hidden || []).includes(id) || (target.dismissed || []).includes(id))) {
          const hidden = (target.hidden || []).filter((x) => x !== id);
          const dismissed = (target.dismissed || []).filter((x) => x !== id);
          const page = { ...target, hidden: hidden.length ? hidden : undefined, dismissed: dismissed.length ? dismissed : undefined, updatedAt: Date.now() };
          await pages.put(page, page.id);
          await queueFields(tx.objectStore("outbox") as never, "page", page.id, diffFields(target as never, page as never, stamp()));
        }
      }
    } else next = before;
  }
  await tx.done;
  wrote();
  return next;
}

/**
 * Save a changed note from the latest local copy. Used by tag-page linking so a stale screen cannot replace
 * newer comment text. When remember is set, that tag is recorded as handled and is not suggested again.
 */
export async function updateHighlightTags(id: string, update: (current: Highlight) => Partial<Highlight>, remember?: string): Promise<Highlight | undefined> {
  const database = await db();
  const tx = database.transaction(["highlights", "outbox"], "readwrite");
  const highlights = tx.objectStore("highlights");
  const before = await highlights.get(id);
  let next: Highlight | undefined;
  if (before && !before.deleted && !before.purged) {
    next = { ...before, ...update(before), suggestedTags: before.suggestedTags, handledTagSuggestions: before.handledTagSuggestions, updatedAt: Date.now() };
    if (remember) {
      next.handledTagSuggestions = [...new Set([...(before.handledTagSuggestions || []), remember])];
      const rest = (before.suggestedTags || []).filter((s) => s.tag !== remember);
      next.suggestedTags = rest.length ? rest : undefined;
    }
    const history = nextNoteHistory(next.noteHistory, before.note, next.note, Date.now());
    if (history !== next.noteHistory) next.noteHistory = history;
    await highlights.put(next, id);
    await queueFields(tx.objectStore("outbox") as never, "highlight", id, diffFields(before as never, next as never, stamp()));
  }
  await tx.done;
  wrote();
  return next;
}

/** Save a page (its blocks and card order); only the fields that changed are queued for sync. */
export async function putPage(page: PageRecord): Promise<void> {
  const database = await db();
  const tx = database.transaction(["pages", "outbox"], "readwrite");
  const before = (await tx.objectStore("pages").get(page.id)) as Record<string, unknown> | undefined;
  // Cluster names are written by the server; an older page editor copy keeps the latest ones.
  if (before) {
    page = { ...page, suggestedTag: before.suggestedTag as boolean | undefined, tagClusters: before.tagClusters as PageRecord["tagClusters"] };
  }
  await tx.objectStore("pages").put(page, page.id);
  await queueFields(tx.objectStore("outbox") as never, "page", page.id, diffFields(before, page as never, stamp()));
  await tx.done;
  wrote();
}

// ---- AI questions (offline queue) ----

function announceQuestions() {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("vellum:questions"));
}

/** Every AI question not dismissed or saved, oldest first. */
export async function listQuestions(): Promise<AiQuestion[]> {
  const rows = await (await db()).getAll("questions");
  return rows.filter((row) => !row.deleted).sort((a, b) => a.createdAt - b.createdAt);
}

export async function getQuestionRaw(id: string): Promise<AiQuestion | undefined> {
  return (await db()).get("questions", id);
}

/** Save an AI question (a new one, an answer, or a tombstone); only changed fields are queued for sync. */
export async function putQuestion(question: AiQuestion): Promise<void> {
  const database = await db();
  const tx = database.transaction(["questions", "outbox"], "readwrite");
  const before = (await tx.objectStore("questions").get(question.id)) as AiQuestion | undefined;
  const row = { ...question, updatedAt: Date.now() };
  await tx.objectStore("questions").put(row, row.id);
  await queueFields(tx.objectStore("outbox") as never, "question", row.id, diffFields(before as never, row as never, stamp()));
  await tx.done;
  wrote();
  announceQuestions();
}

/** Dismiss (or finish saving) an AI question: a tombstone, so it leaves every device. */
export async function deleteQuestion(id: string): Promise<void> {
  const before = await (await db()).get("questions", id);
  if (!before || before.deleted) return;
  await putQuestion({ ...before, deleted: true, deletedAt: Date.now() });
}

/**
 * #question highlights move into the AI queue. Each gets a queued question with the id `migrated-q-<highlight id>`,
 * so every device makes the same record and it is never duplicated; only once that record is stored is the
 * highlight tombstoned through the normal delete path. Safe to run again at any time.
 */
export async function migrateQuestionHighlights(): Promise<number> {
  const database = await db();
  const rows = ((await database.getAll("highlights")) as Highlight[]).filter(migratable);
  let moved = 0;
  for (const h of rows) {
    const id = migratedId(h.id);
    const existing = await database.get("questions", id);
    // Already moved (here or on another device): never bring back one that was answered and saved or dismissed.
    if (!existing) await putQuestion(questionFromHighlight(h));
    if (!(await database.get("questions", id))) continue;
    await deleteHighlight(h.id, { silent: true });
    moved++;
  }
  if (moved && typeof window !== "undefined") window.dispatchEvent(new CustomEvent("vellum:synced", { detail: { highlights: true } }));
  return moved;
}

/**
 * Rename a tag page everywhere, in one transaction: #old / [[old]] in every note (comments, Inbox notes, handwriting
 * and voice transcripts, old tags field), the writing on every tag page, and the page record itself (moved to the new
 * id, or merged into an existing page of the new name). The old page record stays as a deleted tombstone so other
 * devices drop it on sync. Every change is queued for sync like a normal edit.
 */
export async function renameTagPage(oldName: string, newName: string): Promise<{ notes: number; merged: boolean; key: string }> {
  const { pageKey, pageId, renameTagInText, renameTagInNote, renamePageRecords } = await import("../../shared/tagPages");
  const oldKey = pageKey(oldName);
  const key = pageKey(newName);
  const database = await db();
  const tx = database.transaction(["highlights", "pages", "outbox"], "readwrite");
  const outbox = tx.objectStore("outbox") as never;
  const now = Date.now();
  let notes = 0;
  const highlights = tx.objectStore("highlights");
  for (const row of await highlights.getAll()) {
    const patch = renameTagInNote(row, oldKey, newName);
    const hasSuggestion = oldKey !== key && (row.suggestedTags || []).some((s) => pageKey(s.tag) === oldKey);
    const hasDecision = oldKey !== key && (row.handledTagSuggestions || []).some((s) => pageKey(s) === oldKey);
    if (!patch && !hasSuggestion && !hasDecision) continue;
    const next: Highlight = { ...row, ...patch, updatedAt: patch ? now : row.updatedAt };
    if (hasDecision) next.handledTagSuggestions = [...new Set((row.handledTagSuggestions || []).map((s) => pageKey(s) === oldKey ? key : s))];
    if (hasSuggestion) next.suggestedTags = (row.suggestedTags || []).map((s) => pageKey(s.tag) === oldKey ? { ...s, tag: key } : s);
    await highlights.put(next, row.id);
    await queueFields(outbox, "highlight", row.id, diffFields(row as never, next as never, stamp()));
    if (!row.deleted && (patch || hasSuggestion)) notes++;
  }
  const pages = tx.objectStore("pages");
  for (const row of await pages.getAll()) {
    if (row.id === pageId(oldKey) || row.id === pageId(key)) continue;
    let changed = false;
    const body = row.body.map((entry) => {
      if (entry.t !== "b") return entry;
      const text = renameTagInText(entry.text, oldKey, newName);
      if (text === entry.text) return entry;
      changed = true;
      return { ...entry, text };
    });
    if (!changed) continue;
    const next = { ...row, body, updatedAt: now };
    await pages.put(next, next.id);
    await queueFields(outbox, "page", next.id, diffFields(row as never, next as never, stamp()));
  }
  const old = (await pages.get(pageId(oldKey))) as PageRecord | undefined;
  const target = key === oldKey ? undefined : ((await pages.get(pageId(key))) as PageRecord | undefined);
  const result = renamePageRecords(old, target, oldName, newName, now);
  await pages.put(result.next, result.next.id);
  await queueFields(outbox, "page", result.next.id, diffFields((result.next.id === old?.id ? old : target) as never, result.next as never, stamp()));
  if (result.tombstone) {
    await pages.put(result.tombstone, result.tombstone.id);
    await queueFields(outbox, "page", result.tombstone.id, diffFields(old as never, result.tombstone as never, stamp()));
  }
  await tx.done;
  wrote();
  return { notes, merged: result.merged, key };
}
