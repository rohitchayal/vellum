import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Context, Hono } from "hono";
import { hashColor } from "../src/spine/color";
import { ensureArticleCard, existingLinkCard } from "./todo";
import { ARTICLE_FILE, articleIdFromDigest, buildArticleHtml, normalizeUrl } from "../shared/articleDoc";
import { classify, inboxCard, type InboxInput } from "../shared/inbox";
import type { Fields } from "../shared/sync";
import { isAppleBooksUrl, bookShareShape } from "../shared/books";
import { addWaitingBook, confirmBook, EpubError, importEpub, isEpub, isPdf, lookupAppleBookId, pdfImporter } from "./books";
import { extractArticle, readLink, type Article } from "./article";
import type { Store } from "./store";

/**
 * Capture from outside the app (the iOS Shortcut): POST /api/capture with a per-device key as a Bearer token.
 * A URL, text or an image becomes an Inbox card in the Vault, written into the store like any synced edit.
 * Keys are made, listed and revoked from the app (behind the login); the server keeps only a hash of each.
 * Key values are never logged.
 */
const PREFIX = "vc_";
export const MAX_IMAGE = 15 * 1024 * 1024;
const MAX_TEXT = 20_000;
/** Page HTML the iPhone Shortcut may send when the server itself is blocked. A few megabytes is enough for a loaded Safari page. */
export const MAX_HTML = 5 * 1024 * 1024;
/** A book or PDF shared in can be bigger than a photo. */
export const MAX_UPLOAD = 80 * 1024 * 1024;

type TokenRow = { id: string; label: string; hash: string; created_at: number; last_used_at: number | null; uses: number; revoked_at: number | null };

const hash = (secret: string) => createHash("sha256").update(`vellum-capture:${secret}`).digest("hex");
export const newCardId = () => `n-${Date.now().toString(36)}${randomBytes(4).toString("hex")}`;

export function makeToken(store: Store, label: string): { id: string; token: string } {
  const id = randomBytes(6).toString("hex");
  const secret = randomBytes(24).toString("base64url");
  store.db.prepare("INSERT INTO capture_tokens (id, label, hash, created_at) VALUES (?, ?, ?, ?)").run(id, label, hash(secret), Date.now());
  return { id, token: `${PREFIX}${id}.${secret}` };
}

export function checkToken(store: Store, header: string | undefined): TokenRow | null {
  const raw = (header || "").replace(/^Bearer\s+/i, "").trim();
  if (!raw.startsWith(PREFIX)) return null;
  const [id, secret] = raw.slice(PREFIX.length).split(".");
  if (!id || !secret || !/^[a-f0-9]{12}$/.test(id)) return null;
  const row = store.db.prepare("SELECT * FROM capture_tokens WHERE id = ?").get(id) as TokenRow | undefined;
  if (!row || row.revoked_at) return null;
  const a = Buffer.from(row.hash, "hex");
  const b = Buffer.from(hash(secret), "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return row;
}

const hits = new Map<string, number[]>();
function allow(key: string, perMinute = 20): boolean {
  const now = Date.now();
  const recent = (hits.get(key) || []).filter((time) => now - time < 60_000);
  recent.push(now);
  hits.set(key, recent);
  return recent.length <= perMinute;
}

type Incoming = { url?: string; text?: string; note?: string; as?: string; title?: string; html?: string; image?: { bytes: Uint8Array; mime: string }; file?: { bytes: Uint8Array; name: string; mime: string } };

/** What the bytes are, whatever the Shortcut called them: the picture formats Vellum keeps. */
export function sniffImage(bytes: Uint8Array): string | null {
  const at = (i: number, ...want: number[]) => want.every((value, k) => bytes[i + k] === value);
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (at(0, 0x89, 0x50, 0x4e, 0x47)) return "image/png";
  if (at(0, 0x47, 0x49, 0x46, 0x38)) return "image/gif";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  if (at(4, 0x66, 0x74, 0x79, 0x70)) {
    const brand = String.fromCharCode(...bytes.slice(8, 12));
    if (/^(heic|heix|hevc|hevx|heim|heis)/.test(brand)) return "image/heic";
    if (/^(mif1|msf1|heif)/.test(brand)) return "image/heif";
  }
  return null;
}

/**
 * A file the Shortcut passed as the body: a link file (.webloc, .url, a saved web archive, a uri-list) gives its
 * address; any other text is the text. Never invents an address.
 */
export function fromFileText(raw: string): { url?: string; text?: string } {
  const text = raw.replace(/^\uFEFF/, "");
  const webloc = /<key>\s*URL\s*<\/key>\s*<string>\s*([^<\s]+)\s*<\/string>/i.exec(text);
  if (webloc) return { url: decodeXml(webloc[1]) };
  const internet = /^\s*URL\s*=\s*(\S+)/im.exec(text);
  if (/\[InternetShortcut\]/i.test(text) && internet) return { url: internet[1] };
  const archive = /<key>\s*WebResourceURL\s*<\/key>\s*<string>\s*([^<\s]+)\s*<\/string>/i.exec(text);
  if (archive) return { url: decodeXml(archive[1]) };
  if (/^bplist00/.test(text) || /^<\?xml[^>]*>\s*<!DOCTYPE plist/i.test(text)) {
    // A binary web archive: the page address is stored as plain text next to its key.
    const near = /WebResourceURL[^\x21-\x7e]{0,8}(https?:\/\/[\x21-\x7e]+)/.exec(text) || /(https?:\/\/[\x21-\x7e]+)/.exec(text);
    return near ? { url: near[1].replace(/[\x00-\x1f].*$/s, "") } : {};
  }
  // text/uri-list: comment lines start with #.
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith("#"));
  if (lines.length && lines.every((line) => /^https?:\/\/\S+$/i.test(line))) return { url: lines[0] };
  return { text };
}

