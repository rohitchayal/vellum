import { createHash } from "node:crypto";
import { hashColor } from "../src/spine/color";
import { assertReadable, EpubError, parseEpubBytes } from "../src/formats/epub/parse";
import { norm, sameWork } from "../shared/books";
import type { Fields } from "../shared/sync";
import { assertPublic } from "./article";
import type { Store } from "./store";

/**
 * Books that arrive from outside the app (the iOS Shortcut): an EPUB file is imported into the Library the way the app's
 * own import does it; the title and author Apple Books shares (it never shares the file) make a "no file yet" Library
 * entry, once a metadata lookup confirms it is a real book; an EPUB that arrives later fills the entry in.
 */

export const BOOK_FILE = "book.epub";
export const COVER_FILE = "cover";
const MAX_COVER = 3 * 1024 * 1024;
const LOOKUP_MS = 7000;

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
/** The id of a book from its file: the first 20 hex digits of SHA-256, as the app makes it. */
export const bookIdOf = (bytes: Uint8Array) => sha(bytes).slice(0, 20);

type Row = { id: string; f: Record<string, unknown> };
const plain = (f: Fields): Record<string, unknown> => Object.fromEntries(Object.entries(f).filter(([, [value]]) => value !== null).map(([key, [value]]) => [key, value]));

/** Every book in the Library (not removed). */
function liveBooks(store: Store): Row[] {
  const rows = store.db.prepare("SELECT id, f FROM records WHERE kind = 'book'").all() as { id: string; f: string }[];
  return rows.map((row) => ({ id: row.id, f: plain(JSON.parse(row.f) as Fields) })).filter((row) => row.f.deleted !== true);
}
const bookRow = (store: Store, id: string): { have: Fields | null } => {
  const row = store.db.prepare("SELECT f FROM records WHERE kind = 'book' AND id = ?").get(id) as { f: string } | undefined;
  return { have: row ? (JSON.parse(row.f) as Fields) : null };
};
const write = (store: Store, id: string, record: Record<string, unknown>, now: number) => {
  const f: Fields = {};
  for (const [name, value] of Object.entries(record)) f[name] = [value === undefined ? null : value, now];
  store.apply([{ kind: "book", id, f }], now);
};

export type Imported = { id: string; title: string; author: string; existed: boolean; attached?: boolean };

/** A hook for PDF reading in the Library: set by the PDF importer when it exists. Until then a PDF stays a file card in the Inbox. */
export const pdfImporter: { current: ((store: Store, bytes: Uint8Array, name: string, now: number) => Promise<Imported> | Imported) | null } = { current: null };

/** Whether bytes are an EPUB (a zip whose first entry is the `mimetype` file saying so, or any zip the name or type calls an EPUB). */
export function isEpub(bytes: Uint8Array, name = "", mime = ""): boolean {
  const zip = bytes.length > 30 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4;
  if (!zip) return false;
  const head = new TextDecoder("latin1").decode(bytes.slice(0, 200));
  if (head.includes("application/epub+zip") || /epub/i.test(mime) || /\.epub$/i.test(name)) return true;
  // The EPUB rule: the first entry is a file called "mimetype" (other zips, like a .docx, start with something else).
  const nameLength = (bytes[26] ?? 0) | ((bytes[27] ?? 0) << 8);
  if (head.slice(30, 30 + nameLength) === "mimetype" && !/vnd\.|opendocument/i.test(head)) return true;
  // Some iOS/macOS/Calibre EPUBs pack __MACOSX/ or META-INF/ before mimetype, and Shortcuts may send name="file" + octet-stream.
  // Check the leading bytes and the ZIP central directory at the end for META-INF/container.xml or application/epub+zip.
  const lead = new TextDecoder("latin1").decode(bytes.slice(0, Math.min(bytes.length, 8192)));
  if (lead.includes("META-INF/container.xml") || lead.includes("application/epub+zip")) return true;
  if (bytes.length > 8192) {
    const tail = new TextDecoder("latin1").decode(bytes.slice(Math.max(0, bytes.length - 16384)));
    if (tail.includes("META-INF/container.xml")) return true;
  }
  return false;
}
export const isPdf = (bytes: Uint8Array) => bytes.length > 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;

