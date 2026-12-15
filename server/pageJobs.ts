/**
 * Photos of paper pages, read in the background on the server (Rohit, 14 Dec): he picks photos, they upload, done.
 * Each upload is a job in its own SQLite table (survives restarts). One at a time, the marks model reads the photo and
 * every underline becomes an Inbox quote note written straight into the sync store, so it reaches every device.
 * On success the photo is deleted; on failure it is kept and the job says why, so the app can offer Try again,
 * Paste text instead, or dismiss.
 */
import type { Hono } from "hono";
import { readFileSync, rmSync } from "node:fs";
import { randomBytes } from "node:crypto";
import type { Store } from "./store";
import { scanMarks } from "./gemini";
import { highlightBody, type PhotoHighlight } from "../shared/pagePhotos";
import { inboxCard } from "../shared/inbox";
import { diffFields } from "../shared/sync";

export type PageJob = { id: string; name: string; mime: string; state: "queued" | "reading" | "failed"; attempts: number; error: string | null; unreadable: number; created_at: number; updated_at: number };

type Reader = (bytes: Uint8Array, mime: string) => Promise<{ status: number; body: Record<string, unknown> }>;

const FILE = "page";

export class PageJobs {
  private running = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  constructor(readonly store: Store, private reader: Reader = scanMarks, private backoffMs = 4000) {
    store.db.exec(`CREATE TABLE IF NOT EXISTS page_jobs (id TEXT PRIMARY KEY, name TEXT NOT NULL, mime TEXT NOT NULL, state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, error TEXT, unreadable INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
    // A job that was being read when the server stopped goes back in line.
    store.db.prepare("UPDATE page_jobs SET state = 'queued' WHERE state = 'reading'").run();
  }

  list(): PageJob[] {
    return this.store.db.prepare("SELECT * FROM page_jobs ORDER BY created_at").all() as PageJob[];
  }
  get(id: string): PageJob | undefined {
    return this.store.db.prepare("SELECT * FROM page_jobs WHERE id = ?").get(id) as PageJob | undefined;
  }

  add(bytes: Uint8Array, mime: string): PageJob {
    const id = "pj-" + Date.now().toString(36) + randomBytes(4).toString("hex");
    const ext = mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : mime === "image/heic" ? "heic" : mime === "image/heif" ? "heif" : "jpg";
    const name = FILE + "." + ext;
    this.store.putFile(id, name, bytes);
    const now = Date.now();
    this.store.db.prepare("INSERT INTO page_jobs (id, name, mime, state, created_at, updated_at) VALUES (?, ?, ?, 'queued', ?, ?)").run(id, name, mime, now, now);
    this.kick();
    return this.get(id)!;
  }

  retry(id: string): boolean {
    const job = this.get(id);
    if (!job || job.state !== "failed") return false;
    this.store.db.prepare("UPDATE page_jobs SET state = 'queued', updated_at = ? WHERE id = ?").run(Date.now(), id);
    this.kick();
    return true;
  }

  /** Paste text instead: the text becomes an Inbox quote note (its #tags count as usual); the photo and job go. */
  paste(id: string, text: string): string | null {
    const job = this.get(id);
    if (!job || !text.trim()) return null;
    const cardId = this.writeNote(text.trim(), "", "", Date.now());
    this.drop(job);
    return cardId;
  }

  /** Dismiss a failed job: the photo and the job go. */
  dismiss(id: string): boolean {
    const job = this.get(id);
    if (!job) return false;
    this.drop(job);
    return true;
  }

  private drop(job: PageJob) {
    this.store.db.prepare("DELETE FROM page_jobs WHERE id = ?").run(job.id);
    const info = this.store.fileInfo(job.id, job.name);
    this.store.db.prepare("DELETE FROM files WHERE book_id = ?").run(job.id);
    if (info && !(this.store.db.prepare("SELECT 1 FROM files WHERE sha256 = ?").get(info.sha256))) rmSync(info.path, { force: true });
  }

  private writeNote(text: string, title: string, author: string, now: number): string {
    const id = "n-" + Date.now().toString(36) + randomBytes(4).toString("hex");
    const card = { ...inboxCard({ kind: "quote", text, attribution: author || undefined }, id, now), chapterTitle: "Quote", work: title || undefined, capturedFrom: "Page photo" } as Record<string, unknown>;
    this.store.apply([{ kind: "highlight", id, f: diffFields(undefined, card, now) }], now);
    return id;
  }

  kick(delay = 0) {
    if (this.timer) return;
    this.timer = setTimeout(() => { this.timer = null; void this.run(); }, delay);
  }

  /** One job at a time. */
  async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (;;) {
        const job = this.store.db.prepare("SELECT * FROM page_jobs WHERE state = 'queued' ORDER BY created_at LIMIT 1").get() as PageJob | undefined;
        if (!job) break;
        await this.process(job);
      }
    } finally {
      this.running = false;
    }
  }

  private async process(job: PageJob) {
    this.store.db.prepare("UPDATE page_jobs SET state = 'reading', updated_at = ? WHERE id = ?").run(Date.now(), job.id);
    const info = this.store.fileInfo(job.id, job.name);
    if (!info) { this.fail(job, "The photo is missing on the server.", true); return; }
    const bytes = new Uint8Array(readFileSync(info.path));
    let result = await this.reader(bytes, job.mime).catch(() => ({ status: 502, body: { message: "This page could not be read just now." } }));
    // A transient error (busy, upstream trouble) is tried once more after a short wait.
    if (result.status === 429 || result.status >= 500) {
      if (result.status !== 503) {
        await new Promise((done) => setTimeout(done, this.backoffMs));
        result = await this.reader(bytes, job.mime).catch(() => ({ status: 502, body: { message: "This page could not be read just now." } }));
      }
    }
    if (!this.get(job.id)) return; // dismissed meanwhile
    if (result.status !== 200) {
      const unreadable = result.status === 413 || result.status === 415 || result.status === 400;
      this.fail(job, String(result.body.message || "This page could not be read."), unreadable);
      return;
    }
    const body = result.body as Record<string, unknown>;
    const highlights = (Array.isArray(body.highlights) ? body.highlights : []) as PhotoHighlight[];
    const title = String(body.title || "");
    const author = String(body.author || "");
    const now = Date.now();
    let written = 0;
    highlights.forEach((h, i) => { const text = highlightBody(h).trim(); if (text) { this.writeNote(text, title, author, now + i); written++; } });
    // No underlines: a handwritten notebook page, saved whole as one Inbox note (Rohit, 15 Dec).
    const whole = body.wholePage as { title?: string; text?: string } | null | undefined;
    if (!written && whole && String(whole.text || "").trim()) { this.writeNote(String(whole.text).trim(), String(whole.title || "").trim() || title, author, now); written++; }
    // Nothing readable at all: keep the photo and ask.
    if (!written) { this.fail(job, "Nothing could be read on this page", true); return; }
    this.drop(job);
  }

  private fail(job: PageJob, reason: string, unreadable: boolean) {
    this.store.db.prepare("UPDATE page_jobs SET state = 'failed', attempts = attempts + 1, error = ?, unreadable = ?, updated_at = ? WHERE id = ?").run(reason.slice(0, 300), unreadable ? 1 : 0, Date.now(), job.id);
  }
}

const TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"]);

export function mountPageJobs(app: Hono, jobs: PageJobs | null) {
  const missing = (c: { json: (b: unknown, s: 503) => Response }) => c.json({ message: "Reading pages needs the cloud store." }, 503);
  app.post("/api/page-jobs", async (c) => {
    if (!jobs) return missing(c);
    const mime = (c.req.header("content-type") || "").split(";")[0].trim().toLowerCase();
    if (!TYPES.has(mime)) return c.json({ message: "That kind of image cannot be read (JPEG, PNG, WebP or HEIC)." }, 415);
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (!bytes.length) return c.json({ message: "The photo is empty." }, 400);
    if (bytes.length > 15 * 1024 * 1024) return c.json({ message: "That photo is too large (15 MB at most)." }, 413);
    const job = jobs.add(bytes, mime);
    return c.json({ id: job.id }, 201);
  });
  app.get("/api/page-jobs", (c) => {
    if (!jobs) return missing(c);
    return c.json({ jobs: jobs.list().map((j) => ({ id: j.id, state: j.state, attempts: j.attempts, error: j.error, unreadable: Boolean(j.unreadable), createdAt: j.created_at })) });
  });
  app.post("/api/page-jobs/:id/retry", (c) => (jobs ? (jobs.retry(c.req.param("id")) ? c.json({ ok: true }) : c.json({ message: "Nothing to retry." }, 404)) : missing(c)));
  app.post("/api/page-jobs/:id/paste", async (c) => {
    if (!jobs) return missing(c);
    const body = (await c.req.json().catch(() => null)) as { text?: string } | null;
    const id = jobs.paste(c.req.param("id"), String(body?.text || ""));
    return id ? c.json({ ok: true, id }) : c.json({ message: "Write the text first." }, 400);
  });
  app.delete("/api/page-jobs/:id", (c) => (jobs ? (jobs.dismiss(c.req.param("id")) ? c.json({ ok: true }) : c.json({ message: "No such page." }, 404)) : missing(c)));
}