const decodeXml = (value: string) => value.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'");
const decodeBytes = (bytes: Uint8Array): string | null => {
  if (!bytes.length || bytes.length > 2 * 1024 * 1024) return null;
  // Binary plists hold readable ASCII between control bytes, so read them as Latin-1; text files as UTF-8.
  if (bytes[0] === 0x62 && bytes[1] === 0x70 && bytes[2] === 0x6c && bytes[3] === 0x69) return new TextDecoder("latin1").decode(bytes);
  if (bytes.slice(0, 4096).includes(0)) return null;
  return new TextDecoder("utf-8").decode(bytes);
};

const str = (value: unknown) => (typeof value === "string" ? value : Array.isArray(value) ? value.filter((v) => typeof v === "string").join("\n") : undefined);
const first = (...values: (string | undefined)[]) => values.find((value) => value && value.trim());

async function incomingFromBytes(bytes: Uint8Array, mime: string, extra: Incoming, name = ""): Promise<Incoming> {
  const image = mime.startsWith("image/") ? mime : sniffImage(bytes);
  if (image) return { ...extra, image: { bytes, mime: image } };
  if (!bytes.length) return extra;
  // A book or a PDF (or any other file): kept whole, never read as text.
  if (isEpub(bytes, name, mime) || isPdf(bytes)) return { ...extra, file: { bytes, name, mime } };
  const text = decodeBytes(bytes);
  if (text === null) return { ...extra, file: { bytes, name, mime } };
  const found = fromFileText(text);
  return { ...extra, url: extra.url || found.url, text: found.text ?? extra.text };
}

