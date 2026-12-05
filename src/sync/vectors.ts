import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import { VectorMatrix, floatsFromBase64, fromBase64, normalizeQuery } from "../../shared/meaning";
import { request, whenProbed } from "./remote";

/**
 * Meaning search, device side. The server makes one vector per note; this keeps a copy in its own small
 * IndexedDB ("vellum-vectors", apart from the notes so it can never touch them) and ranks against it locally.
 * Nothing here runs until the first meaning search or a sync that changed notes, and it never blocks either.
 */

interface Schema extends DBSchema {
  vec: { key: string; value: Uint8Array };
  meta: { key: string; value: unknown };
  queries: { key: string; value: { v: Float32Array; at: number } };
}

let dbPromise: Promise<IDBPDatabase<Schema>> | null = null;
const db = () => (dbPromise ||= openDB<Schema>("vellum-vectors", 1, {
  upgrade(database) {
    database.createObjectStore("vec");
    database.createObjectStore("meta");
    database.createObjectStore("queries");
  },
}));

let matrix: VectorMatrix | null = null;
let loading: Promise<VectorMatrix | null> | null = null;
let pulling: Promise<void> | null = null;
let lastCheck = 0;
let timer = 0;

/** The vectors in memory (read from IndexedDB on first use, then kept until a pull changes them). */
export function getMatrix(): Promise<VectorMatrix | null> {
  if (matrix) return Promise.resolve(matrix);
  if (!loading) {
    loading = (async () => {
      const database = await db();
      const dims = Number(await database.get("meta", "dims")) || 0;
      if (!dims) return null;
      const [keys, blobs] = await Promise.all([database.getAllKeys("vec"), database.getAll("vec")]);
      matrix = new VectorMatrix(dims, keys.map((id, i) => ({ id: String(id), blob: blobs[i] })));
      return matrix;
    })().catch(() => null).finally(() => { loading = null; });
  }
  return loading;
}

type Status = { enabled: boolean; model?: string; dims?: number; epoch?: string; seq?: number; pending?: number };
type Page = { enabled: boolean; items: [string, string][]; seq: number; more: boolean; dims?: number };

/** Notes the server has not embedded yet when we last asked (so we look again soon). */
let waiting = 0;
let retries = 0;

async function pull() {
  const status = (await (await request("/api/vectors/status", { timeout: 15_000 })).json().catch(() => ({ enabled: false }))) as Status;
  waiting = status.pending || 0;
  const database = await db();
  if (!status.enabled || !status.dims) { await database.put("meta", false, "enabled"); return; }
  const spec = `${status.model}:${status.dims}:${status.epoch}`;
  let cursor = Number(await database.get("meta", "cursor")) || 0;
  if ((await database.get("meta", "spec")) !== spec || cursor > (status.seq || 0)) {
    // A new model or a restored server: the old vectors mean nothing here any more.
    await Promise.all([database.clear("vec"), database.clear("queries")]);
    await Promise.all([database.put("meta", spec, "spec"), database.put("meta", status.dims, "dims")]);
    cursor = 0;
    matrix = null;
  }
  await database.put("meta", true, "enabled");
  let changed = false;
  while (cursor < (status.seq || 0)) {
    const response = await request(`/api/vectors?since=${cursor}&limit=300`, { timeout: 30_000 });
    if (!response.ok) return;
    const page = (await response.json()) as Page;
    if (!page.enabled) return;
    if (page.items.length) {
      const tx = database.transaction("vec", "readwrite");
      for (const [id, b64] of page.items) void tx.store.put(fromBase64(b64), id);
      await tx.done;
      changed = true;
    }
    cursor = page.seq;
    await database.put("meta", cursor, "cursor");
    if (!page.more) break;
  }
  if (changed) {
    matrix = null;
    window.dispatchEvent(new CustomEvent("vellum:vectors"));
  }
}

/** Bring the local vectors up to date. At most one at a time; quiet when offline or when this server makes none. */
export function pullVectors(): Promise<void> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return Promise.resolve();
  if (!pulling) {
    lastCheck = Date.now();
    pulling = (async () => { if (await whenProbed(4000)) await pull(); })().catch(() => undefined).finally(() => {
      pulling = null;
      // The server is still embedding some notes: look again in a few seconds (a bounded number of times).
      if (waiting > 0 && retries < 40) { retries++; noteChanged(8000); } else if (!waiting) retries = 0;
    });
  }
  return pulling;
}

/** After a sync that wrote or received notes: look for new vectors once things go quiet (the server needs a few seconds to make them). */
export function noteChanged(delay = 7000) {
  window.clearTimeout(timer);
  timer = window.setTimeout(() => {
    const run = () => void pullVectors();
    ("requestIdleCallback" in window ? window.requestIdleCallback : (fn: () => void) => window.setTimeout(fn, 200))(run);
  }, delay);
}

/** First use in a while: make sure the copy is current before ranking. */
export async function ensureVectors(): Promise<void> {
  if (Date.now() - lastCheck > (matrix ? 60_000 : 15_000)) await pullVectors();
}

// ---- the query vector: one network call, then remembered ----

const memory = new Map<string, Float32Array>();
const keyOf = (q: string) => normalizeQuery(q).toLowerCase();

export type QueryOutcome = { vector: Float32Array } | { failed: "offline" | "unavailable" };

export async function queryVector(q: string): Promise<QueryOutcome> {
  const key = keyOf(q);
  const hit = memory.get(key);
  if (hit) { memory.delete(key); memory.set(key, hit); return { vector: hit }; }
  const database = await db().catch(() => null);
  const kept = await database?.get("queries", key).catch(() => undefined);
  if (kept) { memory.set(key, kept.v); return { vector: kept.v }; }
  if (typeof navigator !== "undefined" && navigator.onLine === false) return { failed: "offline" };
  try {
    const response = await request("/api/vectors/query", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ q }), timeout: 10_000 });
    if (!response.ok) return { failed: "unavailable" };
    const body = (await response.json()) as { v?: string; dims?: number };
    if (!body.v) return { failed: "unavailable" };
    const vector = floatsFromBase64(body.v);
    memory.set(key, vector);
    if (memory.size > 60) memory.delete(memory.keys().next().value as string);
    if (database) {
      void (async () => {
        await database.put("queries", { v: vector, at: Date.now() }, key);
        const [keys, rows] = await Promise.all([database.getAllKeys("queries"), database.getAll("queries")]);
        if (keys.length > 80) {
          const oldest = keys.map((name, i) => ({ name, at: rows[i].at })).sort((a, b) => a.at - b.at).slice(0, keys.length - 80);
          for (const old of oldest) await database.delete("queries", old.name);
        }
      })().catch(() => undefined);
    }
    return { vector };
  } catch (error) {
    const offline = (typeof navigator !== "undefined" && navigator.onLine === false) || error instanceof TypeError || (error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError"));
    return { failed: offline ? "offline" : "unavailable" };
  }
}