/**
 * Import an EPUB as a Library book: the same record and files as the app's own import (book.epub, cover), written like a
 * synced edit so every device pulls it. The same file twice is one book. An EPUB that matches a "no file yet" entry
 * (same title and author) fills that entry in instead of making a second book. Throws EpubError for a file that cannot be read.
 */
export function importEpub(store: Store, bytes: Uint8Array, now = Date.now()): Imported {
  const id = bookIdOf(bytes);
  const known = liveBooks(store).find((row) => row.id === id || row.f.sha === id);
  if (known && (known.f.noFile !== true) && store.fileInfo(known.id, BOOK_FILE)) return { id: known.id, title: String(known.f.title || ""), author: String(known.f.author || ""), existed: true };
  const { book: parsed } = parseEpubBytes(bytes, { strict: true });
  assertReadable(parsed);
  const waiting = liveBooks(store).find((row) => row.f.noFile === true && sameWork({ title: String(row.f.title || ""), author: String(row.f.author || "") }, { title: parsed.title, author: parsed.author }));
  const target = waiting?.id || id;
  store.putFile(target, BOOK_FILE, bytes);
  const mime = parsed.cover?.mime;
  if (parsed.cover && mime) store.putFile(target, COVER_FILE, parsed.cover.bytes);
  if (waiting) {
    const have = waiting.f;
    write(store, target, {
      wordCount: parsed.wordCount,
      spine: parsed.spine,
      toc: parsed.toc,
      coverMime: mime || have.coverMime,
      noFile: null,
      sha: id,
      title: String(have.title || "").trim() ? have.title : parsed.title,
      author: String(have.author || "").trim() ? have.author : parsed.author,
    }, now);
    return { id: target, title: String(have.title || parsed.title), author: String(have.author || parsed.author), existed: false, attached: true };
  }
  const colors = hashColor(parsed.title);
  const { have: before } = bookRow(store, id);
  write(store, id, {
    title: parsed.title,
    author: parsed.author,
    addedAt: now,
    wordCount: parsed.wordCount,
    color: colors.color,
    ink: colors.ink,
    progress: 0,
    spine: parsed.spine,
    toc: parsed.toc,
    coverMime: mime,
    ...(before ? { deleted: null, deletedAt: null } : {}),
  }, now);
  return { id, title: parsed.title, author: parsed.author, existed: false };
}

// ---- looking a book up (no API keys) ----

type Candidate = { title: string; author: string; cover?: string };
const cfg = () => ({
  itunes: (process.env.VELLUM_ITUNES_URL || "https://itunes.apple.com").replace(/\/$/, ""),
  openlibrary: (process.env.VELLUM_OPENLIBRARY_URL || "https://openlibrary.org").replace(/\/$/, ""),
  google: (process.env.VELLUM_GOOGLEBOOKS_URL || "https://www.googleapis.com").replace(/\/$/, ""),
  covers: (process.env.VELLUM_OPENLIBRARY_COVERS_URL || "https://covers.openlibrary.org").replace(/\/$/, ""),
  anyHost: process.env.VELLUM_ALLOW_PRIVATE_FETCH === "1",
});

async function getJson(url: string): Promise<any> {
  const response = await fetch(url, { signal: AbortSignal.timeout(LOOKUP_MS), headers: { accept: "application/json", "user-agent": "VellumReader/1.0 (personal reading app)" } });
  if (!response.ok) throw new Error(`lookup ${response.status}`);
  return JSON.parse(await response.text());
}

