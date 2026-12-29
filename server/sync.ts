import type { Hono } from "hono";
import type { VaultItem } from "../shared/vault";
import { materialize } from "../shared/sync";
import { ID_NAME, FILE_NAME, type Change } from "../shared/sync";
import { MAX_FILE_BYTES, Store, StoreError } from "./store";

/** API for the store. Everything here sits behind the same login gate as the rest of /api. Off (and answering enabled:false) unless VELLUM_DATA_DIR is set. */
export function mountSync(app: Hono, store: Store | null) {
  app.get("/api/sync/status", (c) => c.json(store ? { enabled: true, serverTime: Date.now(), epoch: store.epoch(), ...store.counts() } : { enabled: false }));
  if (!store) return;

  app.post("/api/sync", async (c) => {
    if (Number(c.req.header("content-length") || 0) > 32 * 1024 * 1024) return c.json({ message: "Too much at once." }, 413);
    const body = (await c.req.json().catch(() => null)) as { since?: number; changes?: Change[]; limit?: number; pull?: boolean; commentHistory?: boolean } | null;
    if (!body) return c.json({ message: "Bad request." }, 400);
    const changes = Array.isArray(body.changes) ? body.changes.slice(0, 500) : [];
    const applied = changes.length ? store.apply(changes) : 0;
    if (body.pull === false) return c.json({ serverTime: Date.now(), applied, accepted: changes.length });
    const page = store.pull(Math.max(0, Number(body.since) || 0), Math.min(1000, Math.max(1, Number(body.limit) || 500)));
    // The browser keeps only field values. Send the original comment times for older separate transcripts.
    const history = body.commentHistory && !page.more ? store.all() : page.records;
    const commentTimes: { id: string; at: number }[] = [];
    for (const record of history) {
      if (record.kind !== "highlight" || !record.f.note) continue;
      const voice = record.f.voice?.[0];
      const ink = record.f.ink?.[0];
      if (!voice && !ink) continue;
      const item = materialize<VaultItem>(record.id, record.f);
      if (!item.deleted && item.bookId !== "inbox" && item.note) commentTimes.push({ id: record.id, at: record.f.note[1] });
    }
    return c.json({ serverTime: Date.now(), applied, accepted: changes.length, ...page, commentTimes });
  });

  app.put("/api/files/:bookId/:name", async (c) => {
    const { bookId, name } = c.req.param();
    if (!ID_NAME.test(bookId) || !FILE_NAME.test(name)) return c.json({ message: "Bad file name." }, 400);
    if (Number(c.req.header("content-length") || 0) > MAX_FILE_BYTES) return c.json({ message: "That file is too large." }, 413);
    try {
      const data = new Uint8Array(await c.req.arrayBuffer());
      const saved = store.putFile(bookId, name, data, c.req.header("x-sha256") || undefined);
      return c.json(saved);
    } catch (error) {
      if (error instanceof StoreError) return c.json({ message: error.message }, error.status as 400);
      throw error;
    }
  });

  app.get("/api/files/:bookId/:name", (c) => {
    const { bookId, name } = c.req.param();
    const info = store.fileInfo(bookId, name);
    if (!info) return c.json({ message: "Not found." }, 404);
    const etag = `"${info.sha256}"`;
    if (c.req.header("if-none-match") === etag) return c.body(null, 304);
    const stream = store.openFile(info.path);
    const body = new ReadableStream({
      start(controller) {
        stream.on("data", (chunk) => controller.enqueue(new Uint8Array(chunk as Buffer)));
        stream.on("end", () => controller.close());
        stream.on("error", (error) => controller.error(error));
      },
      cancel() {
        stream.destroy();
      },
    });
    return new Response(body, { headers: { "content-type": "application/octet-stream", "content-length": String(info.size), etag, "cache-control": "private, no-cache", "x-sha256": info.sha256 } });
  });

  // Free the files of a book that was removed from the library. Refused (409) while the book is still there.
  app.delete("/api/files/:bookId", (c) => {
    try {
      return c.json(store.deleteBookFiles(c.req.param("bookId")));
    } catch (error) {
      if (error instanceof StoreError) return c.json({ message: error.message }, error.status as 400);
      throw error;
    }
  });

  app.get("/api/files", (c) => c.json({ files: store.listFiles() }));

  // The whole store as JSON: every record (tombstones included) and the file list. For off-box copies and restores.
  app.get("/api/export", (c) => c.json({ format: "vellum-store-1", exportedAt: new Date().toISOString(), counts: store.counts(), records: store.all(), files: store.listFiles() }, 200, { "content-disposition": `attachment; filename="vellum-store-${new Date().toISOString().slice(0, 10)}.json"` }));

  // Tests only: never set in production.
  if (process.env.VELLUM_TEST_RESET === "1") {
    app.post("/api/__reset", (c) => {
      store.db.exec("DELETE FROM records; DELETE FROM files; DELETE FROM capture_tokens; UPDATE meta SET value = '0' WHERE key = 'seq'");
      store.db.exec("CREATE TABLE IF NOT EXISTS mail_seen (key TEXT PRIMARY KEY, at INTEGER NOT NULL, cards INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID; DELETE FROM mail_seen");
      store.newEpoch();
      return c.json({ ok: true });
    });
  }
}
