import { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Hono } from "hono";
import { fetch as undiciFetch } from "undici";
import { apiKey } from "./gemini";
import type { Store } from "./store";
import { EMBED_DIMS, EMBED_MODEL, documentText, floatsToBase64, normalize, normalizeQuery, queryText, quantize, toBase64, worthEmbedding } from "../shared/meaning";
import { materialize, type Fields } from "../shared/sync";

/**
 * Search by meaning, server side. One vector per Vault entry, made with Gemini Embedding 2 from what the reader wrote.
 *
 * The vectors are derived data, so they live in their own SQLite file (vectors.db) beside the store: nightly backups
 * stay small, a restore of the notes never needs a matching restore here, and a lost file is rebuilt by the backfill.
 * Each row keeps a hash of the exact text that was embedded, so an edit re-embeds that one note and nothing else.
 */

export const MODEL = (process.env.VELLUM_EMBED_MODEL || EMBED_MODEL).trim();
export const DIMS = Number(process.env.VELLUM_EMBED_DIMS) || EMBED_DIMS;
const ORIGIN = (process.env.VELLUM_GEMINI_ORIGIN || "https://generativelanguage.googleapis.com").replace(/\/$/, "");
/** Quiet time after the last write before the worker looks for notes to embed. */
const DELAY_MS = Number(process.env.VELLUM_EMBED_DELAY_MS ?? 4000);
const BATCH = 32;
const RUN_LIMIT = 2000;
/** Query embeddings per day (a typed query costs ~3 tokens; this is a runaway guard, not a budget). */
const QUERY_DAILY = Number(process.env.VELLUM_EMBED_QUERY_CAP) || 3000;

export class VectorStore {
  readonly db: DatabaseSync;

  constructor(root: string) {
    mkdirSync(root, { recursive: true });
    this.db = new DatabaseSync(join(root, "vectors.db"));
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;");
    this.db.exec(`CREATE TABLE IF NOT EXISTS vec (id TEXT PRIMARY KEY, h TEXT NOT NULL, v BLOB NOT NULL, seq INTEGER NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS idea_vec (id TEXT PRIMARY KEY, h TEXT NOT NULL, v BLOB NOT NULL) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS vec_seq ON vec (seq);
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;`);
    // A different model or size is a different space: start again under a new epoch (devices drop their copy).
    const spec = `${MODEL}:${DIMS}`;
    if (this.meta("spec") !== spec) {
      this.db.exec("DELETE FROM vec");
      this.setMeta("spec", spec);
      this.setMeta("seq", "0");
      this.setMeta("epoch", randomBytes(8).toString("hex"));
    }
    if (!this.meta("epoch")) this.setMeta("epoch", randomBytes(8).toString("hex"));
    if (!this.meta("seq")) this.setMeta("seq", "0");
  }

  meta(key: string): string | undefined {
    return (this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined)?.value;
  }