async function fromItunes(title: string, author: string): Promise<Candidate[]> {
  const c = cfg();
  // Apple's search drops a book when a translator is in the query, so ask with the first author, then the title alone.
  const first = author.split(/,|&|\band\b/i)[0]?.trim() || "";
  const seen = new Set<string>();
  const results: any[] = [];
  for (const term of [`${title} ${first}`.trim(), title]) {
    if (seen.has(term)) continue;
    seen.add(term);
    const body = await getJson(`${c.itunes}/search?${new URLSearchParams({ term: term.slice(0, 200), entity: "ebook", limit: "10" })}`);
    results.push(...(body.results || []));
    if (results.some((r) => r.trackName && sameWork({ title: String(r.trackName), author: String(r.artistName || "") }, { title, author }))) break;
  }
  return results.map((r: any) => ({ title: String(r.trackName || ""), author: String(r.artistName || ""), cover: typeof r.artworkUrl100 === "string" ? r.artworkUrl100.replace(/\/\d+x\d+bb\.(jpg|png)$/, "/600x600bb.$1") : undefined }));
}
async function fromOpenLibrary(title: string, author: string): Promise<Candidate[]> {
  const c = cfg();
  const body = await getJson(`${c.openlibrary}/search.json?${new URLSearchParams({ q: `${title} ${author.split(/,|&|\band\b/i)[0] || ""}`.trim().slice(0, 200), limit: "10", fields: "title,author_name,cover_i" })}`);
  return (body.docs || []).map((d: any) => ({ title: String(d.title || ""), author: (d.author_name || []).join(", "), cover: d.cover_i ? `${c.covers}/b/id/${d.cover_i}-L.jpg?default=false` : undefined }));
}
async function fromGoogle(title: string, author: string): Promise<Candidate[]> {
  const c = cfg();
  const body = await getJson(`${c.google}/books/v1/volumes?${new URLSearchParams({ q: `intitle:"${title}" inauthor:"${author.split(",")[0] || ""}"`, maxResults: "10", printType: "books" })}`);
  return (body.items || []).map((i: any) => ({ title: String(i.volumeInfo?.title || ""), author: (i.volumeInfo?.authors || []).join(", "), cover: typeof i.volumeInfo?.imageLinks?.thumbnail === "string" ? i.volumeInfo.imageLinks.thumbnail.replace(/^http:/, "https:") : undefined }));
}

/** ISBN-10 or ISBN-13, hyphens and spaces ignored. */
export function normalizeIsbn(raw: string): string | null {
  const value = raw.replace(/[-\s]/g, "").toUpperCase();
  if (/^\d{9}[\dX]$/.test(value) || /^(97[89])\d{10}$/.test(value)) return value;
  return null;
}

/** A book record from an ISBN (Open Library, then Google Books). */
export async function lookupByIsbn(isbn: string): Promise<Candidate | null> {
  const id = normalizeIsbn(isbn);
  if (!id) return null;
  const c = cfg();
  try {
    const body = await getJson(`${c.openlibrary}/search.json?${new URLSearchParams({ isbn: id, limit: "5", fields: "title,author_name,cover_i" })}`);
    const doc = (body.docs || []).find((d: any) => d.title);
    if (doc) return { title: String(doc.title || ""), author: (doc.author_name || []).join(", "), cover: doc.cover_i ? `${c.covers}/b/id/${doc.cover_i}-L.jpg?default=false` : undefined };
  } catch { /* try Google */ }
  try {
    const body = await getJson(`${c.google}/books/v1/volumes?${new URLSearchParams({ q: `isbn:${id}`, maxResults: "5", printType: "books" })}`);
    const item = (body.items || [])[0];
    const info = item?.volumeInfo;
    if (info?.title) return { title: String(info.title || ""), author: (info.authors || []).join(", "), cover: typeof info.imageLinks?.thumbnail === "string" ? info.imageLinks.thumbnail.replace(/^http:/, "https:") : undefined };
  } catch { /* no public record for this ISBN */ }
  return null;
}

/**
 * Is this a real book? Looks the title and author up (Apple's book search, then Open Library, then Google Books) and
 * confirms only when a result has the same title and shares an author. Nothing found, or no network: null (not a book).
 */