async function readIncoming(c: Context): Promise<Incoming | null> {
  const type = (c.req.header("content-type") || "").toLowerCase();
  const q = (name: string) => c.req.query(name) || undefined;
  const fromQuery: Incoming = { url: first(q("url"), q("link")), note: first(q("note"), q("comment")), as: q("as"), title: q("title"), html: q("html") };
  const merge = (body: Incoming): Incoming => ({
    url: first(body.url, fromQuery.url),
    text: body.text,
    note: first(body.note, fromQuery.note),
    as: first(body.as, fromQuery.as),
    title: first(body.title, fromQuery.title),
    html: clipHtml(body.html) ?? clipHtml(fromQuery.html),
    image: body.image,
    file: body.file,
  });
  if (type.startsWith("image/")) {
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    return merge({ image: { bytes, mime: type.split(";")[0] } });
  }
  if (type.includes("multipart/form-data") || type.includes("application/x-www-form-urlencoded")) {
    const form = await c.req.parseBody().catch(() => null);
    if (!form) return null;
    const pick = (...names: string[]) => first(...names.map((name) => (typeof form[name] === "string" ? (form[name] as string) : undefined)));
    const htmlPart = form.html ?? form.page;
    let html: string | undefined;
    try {
      if (typeof htmlPart === "string") html = htmlPart;
      else if (htmlPart instanceof File && htmlPart.size <= MAX_HTML) html = await htmlPart.text();
    } catch {
      html = undefined;
    }
    const base: Incoming = {
      url: pick("url", "URL", "link", "href"),
      text: pick("text", "input", "body", "content"),
      note: pick("note", "comment"),
      as: pick("as"),
      title: pick("title", "name"),
      html,
    };
    // A file part: a picture, or a file that holds a link or some text (a Shortcut "File" field sends Shortcut Input this way).
    // An `html` file part is the page the phone already loaded, not a shared book or photo.
    const asFile = (value: unknown): File | undefined => (value instanceof File ? value : Array.isArray(value) ? value.find((v): v is File => v instanceof File) : undefined);
    const file = ["image", "file", "photo", "input", "attachment"].map((name) => asFile(form[name])).find(Boolean)
      || Object.entries(form).filter(([name]) => name !== "html" && name !== "page").map(([, value]) => asFile(value)).find(Boolean);
    if (file) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const mime = (file.type || "").toLowerCase();
      return merge(await incomingFromBytes(bytes, mime, base, file.name || ""));
    }
    return merge(base);
  }
  if (type.includes("json")) {
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | string | null;
    if (typeof body === "string") return merge({ text: body });
    if (!body || typeof body !== "object") return null;
    return merge({
      url: first(str(body.url), str(body.URL), str(body.link), str(body.href), str(body.urls)),
      text: first(str(body.text), str(body.input), str(body.content), str(body.body)),
      note: first(str(body.note), str(body.comment)),
      as: str(body.as),
      title: first(str(body.title), str(body.name)),
      html: first(str(body.html), str(body.page)),
    });
  }
  // A raw body (what "Get Contents of URL" sends with a File or Text body): text, a link file, or a picture with no honest type.
  const bytes = new Uint8Array(await c.req.arrayBuffer().catch(() => new ArrayBuffer(0)));
  const disp = c.req.header("content-disposition") || "";
  const dispName = /filename\*=UTF-8''([^;\s]+)/i.exec(disp)?.[1] || /filename="([^"]+)"/i.exec(disp)?.[1] || /filename=([^;\s]+)/i.exec(disp)?.[1] || "";
  let decodedDisp = dispName;
  try { decodedDisp = decodeURIComponent(dispName); } catch { /* keep raw */ }
  return merge(await incomingFromBytes(bytes, type.split(";")[0] || "", {}, q("filename") || q("name") || decodedDisp));
}

export const MIME_OF: Record<string, string> = { jpg: "image/jpeg", png: "image/png", heic: "image/heic", heif: "image/heif", webp: "image/webp", gif: "image/gif" };

export function extOf(mime: string): string | null {
  if (mime === "image/jpeg" || mime === "image/jpg") return "jpg";
  if (mime === "image/png") return "png";
  if (mime === "image/heic") return "heic";
  if (mime === "image/heif") return "heif";
  if (mime === "image/webp") return "webp";
  if (mime === "image/gif") return "gif";
  return null;
}

