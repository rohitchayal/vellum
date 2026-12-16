import type { Context, Hono } from "hono";
import { ARTICLE_FILE, normalizeUrl } from "../shared/articleDoc";
import { sameWork } from "../shared/books";
import type { Fields } from "../shared/sync";
import { addWaitingBook, confirmBook, lookupByIsbn, normalizeIsbn } from "./books";
import { findLink, keepIncoming } from "./capture";
import type { Store } from "./store";
import { ensureArticleCard } from "./todo";

/**
 * "Read in Vellum": a signed-in handoff from another of Rohit's apps (Instabot / Reely).
 * GET /add only serves the app; the page then POSTs /api/add with the session cookie.
 * The import itself uses the same keepIncoming / waiting-book path as a Shortcut capture.
 */
export const MAX_ADD_URL = 2048;
export const MAX_ADD_TITLE = 300;
export const MAX_ADD_AUTHOR = 300;

export type AddInput = { url?: string; title?: string; author?: string; isbn?: string; from?: string };

const hits = new Map<string, number[]>();
function allow(key: string, perMinute = 20): boolean {
  const now = Date.now();
  const recent = (hits.get(key) || []).filter((time) => now - time < 60_000);
  recent.push(now);
  hits.set(key, recent);
  return recent.length <= perMinute;
}

/** The POST must come from this app (session cookie + same origin). A cross-site form must not add anything. */
export function isSameOrigin(c: Context): boolean {
  const url = new URL(c.req.url);
  const expected = (c.req.header("x-forwarded-host") || c.req.header("host") || url.host).split(",")[0]!.trim().toLowerCase();
  const matches = (raw: string | undefined) => {
    if (!raw) return false;
    try {
      return new URL(raw).host.toLowerCase() === expected;
    } catch {
      return false;
    }
  };
  if (c.req.header("sec-fetch-site") === "cross-site" || c.req.header("sec-fetch-site") === "none") return false;
  if (matches(c.req.header("origin"))) return true;
  if (matches(c.req.header("referer"))) return true;
  return false;
}