  setMeta(key: string, value: string) {
    this.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  get epoch(): string {
    return this.meta("epoch")!;
  }

  get seq(): number {
    return Number(this.meta("seq") || 0);
  }

  count(): number {
    return Number((this.db.prepare("SELECT COUNT(*) n FROM vec").get() as { n: number }).n);
  }

  hashes(): Map<string, string> {
    return new Map((this.db.prepare("SELECT id, h FROM vec").all() as { id: string; h: string }[]).map((row) => [row.id, row.h]));
  }

  put(rows: { id: string; h: string; v: Uint8Array }[]) {
    if (!rows.length) return;
    const bump = this.db.prepare("UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'seq' RETURNING value");
    const put = this.db.prepare("INSERT INTO vec (id, h, v, seq) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET h = excluded.h, v = excluded.v, seq = excluded.seq");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const row of rows) put.run(row.id, row.h, row.v, Number((bump.get() as { value: string }).value));
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  ideaRows(): Map<string, { h: string; v: Uint8Array }> {
    return new Map((this.db.prepare("SELECT id, h, v FROM idea_vec").all() as { id: string; h: string; v: Uint8Array }[]).map((row) => [row.id, { h: row.h, v: new Uint8Array(row.v) }]));
  }

  putIdea(rows: { id: string; h: string; v: Uint8Array }[]) {
    if (!rows.length) return;
    const put = this.db.prepare("INSERT INTO idea_vec (id, h, v) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET h = excluded.h, v = excluded.v");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const row of rows) put.run(row.id, row.h, row.v);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** Vectors written after `since`, oldest first. */
  pull(since: number, limit: number): { items: [string, string][]; seq: number; more: boolean } {
    const rows = this.db.prepare("SELECT id, v, seq FROM vec WHERE seq > ? ORDER BY seq LIMIT ?").all(since, limit + 1) as { id: string; v: Uint8Array; seq: number }[];
    const page = rows.slice(0, limit);
    return { items: page.map((row) => [row.id, toBase64(new Uint8Array(row.v))]), seq: page.length ? page[page.length - 1].seq : since, more: rows.length > limit };
  }

  /** Running totals for cost reporting. */
  addUsage(tokens: number, chars: number, notes: number) {
    const add = (key: string, n: number) => this.setMeta(key, String(Number(this.meta(key) || 0) + n));
    add("tokens", tokens);
    add("chars", chars);
    add("notes", notes);
  }
}

// ---- Gemini calls ----

type EmbedResponse = { embeddings?: { values?: number[] }[]; usageMetadata?: { promptTokenCount?: number } };

async function post(path: string, body: unknown, key: string): Promise<{ status: number; json?: EmbedResponse & { embedding?: { values?: number[] } }; retryAfter?: number }> {
  const response = await undiciFetch(`${ORIGIN}/v1beta/models/${encodeURIComponent(MODEL)}:${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    // Status and Google's own message only: never the request (it holds the notes) and never the key.
    console.warn(`[embed] ${path} HTTP ${response.status}: ${text.replace(/\s+/g, " ").slice(0, 160).replace(key, "[key]")}`);
    return { status: response.status, retryAfter: Number(response.headers.get("retry-after")) || undefined };
  }
  return { status: 200, json: (await response.json()) as never };
}

/** Embed documents (one vector each). Returns null for a request that failed. */
export async function embedDocuments(texts: string[], key: string): Promise<{ vectors: Float32Array[]; tokens: number } | { error: number; retryAfter?: number }> {
  const result = await post("batchEmbedContents", { requests: texts.map((text) => ({ model: `models/${MODEL}`, content: { parts: [{ text }] }, output_dimensionality: DIMS })) }, key);
  const list = result.json?.embeddings;
  if (result.status !== 200 || !list || list.length !== texts.length || list.some((row) => !row.values || row.values.length !== DIMS)) return { error: result.status === 200 ? 502 : result.status, retryAfter: result.retryAfter };
  return { vectors: list.map((row) => normalize(row.values!)), tokens: result.json?.usageMetadata?.promptTokenCount || 0 };
}

// ---- the query side: a small LRU so a repeated search never pays twice ----

const queryCache = new Map<string, Float32Array>();
const inflight = new Map<string, Promise<Float32Array | null>>();
let queryDay = "";
let queryUsed = 0;

export function embeddingsReady(): boolean {
  return Boolean(apiKey());
}

export async function embedQuery(raw: string): Promise<{ vector: Float32Array; cached: boolean } | { error: number }> {
  const q = normalizeQuery(raw);
  if (!worthEmbedding(q)) return { error: 400 };
  const key = apiKey();
  if (!key) return { error: 503 };
  const id = q.toLowerCase();
  const hit = queryCache.get(id);
  if (hit) {
    queryCache.delete(id);
    queryCache.set(id, hit);
    return { vector: hit, cached: true };
  }
  const today = new Date().toISOString().slice(0, 10);
  if (today !== queryDay) { queryDay = today; queryUsed = 0; }
  if (queryUsed >= QUERY_DAILY) return { error: 429 };
  let pending = inflight.get(id);
  if (!pending) {
    queryUsed++;
    pending = (async () => {
      try {
        const result = await post("embedContent", { content: { parts: [{ text: queryText(q) }] }, output_dimensionality: DIMS }, key);
        const values = result.json?.embedding?.values || result.json?.embeddings?.[0]?.values;
        if (result.status !== 200 || !values || values.length !== DIMS) return null;
        return normalize(values);
      } catch {
        return null;
      } finally {
        inflight.delete(id);
      }
    })();
    inflight.set(id, pending);
  }
  const vector = await pending;
  if (!vector) return { error: 502 };
  queryCache.set(id, vector);
  if (queryCache.size > 500) queryCache.delete(queryCache.keys().next().value as string);
  return { vector, cached: false };
}

// ---- the worker: finds notes whose words changed and embeds them ----

export class EmbedWorker {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private scanned = 0; // highest store seq already looked at
  private epoch = "";
  private retry = new Set<string>();
  private failures = 0;
  lastError = "";
  onDone: (() => void) | null = null;

  constructor(private readonly store: Store, private readonly vectors: VectorStore) {}

  /** A write happened (or the server just started): look again shortly. */
  poke(delay = DELAY_MS) {
    if (!apiKey()) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = null; void this.run(); }, delay);
    this.timer.unref?.();
  }

  get pending(): number {
    return this.retry.size;
  }

  private titleOf = new Map<string, string>();

  private bookTitle(id: string): string {
    if (this.titleOf.has(id)) return this.titleOf.get(id)!;
    const row = this.store.db.prepare("SELECT f FROM records WHERE kind = 'book' AND id = ?").get(id) as { f: string } | undefined;
    const title = row ? String(((JSON.parse(row.f) as Fields).title || [""])[0] || "") : "";
    this.titleOf.set(id, title);
    return title;
  }

  async run() {
    const key = apiKey();
    if (!key || this.running) return;
    this.running = true;
    this.titleOf.clear();
    try {
      // The notes were restored from a backup (new epoch, lower seq): look at everything again.
      if (this.store.epoch() !== this.epoch || this.store.seq() < this.scanned) { this.epoch = this.store.epoch(); this.scanned = 0; }
      const had = this.vectors.hashes();
      const rows = this.store.db.prepare("SELECT id, f, seq FROM records WHERE kind = 'highlight' AND seq > ? ORDER BY seq").all(this.scanned) as { id: string; f: string; seq: number }[];
      const todo: { id: string; h: string; text: string }[] = [];
      let top = this.scanned;
      for (const row of rows) {
        top = Math.max(top, row.seq);
        const item = materialize<Record<string, unknown>>(row.id, JSON.parse(row.f) as Fields) as { bookId?: string; sourceTitle?: string };
        const text = documentText(item, this.bookTitle(String(item.bookId || "")) || String(item.sourceTitle || ""));
        if (!text) continue;
        const h = createHash("sha256").update(`${MODEL}:${DIMS}:${text}`).digest("hex").slice(0, 24);
        if (had.get(row.id) !== h) todo.push({ id: row.id, h, text });
      }
      for (const id of [...this.retry]) {
        if (todo.some((row) => row.id === id)) continue;
        const row = this.store.db.prepare("SELECT f FROM records WHERE kind = 'highlight' AND id = ?").get(id) as { f: string } | undefined;
        if (!row) { this.retry.delete(id); continue; }
        const item = materialize<Record<string, unknown>>(id, JSON.parse(row.f) as Fields) as { bookId?: string; sourceTitle?: string };
        const text = documentText(item, this.bookTitle(String(item.bookId || "")) || String(item.sourceTitle || ""));
        if (!text) { this.retry.delete(id); continue; }
        const h = createHash("sha256").update(`${MODEL}:${DIMS}:${text}`).digest("hex").slice(0, 24);
        if (had.get(id) !== h) todo.push({ id, h, text });
        else this.retry.delete(id);
      }
      const batchTodo = todo.slice(0, RUN_LIMIT);
      let failed = false;
      let done = 0;
      for (let i = 0; i < batchTodo.length; i += BATCH) {
        const slice = batchTodo.slice(i, i + BATCH);
        const out = await embedDocuments(slice.map((row) => row.text), key).catch(() => ({ error: 0 }) as { error: number; retryAfter?: number });
        if ("error" in out) {
          failed = true;
          this.lastError = `HTTP ${out.error}`;
          for (const row of batchTodo.slice(i)) this.retry.add(row.id);
          break;
        }
        this.vectors.put(slice.map((row, k) => ({ id: row.id, h: row.h, v: quantize(out.vectors[k]) })));
        this.vectors.addUsage(out.tokens || Math.ceil(slice.reduce((n, row) => n + row.text.length, 0) / 4), slice.reduce((n, row) => n + row.text.length, 0), slice.length);
        for (const row of slice) this.retry.delete(row.id);
        done += slice.length;
        if (i + BATCH < batchTodo.length) await new Promise((resolve) => setTimeout(resolve, 120));
      }
      if (todo.length > batchTodo.length) { failed = false; for (const row of todo.slice(batchTodo.length)) this.retry.add(row.id); }
      if (!failed) { this.scanned = top; this.failures = 0; this.lastError = ""; }
      if (done) console.log(`[embed] ${done} note${done === 1 ? "" : "s"} embedded (${MODEL}, ${DIMS} dims), ${this.vectors.count()} in total`);
      if (failed) {
        this.failures++;
        this.poke(Math.min(10 * 60_000, 15_000 * 2 ** Math.min(this.failures - 1, 6)));
      } else if (this.retry.size) {
        this.poke(2000);
      }
    } catch (error) {
      this.failures++;
      this.lastError = error instanceof Error ? error.message.slice(0, 120) : "error";
      console.warn(`[embed] run failed: ${this.lastError}`);
      this.poke(Math.min(10 * 60_000, 15_000 * 2 ** Math.min(this.failures - 1, 6)));
    } finally {
      this.running = false;
      try { this.onDone?.(); } catch { /* suggestions never fail the embedding worker */ }
    }
  }
}

// ---- routes ----

export function mountMeaning(app: Hono, vectors: VectorStore | null, worker: EmbedWorker | null) {
  app.get("/api/vectors/status", (c) => c.json(vectors && embeddingsReady()
    ? { enabled: true, model: MODEL, dims: DIMS, epoch: vectors.epoch, seq: vectors.seq, count: vectors.count(), pending: worker?.pending || 0 }
    : { enabled: false }));
  if (!vectors) return;

  app.get("/api/vectors", (c) => {
    if (!embeddingsReady()) return c.json({ enabled: false });
    const page = vectors.pull(Math.max(0, Number(c.req.query("since")) || 0), Math.min(500, Math.max(1, Number(c.req.query("limit")) || 300)));
    return c.json({ enabled: true, model: MODEL, dims: DIMS, epoch: vectors.epoch, ...page }, 200, { "cache-control": "no-store" });
  });

  const recent = new Map<string, number[]>();
  app.post("/api/vectors/query", async (c) => {
    const ip = c.req.header("x-forwarded-for") || "local";
    const now = Date.now();
    const times = (recent.get(ip) || []).filter((t) => now - t < 60_000);
    if (times.length >= 60) return c.json({ message: "Too many searches. Give it a moment." }, 429);
    times.push(now);
    recent.set(ip, times);
    const body = (await c.req.json().catch(() => null)) as { q?: unknown } | null;
    const out = await embedQuery(typeof body?.q === "string" ? body.q : "");
    if ("error" in out) return c.json({ message: out.error === 503 ? "Meaning search is not set up." : out.error === 429 ? "The daily search limit is reached." : out.error === 400 ? "Nothing to search for." : "Meaning search is busy. Keyword results still work." }, out.error as 400);
    return c.json({ model: MODEL, dims: DIMS, v: floatsToBase64(out.vector), cached: out.cached });
  });
}
