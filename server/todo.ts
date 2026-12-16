import { inboxCard } from "../shared/inbox";
import type { Fields } from "../shared/sync";
import { STARTED, sameUrl } from "../shared/todo";
export { sameUrl };
import type { Store } from "./store";

/**
 * The Inbox is a to-do pile of shared links: every saved article, YouTube video and plain link gets one card
 * (bookId "inbox", kind "link"), and it leaves the Inbox once it is 95% read or watched (Rohit, 16 Dec).
 * One card per address: sharing the same URL twice never makes a second card.
 */

type Row = { id: string; kind: string; f: Fields };
const field = (row: { f: Fields }, name: string): unknown => row.f[name]?.[0];
const live = (row: Row) => field(row, "deleted") !== true;
export const todoCardId = (articleId: string) => `t-${articleId}`;

function linkCards(rows: Row[]): Row[] {
  return rows.filter((row) => row.kind === "highlight" && field(row, "bookId") === "inbox" && field(row, "kind") === "link");
}

/** The live link card for this address (or this article), if there is one. */
export function existingLinkCard(store: Store, url: string, articleId?: string, rows: Row[] = store.all() as Row[]): { id: string; note?: string; articleId?: string } | null {
  const row = linkCards(rows).find((card) => live(card) && ((articleId && field(card, "articleId") === articleId) || sameUrl(field(card, "url"), url)));
  return row ? { id: row.id, note: (field(row, "note") as string) || undefined, articleId: (field(row, "articleId") as string) || undefined } : null;
}

function write(store: Store, id: string, values: Record<string, unknown>, now: number) {
  const f: Fields = {};
  for (const [name, value] of Object.entries(values)) if (name !== "id" && value !== undefined) f[name] = [value, now];
  if (Object.keys(f).length) store.apply([{ kind: "highlight", id, f }], now);
}

export type ArticleMeta = { title: string; url: string; siteName?: string; excerpt?: string };

/**
 * A saved, unstarted article always has its Inbox card, linked by articleId (opening it opens the article in Vellum; its
 * progress is the article's reading progress). An existing card for the same address or article is reused:
 * it gets the articleId and a note typed now, never a twin. A started article (5%+) gets no card: it is in the Library.
 */
export function ensureArticleCard(store: Store, articleId: string, meta: ArticleMeta, opts: { note?: string; from?: string; now?: number; revive?: boolean; rows?: Row[] } = {}): { id: string; created: boolean } | null {
  const now = opts.now ?? Date.now();
  const rows = opts.rows ?? (store.all() as Row[]);
  const have = existingLinkCard(store, meta.url, articleId, rows);
  if (have) {
    write(store, have.id, { articleId: have.articleId ? undefined : articleId, note: opts.note && !have.note ? opts.note : undefined }, now);
    return { id: have.id, created: false };
  }
  const book = rows.find((row) => row.kind === "book" && row.id === articleId);
  const progress = book ? Number(field(book, "progress") || 0) : 0;
  // A started article (5%+) or one marked read lives in the Library, not the Inbox: no card for it.
  // An article already opened in Vellum lives in the Library (Unread until 5%).
  if (progress >= STARTED || (book && (field(book, "read") === true || Boolean(field(book, "openedAt"))))) return null;
  const id = todoCardId(articleId);
  const prior = rows.find((row) => row.kind === "highlight" && row.id === id);
  // A card the reader removed stays removed on a background pass; sharing the article again brings it back.
  if (prior && !opts.revive) return null;
  const card = { ...inboxCard({ kind: "link", text: meta.title, url: meta.url, siteName: meta.siteName, excerpt: meta.excerpt, readable: true, note: opts.note }, id, now), articleId, ...(opts.from ? { capturedFrom: opts.from } : {}) };
  write(store, id, { ...card, ...(prior ? { deleted: false, deletedAt: null } : {}) }, now);
  return { id, created: true };
}

/**
 * Additive, idempotent migration: every live Library article under 5% (not marked read) moves to the Inbox, that is, gets its Inbox card (deterministic id
 * t-<articleId>, so a second run or a second server finds it). Cards, notes and books are never removed or
 * rewritten; photo and pasted notes need no change (the Vault shows everything that is not a link card).
 */
export function migrateInboxTodos(store: Store, now = Date.now()): number {
  let made = 0;
  const rows = store.all() as Row[];
  for (const book of rows) {
    if (book.kind !== "book" || !live(book) || field(book, "kind") !== "article") continue;
    const url = String(field(book, "url") || "");
    if (!url) continue;
    const result = ensureArticleCard(store, book.id, { title: String(field(book, "title") || url), url, siteName: (field(book, "siteName") as string) || undefined }, { now, rows });
    if (result?.created) made++;
  }
  return made;
}
