import { clearSent, applyRemote, rememberCommentTimes, enqueueEverything, getMeta, listAllBooks, listBooks, onLocalWrite, outboxCount, outboxItems, queueFile, setClockOffset, setMeta, type OutboxItem } from "../storage/db";
import { hasLocalBytes, loadLocalBytes, removeLocalFiles } from "../storage/files";
import { ALL_BOOK_FILES, contentNames } from "../library/importArticle";
import { noteChanged } from "./vectors";
import { HttpError, deleteRemoteFiles, listRemoteFiles, request, setEnabled, uploadFile } from "./remote";
import type { Change, SyncRecord } from "../../shared/sync";

/**
 * Offline-first sync. IndexedDB stays the fast copy; every write also lands in an outbox (inside the same
 * transaction), and this engine drains it to the server, then pulls what other devices changed.
 * A failed round retries with backoff; nothing in the outbox is dropped until the server has acknowledged it.
 */

export type SyncState = "off" | "synced" | "syncing" | "pending" | "offline" | "signin" | "error";
export type SyncInfo = { state: SyncState; pending: number; lastSync: number | null; message: string };

let info: SyncInfo = { state: "off", pending: 0, lastSync: null, message: "" };
const listeners = new Set<() => void>();
let started = false;
let running = false;
let again = false;
let failures = 0;
let timer = 0;
let debounce = 0;
let disabled = false;
let lastError: "offline" | "signin" | "error" | null = null;
/** Notes went to or came from the server this round: meaning-search vectors may be new. */
let notesMoved = false;

export const subscribe = (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); };
export const getInfo = () => info;

function publish(patch: Partial<SyncInfo>) {
  info = { ...info, ...patch };
  for (const listener of listeners) listener();
}

function derive(pending: number): SyncState {
  if (lastError === "signin") return "signin";
  if (typeof navigator !== "undefined" && navigator.onLine === false) return "offline";
  if (lastError === "offline") return "offline";
  if (lastError === "error") return "error";
  if (running) return "syncing";
  return pending > 0 ? "pending" : "synced";
}

async function refresh() {
  const pending = await outboxCount().catch(() => 0);
  publish({ pending, state: info.state === "off" ? "off" : derive(pending) });
}

type Status = { enabled: boolean; serverTime?: number; epoch?: string; seq?: number };

async function probe(): Promise<Status> {
  const response = await request("/api/sync/status", { timeout: 15_000 });
  if (!response.ok || !(response.headers.get("content-type") || "").includes("json")) return { enabled: false };
  const status = (await response.json()) as Status;
  if (status.serverTime) setClockOffset(status.serverTime - Date.now());
  return status;
}

async function post(body: unknown): Promise<{ serverTime: number; records?: SyncRecord[]; seq?: number; more?: boolean; commentTimes?: { id: string; at: number }[] }> {
  const response = await request("/api/sync", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!response.ok) throw new HttpError(response.status, `sync failed (${response.status})`);
  const out = await response.json();
  if (out.serverTime) setClockOffset(out.serverTime - Date.now());
  return out;
}

async function pushFiles(items: Extract<OutboxItem, { type: "file" }>[]) {
  for (const item of items) {
    const bytes = await loadLocalBytes(item.bookId, item.name);
    if (!bytes) {
      // The file is not readable on this device right now. Leave it queued so a later pass can upload it.
      continue;
    }
    try {
      await uploadFile(item.bookId, item.name, bytes);
    } catch (error) {
      // A file the server will never accept (too large, bad name) must not hold back everything else.
      // Still leave it in the outbox: dropping it was how an article could sync its metadata without its HTML.
      if (!(error instanceof HttpError) || ![400, 413, 422].includes(error.status)) throw error;
      await setMeta("skipped", [...((await getMeta<string[]>("skipped")) || []), `${item.bookId}/${item.name}: ${error.message}`].slice(-20));
      continue;
    }
    await clearSent([item]);
    await refresh();
  }
}