const SITE_SEPARATOR = /\s(?:[-–—|·•]|::)\s\S/;
/** "Hugging the X-Axis - David Perell": a page title that arrived without its link (not words someone selected). */
export function looksLikeTitle(text: string): boolean {
  const t = text.trim();
  if (!t || t.includes("\n") || t.length > 140 || t.split(/\s+/).length < 2) return false;
  if (/^["“«„'‘]/.test(t) || /[.!?…:;"”'’]$/.test(t)) return false;
  return SITE_SEPARATOR.test(t);
}

/**
 * A Files-app share that arrived as a name only. The Shortcut's `url` field is Text, so iOS sends the display
 * name ("ThinkingInSystems" or "Book.epub") and never the file. Do not keep that name as an idea.
 */
export function looksLikeSharedFilename(text: string): boolean {
  const t = text.trim();
  if (!t || /\r|\n/.test(t) || t.length > 180) return false;
  if (/^file:\/\//i.test(t)) return true;
  const base = t.replace(/^.*[\\/]/, "");
  if (!base) return false;
  if (/\.(epub|pdf|mobi|azw3?|ibooks|cbz|cbr|txt|md|docx?|rtf|png|jpe?g|heic|heif|gif|webp|zip|pages|mp3|m4a)$/i.test(base)) return true;
  if (t.includes("/") || t.includes("\\")) return true;
  if (/\s/.test(t) || /[.!?:,]/.test(t)) return false;
  // iOS often sends the display name with no extension, e.g. "ThinkingInSystems".
  return /[a-z][A-Z]/.test(base);
}

/**
 * An address with a little text around it ("Title\nhttps://…", "Look at this https://…"). In a field that is meant to hold an
 * address (`anyText`) the first one wins whatever surrounds it; in free text it must be the only address with at most a short
 * remark beside it, so a quote that merely mentions a link stays a quote. The words around it become the title, if any.
 */
export function findLink(raw: string, options: { anyText?: boolean } = {}): { url: string; title: string } | null {
  const urls = raw.match(/https?:\/\/[^\s<>"]+/gi) || [];
  const first = urls[0];
  if (!first) return null;
  if (!options.anyText && (urls.length !== 1 || raw.length - first.length > 200)) return null;
  const url = first.replace(/[).,;!?]+$/, "");
  const title = raw.replace(first, "\n").split(/\r?\n/).map((line) => line.replace(/^[\s"“”'‘’([<-]+|[\s"“”'‘’)\]>:-]+$/g, "").trim()).find(Boolean) || "";
  return { url, title: title.slice(0, 300) };
}

/** Drop page HTML that is empty or larger than the cap, so a huge body never reaches Readability. */
export function clipHtml(raw: unknown): string | undefined {
  // Empty, missing or non-string values are ignored; they must never fail a normal capture.
  if (typeof raw !== "string") return undefined;
  const text = raw.trim();
  if (!text || Buffer.byteLength(text, "utf8") > MAX_HTML) return undefined;
  return text;
}

/**
 * The same readability pass used on a server-fetched page, run on HTML the iPhone already loaded.
 * Challenge and access-denied pages are refused, just as they are when the server fetches them.
 */
export function articleFromPhoneHtml(html: string | undefined, rawUrl: string): Article | null {
  const page = clipHtml(html);
  if (!page) return null;
  try {
    return extractArticle(page, withoutFragment(rawUrl));
  } catch {
    return null;
  }
}

const withoutFragment = (raw: string) => { try { return normalizeUrl(raw); } catch { return raw; } };

/** Presence, byte length and outcome only. Never the HTML, the URL, the title or a token. */
function logCapturePath(html: unknown, path: "server-article" | "phone-html" | "inbox-link") {
  const length = typeof html === "string" ? Buffer.byteLength(html, "utf8") : 0;
  console.info(`capture: html=${typeof html === "string" && html.trim() ? "yes" : "no"} length=${length} path=${path}`);
}
const sha256hex = (text: string) => createHash("sha256").update(text).digest("hex");

/**
 * Save a readable web page into the Library as an article: the same book record and article.html a device makes
 * with "Save as article", written like a synced edit so every device pulls it. Returns the book id.
 * Sharing the same address again keeps the one book (a removed one is brought back).
 */
export function saveArticleBook(store: Store, article: Article, now = Date.now()): { id: string; title: string; existed: boolean } {
  const url = normalizeUrl(article.url);
  const id = articleIdFromDigest(sha256hex(url));
  const title = article.title || new URL(url).hostname;
  const row = store.db.prepare("SELECT f FROM records WHERE kind = 'book' AND id = ?").get(id) as { f: string } | undefined;
  const have = row ? (JSON.parse(row.f) as Fields) : null;
  if (have && have.deleted?.[0] !== true && store.fileInfo(id, ARTICLE_FILE)) return { id, title: (have.title?.[0] as string) || title, existed: true };
  const html = buildArticleHtml({ url, title, byline: article.byline, siteName: article.siteName, html: article.html });
  store.putFile(id, ARTICLE_FILE, new TextEncoder().encode(html));
  const colors = hashColor(title);
  const chars = article.chars || html.length;
  const record: Record<string, unknown> = {
    title,
    author: article.byline || article.siteName || new URL(url).hostname.replace(/^www\./, ""),
    addedAt: now,
    wordCount: Math.round((article.chars || 0) / 5.5),
    color: colors.color,
    ink: colors.ink,
    progress: 0,
    spine: [{ href: ARTICLE_FILE, title, chars }],
    toc: [{ title, href: ARTICLE_FILE, spineIndex: 0 }],
    kind: "article",
    url,
    siteName: article.siteName,
  };
  if (have) { record.deleted = false; record.deletedAt = null; }
  const f: Fields = {};
  for (const [name, value] of Object.entries(record)) if (value !== undefined) f[name] = [value, now];
  store.apply([{ kind: "book", id, f }], now);
  return { id, title, existed: false };
}

/**
 * One shared or pasted thing: a readable web page becomes an article in the Library; anything else becomes an
 * Inbox card (and its image file), written like a synced edit. Whatever happens, the capture is kept.
 */
export async function keepIncoming(store: Store, incoming: Incoming, from?: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const id = newCardId();
  const now = Date.now();
  const note = incoming.note?.trim().slice(0, 4000) || undefined;
  let input: InboxInput | null = null;
  let extra: Record<string, unknown> = {};
  let hint = "";

  if (incoming.image && incoming.image.bytes.length) {
    if (incoming.image.bytes.length > MAX_IMAGE) return { status: 413, body: { message: "That image is too large (15 MB at most)." } };
    const ext = extOf(incoming.image.mime);
    if (!ext) return { status: 415, body: { message: "That kind of image cannot be kept (JPEG, PNG, HEIC, WebP or GIF)." } };
    const name = `image.${ext}`;
    store.putFile(id, name, incoming.image.bytes);
    input = { kind: "image", text: "", note };
    extra = { image: name, imageMime: MIME_OF[ext] };
  } else {
    const raw = (incoming.url || incoming.text || "").trim().slice(0, MAX_TEXT);
    // A book file goes to the Library; the same for a PDF once the Library can read PDFs. A file is never dropped:
    // what the Library cannot take becomes a file card in the Inbox. (A link in the same share wins over a page the phone turned into a file.)
    if (incoming.file?.bytes.length) {
      const { bytes, mime } = incoming.file;
      const epub = isEpub(bytes, incoming.file.name, mime);
      if (epub || !findLink(raw, { anyText: true })) {
        const name = incoming.file.name || incoming.title || "";
        if (epub) {
          try {
            const made = importEpub(store, bytes, now);
            return { status: 201, body: { ok: true, id: made.id, kind: "book", existed: made.existed, ...(made.attached ? { attached: true } : {}), message: made.existed ? `Already in your Library: ${made.title}` : `Book added to your Library: ${made.title}` } };
          } catch (error) {
            console.warn("capture: an EPUB could not be imported, kept as a file card:", error instanceof EpubError ? error.message : "error");
            hint = " (could not be read as a book)";
          }
        } else if (isPdf(bytes) && pdfImporter.current) {
          try {
            const made = await pdfImporter.current(store, bytes, name, now);
            return { status: 201, body: { ok: true, id: made.id, kind: "book", existed: made.existed, message: made.existed ? `Already in your Library: ${made.title}` : `Book added to your Library: ${made.title}` } };
          } catch (error) {
            console.warn("capture: a PDF could not be imported, kept as a file card:", error instanceof Error ? error.message : "error");
          }
        }
        const ext = epub ? "epub" : isPdf(bytes) ? "pdf" : (name.split(".").pop() || "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8) || "bin";
        const stored = `file.${ext}`;
        store.putFile(id, stored, bytes);
        const shown = (name || `Shared file.${ext}`).slice(0, 200);
        input = { kind: "file", text: shown, note };
        extra = { file: stored, fileMime: mime || (isPdf(bytes) ? "application/pdf" : epub ? "application/epub+zip" : "application/octet-stream"), fileSize: bytes.length };
        return await keepCard(store, id, now, input, extra, from, hint);
      }
    }
    if (!raw) return { status: 400, body: { message: "Nothing came through. Share a link, some text or an image." } };
    // Shared text was selected somewhere else, so it reads as a quote; "as": "idea" (e.g. a dictated Shortcut) keeps it as a thought.
    // Apps often share "Title https://…" or "Look at this\nhttps://…": one address and a few words is a link.
    // The `url` field of a Share-sheet Shortcut can hold "Page title\nhttps://…" (Firefox does): the first address in it is the link.
    const found = findLink(incoming.url ? raw : "", { anyText: true }) || findLink(incoming.url ? "" : raw);
    // A book shared from Files with only the Text `url` field: the name arrived, the EPUB did not.
    if (!incoming.as && !found && looksLikeSharedFilename(raw)) {
      const name = raw.trim().replace(/^.*[\\/]/, "") || raw.trim();
      return { status: 400, body: { message: `The file itself didn't come through, only its name (${name}). In the Shortcut, add a second Form field: type File, name file, value Shortcut Input. Then share it again.` } };
    }
    // An Apple Books page, or the title and authors Apple Books shares for a book (it never shares the file): a Library entry waiting for the EPUB.
    if (!incoming.as) {
      const book = await appleBook(found, raw);
      if (book) {
        try {
          const made = await addWaitingBook(store, book, now);
          return { status: 201, body: { ok: true, id: made.id, kind: "book", existed: made.existed, noFile: !made.existed, message: made.existed ? `Already in your Library: ${made.title}` : `Added to your Library: ${made.title} (no file yet: add the EPUB to read it)` } };
        } catch (error) {
          console.warn("capture: a book entry could not be made, kept as a card:", error instanceof Error ? error.message : "error");
        }
      }
    }
    let guess = found ? classify(found.url) : incoming.url ? classify(incoming.url) : classify(raw, incoming.as !== "idea");
    if (found && !incoming.title?.trim() && found.title) incoming = { ...incoming, title: found.title };
    if (!guess) return { status: 400, body: { message: "Nothing came through." } };
    // A page title with no address (Safari sent only the name): keep it as a thought, not as someone's words, and say what is missing.
    if (guess.kind === "quote" && !incoming.as && looksLikeTitle(raw)) {
      guess = { kind: "idea", text: raw };
      hint = " (no link came through: in the Shortcut, set Request Body to Form with url = Shortcut Input)";
    }
    if (guess.kind === "link") {
      let linkCard: InboxInput;
      try {
        const { peek, article } = await readLink(withoutFragment(guess.url), { allowPrivate: process.env.VELLUM_ALLOW_PRIVATE_FETCH === "1" });
        // The server always tries the URL first (open sites such as Substack stay as they are). Phone-sent HTML is
        // used only when that fetch is blocked or the page is unreadable.
        const usable = article || articleFromPhoneHtml(incoming.html, peek.url);
        if (usable) {
          try {
            const saved = saveArticleBook(store, usable, now);
            // The article is in the Library, and its to-do card is in the Inbox (one per address) until it is 95% read.
            const meta = article
              ? { title: peek.title, url: peek.url, siteName: peek.siteName, excerpt: peek.excerpt }
              : { title: usable.title, url: usable.url, siteName: usable.siteName, excerpt: usable.excerpt };
            const card = ensureArticleCard(store, saved.id, meta, { note, from, now, revive: true });
            logCapturePath(incoming.html, article ? "server-article" : "phone-html");
            return { status: 201, body: { ok: true, id: saved.id, kind: "article", article: saved.id, existed: saved.existed, message: articleMessage(saved, card) } };
          } catch (error) {
            // Never lose the capture: fall back to the link card below.
            console.warn("capture: saving the article failed, kept as a link card:", error instanceof Error ? error.message : "error");
          }
        }
        // A page that could not be fetched is titled by its address; a title the Shortcut sent is better.
        const bare = !peek.readable && !peek.excerpt && /^[a-z0-9.-]+(?:\/\S*)?$/i.test(peek.title);
        linkCard = { kind: "link", text: bare && incoming.title?.trim() ? incoming.title.trim().slice(0, 300) : peek.title, url: peek.url, siteName: peek.siteName, excerpt: peek.excerpt, readable: peek.readable, note };
        logCapturePath(incoming.html, "inbox-link");
      } catch {
        const usable = articleFromPhoneHtml(incoming.html, guess.url);
        if (usable) {
          try {
            const saved = saveArticleBook(store, usable, now);
            const card = ensureArticleCard(store, saved.id, { title: usable.title, url: usable.url, siteName: usable.siteName, excerpt: usable.excerpt }, { note, from, now, revive: true });
            logCapturePath(incoming.html, "phone-html");
            return { status: 201, body: { ok: true, id: saved.id, kind: "article", article: saved.id, existed: saved.existed, message: articleMessage(saved, card) } };
          } catch (error) {
            console.warn("capture: saving the article failed, kept as a link card:", error instanceof Error ? error.message : "error");
          }
        }
        linkCard = { kind: "link", text: incoming.title?.trim() || guess.url, url: guess.url, readable: false, note };
        logCapturePath(incoming.html, "inbox-link");
      }
      input = linkCard;
    } else if (guess.kind === "quote") {
      input = { kind: "quote", text: guess.text, attribution: guess.attribution, note };
    } else {
      input = { kind: "idea", text: guess.text, note };
    }
  }

  return keepCard(store, id, now, input, extra, from, hint);
}

/** What a saved article's share says: it waits in the Inbox until it is started; a started one is in the Library. */
function articleMessage(saved: { title: string; existed: boolean }, card: { created: boolean } | null): string {
  if (!card) return `Already in your Library: ${saved.title}`;
  return `${card.created ? "Saved to your Inbox" : "Already in your Inbox"}: ${saved.title}`;
}

/** Write one Inbox card like a synced edit and say what it was. */
function keepCard(store: Store, id: string, now: number, input: InboxInput, extra: Record<string, unknown>, from: string | undefined, hint: string): { status: number; body: Record<string, unknown> } {
  // One Inbox card per address: the same link (or YouTube video) shared twice keeps the first card (and a note typed now).
  if (input.kind === "link" && input.url) {
    const have = existingLinkCard(store, input.url);
    if (have) {
      if (input.note && !have.note) store.apply([{ kind: "highlight", id: have.id, f: { note: [input.note, now] } }], now);
      return { status: 200, body: { ok: true, id: have.id, kind: "link", existed: true, message: `Already in your Inbox: ${input.text}` } };
    }
  }
  const card = { ...inboxCard(input, id, now), ...extra, ...(from ? { capturedFrom: from } : {}) };
  const f: Fields = {};
  for (const [name, value] of Object.entries(card)) if (name !== "id" && value !== undefined) f[name] = [value, now];
  store.apply([{ kind: "highlight", id, f }], now);
  const what = input.kind === "link" ? `Link kept: ${input.text}` : input.kind === "image" ? "Image kept" : input.kind === "file" ? `File kept: ${input.text}` : input.kind === "quote" ? "Quote kept" : "Idea kept";
  return { status: 201, body: { ok: true, id, kind: input.kind, ...(extra.image ? { image: extra.image } : {}), ...(extra.file ? { file: extra.file } : {}), ...(hint.includes("no link came through") ? { titleOnly: true } : {}), message: `${what}${hint} · ${input.kind === "link" ? "in your Inbox" : "in your Vault"}` } };
}

/** Is this share a book? An Apple Books address, or the two-line title-and-authors shape confirmed by a lookup. Never invents one. */
export async function appleBook(found: { url: string; title: string } | null, raw: string): Promise<{ title: string; author: string; cover?: string } | null> {
  if (found && isAppleBooksUrl(found.url)) {
    const id = /\/id(\d+)/.exec(found.url)?.[1];
    const looked = id ? await lookupAppleBookId(id) : null;
    if (looked) return { title: looked.title, author: looked.author, cover: looked.cover };
    // Apple would not say: the words shared beside the address can still be the title and the authors.
    const shape = bookShareShape(raw.replace(found.url, "\n"));
    const sure = shape ? await confirmBook(shape.title, shape.author) : null;
    return shape && sure ? { ...shape, cover: sure.cover } : null;
  }
  if (found) return null;
  const shape = bookShareShape(raw);
  if (!shape) return null;
  const sure = await confirmBook(shape.title, shape.author);
  return sure ? { ...shape, cover: sure.cover } : null;
}

export function mountCapture(app: Hono, store: Store | null) {
  // Keys: behind the app's login (the gate lets only POST /api/capture through without a session).
  app.get("/api/capture/tokens", (c) => {
    if (!store) return c.json({ tokens: [], enabled: false });
    const rows = store.db.prepare("SELECT id, label, created_at, last_used_at, uses FROM capture_tokens WHERE revoked_at IS NULL ORDER BY created_at DESC").all();
    return c.json({ enabled: true, tokens: rows });
  });
  app.post("/api/capture/tokens", async (c) => {
    if (!store) return c.json({ message: "Capture needs the cloud store." }, 503);
    const body = (await c.req.json().catch(() => ({}))) as { label?: string };
    const label = String(body.label || "iPhone").trim().slice(0, 60) || "iPhone";
    const count = (store.db.prepare("SELECT COUNT(*) AS n FROM capture_tokens WHERE revoked_at IS NULL").get() as { n: number }).n;
    if (count >= 20) return c.json({ message: "Too many keys. Revoke one first." }, 400);
    const made = makeToken(store, label);
    return c.json({ id: made.id, label, token: made.token }, 201, { "cache-control": "no-store" });
  });
  app.delete("/api/capture/tokens/:id", (c) => {
    if (!store) return c.json({ message: "Capture needs the cloud store." }, 503);
    const changed = store.db.prepare("UPDATE capture_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").run(Date.now(), c.req.param("id")).changes;
    return changed ? c.json({ ok: true }) : c.json({ message: "No such key." }, 404);
  });

  // An image pasted or picked in the Vault inbox (behind the login, unlike /api/capture).
  app.post("/api/inbox/image", async (c) => {
    if (!store) return c.json({ message: "Images need the cloud store." }, 503);
    if (Number(c.req.header("content-length") || 0) > MAX_IMAGE + 64 * 1024) return c.json({ message: "That image is too large (15 MB at most)." }, 413);
    const incoming = await readIncoming(c);
    if (!incoming?.image) return c.json({ message: "Send one image." }, 400);
    const kept = await keepIncoming(store, incoming);
    return c.json(kept.body, kept.status as 201);
  });

  app.post("/api/capture", async (c) => {
    if (!store) return c.json({ message: "Capture needs the cloud store." }, 503);
    const ip = c.req.header("x-forwarded-for") || "local";
    if (!allow(`ip:${ip}`, 40)) return c.json({ message: "Too many requests. Give it a moment." }, 429);
    const row = checkToken(store, c.req.header("authorization"));
    if (!row) return c.json({ message: "That capture key is not valid (it may have been revoked). Make a new one in Vellum › Vault › iPhone Shortcut." }, 401);
    if (!allow(`key:${row.id}`)) return c.json({ message: "Too many captures in a minute. Give it a moment." }, 429);
    if (Number(c.req.header("content-length") || 0) > MAX_UPLOAD + 64 * 1024) return c.json({ message: "That is too large to keep (80 MB at most)." }, 413);
    const incoming = await readIncoming(c);
    if (!incoming) return c.json({ message: "Nothing came through. Share a link, some text or an image." }, 400);
    const kept = await keepIncoming(store, incoming, row.label);
    if (kept.status === 201) store.db.prepare("UPDATE capture_tokens SET last_used_at = ?, uses = uses + 1 WHERE id = ?").run(Date.now(), row.id);
    return c.json(kept.body, kept.status as 201);
  });
}