export function parseAddInput(body: unknown): { ok: true; input: AddInput } | { ok: false; message: string } {
  if (!body || typeof body !== "object") return { ok: false, message: "Send a web address, or a book title and author." };
  const raw = body as Record<string, unknown>;
  const str = (name: string, max: number) => {
    const value = raw[name];
    if (value == null || value === "") return undefined;
    if (typeof value !== "string") return { error: `The ${name} was not readable.` };
    const trimmed = value.trim();
    if (trimmed.length > max) return { error: `The ${name} is too long.` };
    return trimmed;
  };
  const url = str("url", MAX_ADD_URL);
  const title = str("title", MAX_ADD_TITLE);
  const author = str("author", MAX_ADD_AUTHOR);
  const isbnRaw = str("isbn", 32);
  const from = str("from", 40);
  for (const value of [url, title, author, isbnRaw, from]) {
    if (value && typeof value === "object" && "error" in value) return { ok: false, message: value.error };
  }
  const input: AddInput = {
    url: typeof url === "string" ? url : undefined,
    title: typeof title === "string" ? title : undefined,
    author: typeof author === "string" ? author : undefined,
    isbn: typeof isbnRaw === "string" ? isbnRaw : undefined,
    from: typeof from === "string" && /^[a-z0-9-]{1,40}$/i.test(from) ? from.toLowerCase() : undefined,
  };
  if (input.isbn) {
    if (!normalizeIsbn(input.isbn)) return { ok: false, message: "That ISBN does not look right." };
  }
  if (input.url) {
    let parsed: URL;
    try {
      parsed = new URL(input.url);
    } catch {
      return { ok: false, message: "That does not look like a web address." };
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return { ok: false, message: "Only a web address beginning with http or https can be added." };
    if (parsed.username || parsed.password) return { ok: false, message: "That address cannot be added." };
    input.url = parsed.toString();
    return { ok: true, input };
  }
  if (input.title) return { ok: true, input };
  return { ok: false, message: "Send a web address, or a book title and author." };
}

export function destinationOf(kind: string, id: string): string {
  if (kind === "article" || kind === "book") return `/read/${encodeURIComponent(id)}`;
  return "/inbox";
}

function field(record: { f: Fields }, name: string): unknown {
  return record.f[name]?.[0];
}

function liveRecords(store: Store, kind: "book" | "highlight") {
  return store.all().filter((record) => record.kind === kind && field(record, "deleted") !== true);
}

/** An existing Library book with this title and author, whether or not it already has a file. */
export function existingBook(store: Store, title: string, author: string) {
  return liveRecords(store, "book").find((row) => sameWork({ title: String(field(row, "title") || ""), author: String(field(row, "author") || "") }, { title, author }));
}

function existingArticle(store: Store, url: string): { id: string; title: string } | null {
  let normalized = url;
  try {
    normalized = normalizeUrl(url);
  } catch {
    /* use as given */
  }
  const row = liveRecords(store, "book").find((record) => field(record, "kind") === "article" && String(field(record, "url") || "") === normalized && Boolean(store.fileInfo(record.id, ARTICLE_FILE)));
  return row ? { id: row.id, title: String(field(row, "title") || normalized) } : null;
}

function existingInboxLink(store: Store, url: string): { id: string } | null {
  let normalized = url;
  try {
    normalized = normalizeUrl(url);
  } catch {
    /* use as given */
  }
  const row = liveRecords(store, "highlight").find((record) => field(record, "bookId") === "inbox" && field(record, "kind") === "link" && String(field(record, "url") || "") === normalized);
  return row ? { id: row.id } : null;
}

export async function addFromHandoff(store: Store, input: AddInput): Promise<{ status: number; body: Record<string, unknown> }> {
  if (input.url) {
    const found = findLink(input.url, { anyText: true });
    const url = found?.url || input.url;
    const have = existingArticle(store, url);
    if (have) {
      // An article saved before the Inbox became a to-do pile gets its card now (none for a finished one, never a twin).
      ensureArticleCard(store, have.id, { title: have.title, url }, { from: input.from, revive: true });
      return { status: 200, body: { ok: true, id: have.id, kind: "article", existed: true, destination: destinationOf("article", have.id), message: `Already in your Library: ${have.title}` } };
    }
    // A previously saved non-readable link is shown again, but we still try keepIncoming first: the page may now be a readable article.
    const existingLink = existingInboxLink(store, url);
    const kept = await keepIncoming(store, { url, title: input.title }, input.from);
    if (kept.status >= 400) return kept;
    const kind = String(kept.body.kind || "");
    const id = String(kept.body.id || "");
    if (kind === "link" && existingLink && existingLink.id !== id) {
      const now = Date.now();
      store.apply([{ kind: "highlight", id, f: { deleted: [true, now], deletedAt: [now, now] } }], now);
      return { status: 200, body: { ok: true, id: existingLink.id, kind: "link", existed: true, destination: destinationOf("link", existingLink.id), message: kept.body.message } };
    }
    return { status: kept.status, body: { ...kept.body, destination: destinationOf(kind, id) } };
  }

  const title = input.title!.trim();
  const author = (input.author || "").trim();
  const have = existingBook(store, title, author);
  if (have) {
    const noFile = field(have, "noFile") === true;
    return { status: 200, body: { ok: true, id: have.id, kind: "book", existed: true, noFile, destination: destinationOf("book", have.id), message: `Already in your Library: ${field(have, "title") || title}` } };
  }
  const isbn = input.isbn ? normalizeIsbn(input.isbn) : null;
  let meta: { title: string; author: string; cover?: string } = { title, author };
  if (isbn) {
    const byIsbn = await lookupByIsbn(isbn);
    if (byIsbn && (!author || sameWork(byIsbn, { title, author }) || !title)) meta = { ...byIsbn };
  }
  if (!meta.cover) {
    const sure = await confirmBook(meta.title || title, meta.author || author);
    if (sure) meta = { title: meta.title || sure.title, author: meta.author || sure.author, cover: sure.cover };
  }
  // Instabot already classified this as a book: keep a Library entry even when the public lookup is down or misses it.
  const made = await addWaitingBook(store, { title: meta.title || title, author: meta.author || author, cover: meta.cover }, Date.now());
  return {
    status: 201,
    body: {
      ok: true,
      id: made.id,
      kind: "book",
      existed: made.existed,
      noFile: true,
      destination: destinationOf("book", made.id),
      message: made.existed ? `Already in your Library: ${made.title}` : `Added to your Library: ${made.title} (no file yet: add the EPUB to read it)`,
    },
  };
}

export function mountAdd(app: Hono, store: Store | null) {
  app.post("/api/add", async (c) => {
    if (!store) return c.json({ message: "Adding needs the cloud store." }, 503);
    if (!isSameOrigin(c)) return c.json({ message: "This request did not come from Vellum." }, 403);
    const ip = c.req.header("x-forwarded-for") || "local";
    if (!allow(`ip:${ip}`, 40)) return c.json({ message: "Too many requests. Give it a moment." }, 429);
    const parsed = parseAddInput(await c.req.json().catch(() => null));
    if (!parsed.ok) return c.json({ message: parsed.message }, 400);
    const result = await addFromHandoff(store, parsed.input);
    return c.json(result.body, result.status as 200);
  });
}