/** If this device still has a book or article the server does not, queue it for upload. */
async function backfillMissingFiles() {
  const remote = await listRemoteFiles();
  const have = new Set(remote.map((file) => `${file.book_id}/${file.name}`));
  for (const book of await listBooks()) {
    if ((book as { deleted?: boolean }).deleted) continue;
    for (const name of contentNames(book)) {
      if (have.has(`${book.id}/${name}`)) continue;
      if (await hasLocalBytes(book.id, name)) await queueFile(book.id, name);
    }
  }
}

/**
 * Books removed from the library (here or on another device): free their files on this device and, once the removal
 * has reached the server, on the server too. Safe to repeat, and it catches up after being offline.
 */
async function reapRemovedBooks() {
  const gone = (await listAllBooks()).filter((book) => book.deleted);
  if (!gone.length) return;
  const remote = new Set((await listRemoteFiles()).map((file) => file.book_id));
  const pending = new Set((await outboxItems()).flatMap((item) => (item.type === "record" && item.kind === "book" ? [item.id] : [])));
  for (const book of gone) {
    for (const name of ALL_BOOK_FILES) {
      if (await hasLocalBytes(book.id, name)) { await removeLocalFiles(book.id); break; }
    }
    // Only once the server has the removal (a tombstone still waiting in the outbox must go first).
    if (remote.has(book.id) && !pending.has(book.id)) await deleteRemoteFiles(book.id);
  }
}

async function pushRecords(items: Extract<OutboxItem, { type: "record" }>[]) {
  let batch: Extract<OutboxItem, { type: "record" }>[] = [];
  let size = 0;
  const send = async (rows: typeof batch) => {
    const changes: Change[] = rows.map((item) => ({ kind: item.kind, id: item.id, f: item.f }));
    try {
      await post({ changes, pull: false });
    } catch (error) {
      // Too big in one go: halve it. A single record that is still refused stays queued and shows as a sync problem.
      if (error instanceof HttpError && error.status === 413 && rows.length > 1) {
        const half = Math.ceil(rows.length / 2);
        await send(rows.slice(0, half));
        await send(rows.slice(half));
        return;
      }
      throw error;
    }
    if (rows.some((row) => row.kind === "highlight")) notesMoved = true;
    await clearSent(rows);
  };
  const flush = async () => {
    if (!batch.length) return;
    await send(batch);
    batch = [];
    size = 0;
    await refresh();
  };
  for (const item of items) {
    const bytes = JSON.stringify(item.f).length;
    if (batch.length >= 200 || (size + bytes > 1_500_000 && batch.length)) await flush();
    batch.push(item);
    size += bytes;
  }
  await flush();
}

/** One-time catch-up for devices that synced past question records before the questions store existed. */
const QUESTIONS_BACKFILL = "vellum.questionsBackfilled.v1";

async function backfillQuestions(): Promise<boolean> {
  if (await getMeta<boolean>(QUESTIONS_BACKFILL)) return false;
  let since = 0;
  let touched = false;
  for (;;) {
    const page = await post({ since, limit: 500, changes: [] });
    const questions = (page.records || []).filter((record) => record.kind === "question");
    if (questions.length) {
      const result = await applyRemote(questions);
      touched ||= result.questions;
    }
    const next = page.seq ?? since;
    if (!page.more) break;
    if (next <= since) break;
    since = next;
  }
  // Only after every page arrived, so an offline failure retries next time.
  await setMeta(QUESTIONS_BACKFILL, true);
  return touched;
}

