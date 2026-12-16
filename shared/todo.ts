import { INBOX_ID, type VaultItem } from "./vault";
import { youtubeId } from "./video";
import { normalizeUrl } from "./articleDoc";

/** Two addresses for the same page (scheme, trailing slash and tracking noise aside): one Inbox card, never two. */
export function sameUrl(a: unknown, b: unknown): boolean {
  if (typeof a !== "string" || typeof b !== "string" || !a || !b) return false;
  const norm = (value: string) => {
    try {
      return normalizeUrl(value);
    } catch {
      return value.trim();
    }
  };
  return norm(a) === norm(b);
}

/**
 * The Inbox is a to-do pile of shared links (articles, newsletters, YouTube videos, plain links). Rohit, 16 Dec:
 * - A shared link lives ONLY in the Inbox while untouched (an article is fetched so it opens in Vellum, but the
 *   Library does not show it).
 * - At 5% read or watched it is genuinely started: it leaves the Inbox for Library > Reading (articles) or
 *   Library > Watching (videos). Nothing is in both places.
 * - It is Finished at the end (100%: an article read to the end, a video at YouTube's "ended" or within a second of
 *   the end), or when marked finished from the Library menu.
 * Notes, quotes, photos and voice notes never sit in the Inbox: they are captures and live in the Vault.
 *
 * Nothing here is stored as a category: an item's place is worked out from its kind, progress and read mark, so older
 * data needs no rewrite.
 */
export const STARTED = 0.05;
/** A video leaves the Inbox for Library > Watching once 10% of its length has actually been played. */
export const WATCHED_TO_LIBRARY = 0.10;
/** Finished: the end. A book or article counts as at the end from 99% (the last page rarely reports exactly 1). */
export const DONE = 1;
export const BOOK_END = 0.99;

type Item = Pick<VaultItem, "bookId" | "kind" | "url" | "note" | "deleted" | "progress" | "pinnedAt" | "createdAt" | "read" | "articleId" | "openedAt" | "returnedAt">;

export function progressOf(item: Item, articleProgress?: number): number {
  const own = typeof item.progress === "number" && Number.isFinite(item.progress) ? item.progress : 0;
  const article = typeof articleProgress === "number" && Number.isFinite(articleProgress) ? articleProgress : 0;
  return Math.max(0, Math.min(1, Math.max(own, article)));
}

export const isLink = (item: Item) => item.bookId === INBOX_ID && item.kind === "link";
export const isVideo = (item: Item) => isLink(item) && Boolean(item.url && youtubeId(item.url));
export const isStarted = (item: Item, articleProgress?: number) => item.read === true || progressOf(item, articleProgress) >= STARTED;

/** Sent back to the Inbox from the Library and not opened again since. */
export const sentBack = (item: { returnedAt?: number; openedAt?: number } | undefined) => Boolean(item?.returnedAt) && (item?.openedAt || 0) < (item?.returnedAt || 0);

/**
 * A video has left the Inbox: its watch page was opened (Rohit, 16 Dec: opening moves it to Library > Watching,
 * replacing the 5% rule), or it was already started before (5%+ watched, marked finished or unfinished).
 */
export function videoStarted(item: Item): boolean {
  if (sentBack(item)) return false;
  return Boolean(item.openedAt) || item.read !== undefined || progressOf(item) >= STARTED;
}

/**
 * In the Inbox: a shared link not yet started. A video leaves at 5% watched. An article leaves as soon as it has been
 * opened and loaded with readable text in Vellum (openedAt), or at 5%; a link that cannot be opened stays.
 */
export function isTodo(item: Item, articleProgress?: number, articleOpened?: boolean, articleReturned?: boolean): boolean {
  if (item.deleted || !isLink(item)) return false;
  if (isVideo(item)) return !videoStarted(item);
  if (articleReturned) return true;
  if (articleOpened) return false;
  return !isStarted(item, articleProgress);
}

export type Stage = "reading" | "watching" | "unread" | "finished";

/** Where a video sits in the Library: nowhere until started (it is in the Inbox), Watching from 5%, Finished at the end or when marked. */
export function videoStage(item: Item): "watching" | "finished" | null {
  if (item.deleted || !isVideo(item) || !videoStarted(item)) return null;
  if (item.read === true) return "finished";
  if (item.read === false) return "watching";
  return progressOf(item) >= DONE ? "finished" : "watching";
}

export const isWatched = (item: Item) => videoStage(item) === "finished";

type Shelved = { kind?: string; progress?: number; read?: boolean; openedAt?: number; returnedAt?: number };

/** A Library article is hidden (its card is in the Inbox) until it is opened and loaded in Vellum, 5% read, or marked. Books always show. */
export function articleInLibrary(book: Shelved): boolean {
  if (book.kind !== "article") return true;
  // Marked finished or unfinished from the Library: it was touched there, so it stays there.
  if (sentBack(book)) return false;
  return Boolean(book.openedAt) || book.read !== undefined || (book.progress || 0) >= STARTED;
}
export const articleOpened = (book: Shelved | undefined) => Boolean(book?.openedAt);

/** The Library stage of a book or article: Finished (at the end, or marked), Reading (started), Unread (books only). */
export function shelfStage(book: Shelved): Exclude<Stage, "watching"> {
  const article = book.kind === "article";
  if (book.read === true) return "finished";
  // A book marked unread is Unread again; an article marked unfinished goes back to Reading (Unread is books only).
  if (book.read === false) return article ? "reading" : "unread";
  if ((book.progress || 0) >= BOOK_END) return "finished";
  if (article) return (book.progress || 0) >= STARTED ? "reading" : "unread";
  return (book.progress || 0) > 0 ? "reading" : "unread";
}

/** Vault: captured things. A shared link shows there only once it carries a note. */
export function inVault(item: Item): boolean {
  if (item.deleted) return false;
  if (!isLink(item)) return true;
  return Boolean(item.note?.trim());
}

/** Inbox order: pinned first (the latest pin on top), then newest first. */
export function inboxOrder<T extends Item>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    const pa = a.pinnedAt || 0, pb = b.pinnedAt || 0;
    if (Boolean(pa) !== Boolean(pb)) return pa ? -1 : 1;
    if (pa && pb && pa !== pb) return pb - pa;
    return b.createdAt - a.createdAt;
  });
}

/**
 * The progress worth saving from the player (or null): forward only, in steps of 2% so syncing stays light, and
 * always the moments that move it (5%: out of the Inbox; the end: Finished).
 */
export function nextProgress(saved: number | undefined, seen: number): number | null {
  const now = Math.max(0, Math.min(1, seen));
  const before = saved || 0;
  if (now <= before) return null;
  if (now >= DONE || (now >= STARTED && before < STARTED)) return now;
  return now - before >= 0.02 ? now : null;
}

/** A video is at its end within a second of its length (YouTube rarely reports currentTime === duration). */
export function videoFraction(currentTime: number, duration: number): number {
  if (!(duration > 0) || !Number.isFinite(currentTime)) return 0;
  if (currentTime >= duration - 1) return 1;
  return Math.max(0, Math.min(1, currentTime / duration));
}