export async function confirmBook(title: string, author: string): Promise<Candidate | null> {
  const target = { title, author };
  const tries: ((t: string, a: string) => Promise<Candidate[]>)[] = [fromItunes, fromOpenLibrary, fromGoogle];
  let found = null as Candidate | null;
  for (const source of tries) {
    try {
      const hits = (await source(title, author)).filter((hit) => hit.title && sameWork(hit, target));
      if (hits.length) {
        const best = hits.find((hit) => hit.cover) || hits[0]!;
        found = found ? { ...found, cover: found.cover || best.cover } : best;
        if (found.cover) return found;
      }
    } catch { /* this source is down or limited: try the next */ }
  }
  return found;
}

/** An Apple Books page address (…/id1531234567) is a book: Apple's own lookup says which. */
export async function lookupAppleBookId(id: string): Promise<Candidate | null> {
  try {
    const body = await getJson(`${cfg().itunes}/lookup?${new URLSearchParams({ id, entity: "ebook" })}`);
    const r = (body.results || []).find((x: any) => x.trackName && (x.kind === "ebook" || x.wrapperType === "ebook" || x.artworkUrl100)) || (body.results || [])[0];
    if (!r?.trackName) return null;
    return { title: String(r.trackName), author: String(r.artistName || ""), cover: typeof r.artworkUrl100 === "string" ? r.artworkUrl100.replace(/\/\d+x\d+bb\.(jpg|png)$/, "/600x600bb.$1") : undefined };
  } catch {
    return null;
  }
}

const COVER_HOST = /(^|\.)(mzstatic\.com|openlibrary\.org|archive\.org|books\.google\.com|googleusercontent\.com)$/i;
export async function fetchCover(raw: string): Promise<{ bytes: Uint8Array; mime: string } | null> {
  try {
    const url = new URL(raw);
    const c = cfg();
    if (url.protocol !== "https:" && !c.anyHost) return null;
    if (!c.anyHost && !COVER_HOST.test(url.hostname)) return null;
    await assertPublic(url, c.anyHost);
    const response = await fetch(url, { signal: AbortSignal.timeout(LOOKUP_MS), redirect: "follow", headers: { "user-agent": "VellumReader/1.0" } });
    if (!response.ok) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!bytes.length || bytes.length > MAX_COVER) return null;
    const mime = bytes[0] === 0xff && bytes[1] === 0xd8 ? "image/jpeg" : bytes[0] === 0x89 && bytes[1] === 0x50 ? "image/png" : "";
    return mime ? { bytes, mime } : null;
  } catch {
    return null;
  }
}

/** The id of a "no file yet" entry: the same title and first author is the same entry. */
export const waitingIdOf = (title: string, author: string) => `w-${createHash("sha256").update(`${norm(title)}|${norm(author.split(/,|&|\band\b/i)[0] || "")}`).digest("hex").slice(0, 20)}`;

/**
 * A Library entry for a book that has no file yet: title, author and cover, waiting for an EPUB. If the Library already
 * holds that book, nothing is added and that book is returned.
 */
export async function addWaitingBook(store: Store, meta: { title: string; author: string; cover?: string }, now = Date.now()): Promise<Imported> {
  const title = meta.title.trim().slice(0, 300);
  const author = meta.author.trim().slice(0, 300);
  const same = liveBooks(store).find((row) => sameWork({ title: String(row.f.title || ""), author: String(row.f.author || "") }, { title, author }));
  if (same) return { id: same.id, title: String(same.f.title), author: String(same.f.author || ""), existed: true };
  const id = waitingIdOf(title, author);
  const { have } = bookRow(store, id);
  const cover = meta.cover ? await fetchCover(meta.cover) : null;
  if (cover) store.putFile(id, COVER_FILE, cover.bytes);
  const colors = hashColor(title);
  write(store, id, {
    title,
    author,
    addedAt: now,
    wordCount: 0,
    color: colors.color,
    ink: colors.ink,
    progress: 0,
    spine: [],
    toc: [],
    kind: "book",
    noFile: true,
    coverMime: cover?.mime,
    ...(have ? { deleted: null, deletedAt: null } : {}),
  }, now);
  return { id, title, author, existed: false };
}

export { EpubError };