const COMMENT_HISTORY = "vellum.commentHistory.v1";
async function pull() {
  let history = !(await getMeta<boolean>(COMMENT_HISTORY));
  let since = (await getMeta<number>("cursor")) || 0;
  const touched = { books: false, highlights: false, settings: false, pages: false, questions: false };
  for (;;) {
    const page = await post({ since, limit: 500, changes: [], ...(history ? { commentHistory: true } : {}) });
    const records = page.records || [];
    if (page.commentTimes?.length) await rememberCommentTimes(page.commentTimes);
    if (history && !page.more && page.commentTimes) {
      await setMeta(COMMENT_HISTORY, true);
      history = false;
    }
    const result = await applyRemote(records);
    touched.books ||= result.books;
    touched.highlights ||= result.highlights;
    touched.settings ||= result.settings;
    touched.pages ||= result.pages;
    touched.questions ||= result.questions;
    if (result.figures) window.dispatchEvent(new CustomEvent("vellum:figures"));
    if (result.margins) window.dispatchEvent(new CustomEvent("vellum:margins"));
    since = page.seq ?? since;
    await setMeta("cursor", since);
    if (!page.more) break;
  }
  if (touched.highlights) notesMoved = true;
  if (touched.books || touched.highlights || touched.settings || touched.pages || touched.questions) window.dispatchEvent(new CustomEvent("vellum:synced", { detail: touched }));
}

async function cycle() {
  if (running) { again = true; return; }
  running = true;
  window.clearTimeout(timer);
  try {
    lastError = null;
    publish({ state: "syncing" });
    const status = await probe();
    setEnabled(status.enabled);
    if (!status.enabled) { disabled = true; publish({ state: "off" }); return; }
    // First sync on this device, or the server's data was restored from a backup: send everything held here.
    const known = await getMeta<string>("epoch");
    const cursor = (await getMeta<number>("cursor")) || 0;
    if (known !== status.epoch || cursor > (status.seq || 0)) {
      await enqueueEverything();
      await setMeta("cursor", 0);
      await setMeta("epoch", status.epoch);
    }
    do {
      again = false;
      await backfillMissingFiles();
      const items = await outboxItems();
      await pushFiles(items.filter((item): item is Extract<OutboxItem, { type: "file" }> => item.type === "file"));
      await pushRecords(items.filter((item): item is Extract<OutboxItem, { type: "record" }> => item.type === "record"));
      await pull();
      const questionsBackfilled = await backfillQuestions();
      if (questionsBackfilled) {
        window.dispatchEvent(new CustomEvent("vellum:questions"));
        window.dispatchEvent(new CustomEvent("vellum:synced", { detail: { questions: true } }));
      }
      await reapRemovedBooks();
    } while (again);
    failures = 0;
    lastError = null;
    if (notesMoved) { notesMoved = false; noteChanged(); }
    publish({ lastSync: Date.now(), message: "" });
  } catch (error) {
    failures++;
    if (error instanceof HttpError && error.status === 401) lastError = "signin";
    else if (error instanceof HttpError) lastError = "error";
    else lastError = navigator.onLine === false || (error instanceof TypeError) || (error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError")) ? "offline" : "error";
    publish({ message: error instanceof Error ? error.message : "" });
    if (lastError !== "signin") timer = window.setTimeout(() => void cycle(), Math.min(300_000, 2000 * 2 ** Math.min(failures - 1, 8)) + Math.random() * 500);
  } finally {
    running = false;
    await refresh();
    if (again && !lastError) window.setTimeout(() => void cycle(), 50);
  }
}

/** Ask for a sync soon (a burst of writes becomes one round). */
export function syncSoon(delay = 1200) {
  if (!started || disabled) return;
  window.clearTimeout(debounce);
  debounce = window.setTimeout(() => void cycle(), delay);
  void refresh();
}

export function syncNow(): Promise<void> {
  failures = 0;
  lastError = null;
  return cycle();
}

export function startSync() {
  if (started) return;
  started = true;
  onLocalWrite(() => syncSoon());
  const wake = () => { if (document.visibilityState === "visible") { failures = 0; void cycle(); } };
  window.addEventListener("online", () => { failures = 0; void cycle(); });
  window.addEventListener("offline", () => void refresh());
  window.addEventListener("focus", wake);
  window.addEventListener("pageshow", wake);
  document.addEventListener("visibilitychange", wake);
  window.setInterval(() => { if (document.visibilityState === "visible" && !running && !disabled && info.state !== "signin") void cycle(); }, 25_000);
  void cycle();
  noteChanged(6000);
}
