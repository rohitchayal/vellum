import { unzipSync, strFromU8 } from "fflate";
import { deriveToc, isTrivial, tidy } from "./toc";

export type SpineItem = { href: string; title: string; chars: number };
/**
 * One line of the contents. `anchor` is an element id inside the chapter; `find` (with `nth`) names words to look for when the
 * book gives no id: the nth place in the chapter where they stand alone as a heading.
 */
export type TocItem = { title: string; href: string; spineIndex: number; anchor?: string; find?: string; nth?: number };

export type ParsedBook = {
  title: string;
  author: string;
  language: string;
  wordCount: number;
  spine: SpineItem[];
  toc: TocItem[];
  cover?: { path: string; mime: string; bytes: Uint8Array };
  encrypted: boolean;
  /** Chapters the package lists that are not in the file (empty for a sound book). */
  missing?: string[];
  /** Whether any chapter draws a picture (a book of pictures has no text to count). */
  pictures?: boolean;
};

type Files = Map<string, Uint8Array>;

export class EpubError extends Error {}

export function parseEpubBytes(data: Uint8Array, options: { strict?: boolean } = {}): { book: ParsedBook; files: Files } {
  let raw: Record<string, Uint8Array>;
  try {
    raw = unzipSync(data);
  } catch {
    throw new EpubError("This isn't a valid EPUB: the file couldn't be unpacked. It may be damaged or only partly downloaded.");
  }
  const files: Files = new Map();
  for (const [path, bytes] of Object.entries(raw)) {
    files.set(normalize(path), bytes);
  }
  if (files.has("meta-inf/encryption.xml")) {
    throw new EpubError("This EPUB is locked and can’t be opened.");
  }
  let book: ParsedBook;
  try {
    book = parseFiles(files);
  } catch (error) {
    if (error instanceof EpubError) throw error;
    throw new EpubError("This EPUB couldn't be read: its contents are damaged.");
  }
  if (options.strict) assertReadable(book);
  return { book, files };
}

/**
 * Upload check: a book that cannot be read is turned away with a clear reason. Ugly books (no
 * table of contents, odd markup, dead links, huge images) are fine and are left to the reader.
 */
export function assertReadable(book: ParsedBook): void {
  const missing = book.missing || [];
  if (missing.length) {
    const names = missing.slice(0, 2).map((name) => name.split("/").pop()).join(", ");
    const more = missing.length > 2 ? ` and ${missing.length - 2} more` : "";
    throw new EpubError(`This book can't be added: ${missing.length === 1 ? "1 of its" : `${missing.length} of its`} ${book.spine.length} chapters ${missing.length === 1 ? "is" : "are"} missing from the file (${names}${more}). The EPUB looks damaged; try downloading it again or exporting it again.`);
  }
  if (book.wordCount === 0 && !book.pictures) {
    throw new EpubError("This book can't be added: its chapters are empty, so there is nothing to read.");
  }
}

export function parseFiles(files: Files): ParsedBook {
  const container = text(files, "meta-inf/container.xml");
  if (!container) throw new EpubError("This EPUB has no container.");
  const opfPath = container.match(/full-path\s*=\s*["']([^"']+)["']/i)?.[1];
  if (!opfPath) throw new EpubError("This EPUB has no package document.");
  const opfKey = normalize(opfPath);
  const opf = text(files, opfKey);
  if (!opf) throw new EpubError("The package document is missing.");
  const opfDir = opfKey.split("/").slice(0, -1).join("/");

  const meta = parseOpf(opf, opfDir, files);
  return meta;
}

function parseOpf(opf: string, opfDir: string, files: Files): ParsedBook {
  const title = pickText(opf, "title") || "Untitled";
  const creator = displayAuthor(pickText(opf, "creator") || "Unknown");
  const language = pickText(opf, "language") || "en";

  const manifest = new Map<string, { href: string; mime: string; props: string }>();
  const itemRe = /<item\b([^>]*?)\/?>/gi;
  let m: RegExpExecArray | null;
  while ((m = itemRe.exec(opf))) {
    const attrs = m[1];
    const id = attr(attrs, "id");
    const href = attr(attrs, "href");
    if (!id || !href) continue;
    manifest.set(id, {
      href: resolvePath(opfDir, decode(href.split("#")[0])),
      mime: attr(attrs, "media-type") || "",
      props: attr(attrs, "properties") || "",
    });
  }

  const spineIds: string[] = [];
  const refRe = /<itemref\b([^>]*?)\/?>/gi;
  while ((m = refRe.exec(opf))) {
    const id = attr(m[1], "idref");
    if (id) spineIds.push(id);
  }
  if (!spineIds.length) throw new EpubError("This EPUB has no reading order.");

  const spine: SpineItem[] = [];
  const missing: string[] = [];
  let pictures = false;
  for (const id of spineIds) {
    const item = manifest.get(id);
    if (!item) continue;
    if (item.mime && !/html|xml/i.test(item.mime)) continue;
    const html = text(files, item.href);
    // A chapter the package lists but the file does not hold (or holds as nothing at all) cannot be read.
    if (html === null || html.trim() === "") missing.push(item.href);
    const plain = toPlain(html || "");
    if (/<(img|image|svg)\b/i.test(html || "")) pictures = true;
    spine.push({ href: item.href, title: "", chars: plain.length });
  }
  if (!spine.length) throw new EpubError("This EPUB has no chapters.");

  const mapped = (raw: { title: string; href: string; anchor?: string }[]): TocItem[] =>
    // An entry that points at nothing in the reading order would only open the first chapter; it is left out.
    raw.map((item) => ({ ...item, spineIndex: matchSpine(spine, item.href) })).filter((item) => item.spineIndex >= 0);
  let toc = pickToc(opf, manifest, files, opfDir, mapped);
  if (isTrivial(toc, spine)) {
    // A one-line contents (or none) in a book of many chapters: use the contents page printed in the book, or its headings.
    const better = deriveToc(spine, (index) => text(files, spine[index].href) || "", toc);
    if (better) toc = better;
  }
  spine.forEach((item, index) => {
    item.title = toc.find((entry) => entry.spineIndex === index)?.title || `Chapter ${index + 1}`;
  });

  const cover = findCover(opf, manifest, files);
  const wordCount = spine.reduce((sum, item) => sum + Math.round(item.chars / 5), 0);

  return { title: clean(title), author: clean(creator), language, wordCount, spine, toc, cover, encrypted: false, missing, pictures };
}

type Raw = { title: string; href: string; anchor?: string };
type Manifest = Map<string, { href: string; mime: string; props: string }>;

/** The publisher's own contents: the EPUB 3 nav, else the NCX; when the nav is trivial and the NCX is fuller, the NCX. */
function pickToc(opf: string, manifest: Manifest, files: Files, opfDir: string, mapped: (raw: Raw[]) => TocItem[]): TocItem[] {
  const fromNav = mapped(readNav(manifest, files));
  if (fromNav.length > 2) return fromNav;
  const fromNcx = mapped(readNcx(opf, manifest, files, opfDir));
  return fromNcx.length > fromNav.length ? fromNcx : fromNav;
}

function readNav(manifest: Manifest, files: Files): Raw[] {
  const nav = [...manifest.values()].find((item) => /\bnav\b/.test(item.props));
  if (!nav) return [];
  const html = text(files, nav.href) || "";
  // Only the contents list: a nav also carries landmarks ("Cover", "Start of book") and page lists that are not chapters.
  const navs = [...html.matchAll(/<nav\b([^>]*)>([\s\S]*?)<\/nav>/gi)];
  const toc = navs.find((m) => /(?:epub:)?type\s*=\s*["'][^"']*\btoc\b/i.test(m[1]) || /doc-toc/i.test(m[1]));
  const other = navs.find((m) => !/landmarks|page-list|doc-pagelist/i.test(m[1]));
  const block = toc?.[2] ?? other?.[2] ?? (navs.length ? "" : html);
  return anchors(block, nav.href.split("/").slice(0, -1).join("/"));
}

function readNcx(opf: string, manifest: Manifest, files: Files, opfDir: string): Raw[] {
  const ncxId = opf.match(/<spine\b[^>]*\btoc\s*=\s*["']([^"']+)["']/i)?.[1];
  const ncx = (ncxId && manifest.get(ncxId)) || [...manifest.values()].find((item) => /ncx/i.test(item.mime) || item.href.endsWith(".ncx"));
  if (!ncx) return [];
  const xml = text(files, ncx.href) || "";
  const dir = ncx.href.split("/").slice(0, -1).join("/");
  const points: Raw[] = [];
  // Every navPoint, nested ones too: a point's label and target are the first ones after its opening tag, before any child opens.
  const map = xml.match(/<navMap\b[\s\S]*?<\/navMap>/i)?.[0] ?? xml;
  for (const piece of map.split(/<navPoint\b/i).slice(1)) {
    const label = piece.match(/<text[^>]*>([\s\S]*?)<\/text>/i)?.[1];
    const src = piece.match(/<content\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/i)?.[1];
    const title = label ? clean(tidy(label)) : "";
    if (title && src) points.push({ title, href: resolvePath(dir, src.split("#")[0]), anchor: fragmentOf(src) });
  }
  if (!points.length) return anchors(xml, opfDir);
  return points;
}

function fragmentOf(href: string): string | undefined {
  const at = href.indexOf("#");
  return at >= 0 && href.length > at + 1 ? decode(href.slice(at + 1)) : undefined;
}

function anchors(html: string, dir: string): { title: string; href: string; anchor?: string }[] {
  const out: { title: string; href: string; anchor?: string }[] = [];
  const re = /<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const title = clean(tidy(m[2]));
    const href = m[1].split("#")[0];
    if (title && href) out.push({ title, href: resolvePath(dir, href), anchor: fragmentOf(m[1]) });
  }
  return out;
}

function findCover(
  opf: string,
  manifest: Map<string, { href: string; mime: string; props: string }>,
  files: Files,
): ParsedBook["cover"] {
  const metaId = opf.match(/<meta\b[^>]*\bname\s*=\s*["']cover["'][^>]*\bcontent\s*=\s*["']([^"']+)["']/i)?.[1]
    || opf.match(/<meta\b[^>]*\bcontent\s*=\s*["']([^"']+)["'][^>]*\bname\s*=\s*["']cover["']/i)?.[1];
  const fromMeta = metaId ? manifest.get(metaId) : undefined;
  const fromProps = [...manifest.values()].find((item) => /\bcover-image\b/.test(item.props));
  const fromId = manifest.get("cover") || manifest.get("cover-image");
  const item = fromMeta || fromProps || fromId;
  if (!item || !/^image\//i.test(item.mime)) return undefined;
  const bytes = files.get(item.href) || lookup(files, item.href);
  if (!bytes) return undefined;
  return { path: item.href, mime: item.mime, bytes };
}

function matchSpine(spine: SpineItem[], href: string): number {
  const target = normalize(href);
  const base = target.split("/").pop() || target;
  const exact = spine.findIndex((item) => item.href === target);
  if (exact >= 0) return exact;
  const loose = spine.findIndex((item) => item.href.endsWith("/" + base) || item.href === base);
  return loose;
}

export function resolvePath(dir: string, href: string): string {
  const clean = decode(href).replace(/\\/g, "/");
  if (!clean) return dir;
  const parts = [];
  const base = clean.startsWith("/") ? [] : dir ? dir.split("/") : [];
  for (const part of [...base, ...clean.split("/")]) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/");
}

export function toPlain(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/\s+/g, " ")
    .trim();
}

export function displayAuthor(raw: string): string {
  const first = raw.split(/\s*(?:;| and )\s*/i)[0]?.trim() || raw.trim();
  const comma = first.match(/^([^,]+),\s*(.+)$/);
  if (comma && !comma[2].includes(",")) return `${comma[2]} ${comma[1]}`.trim();
  return first;
}

function pickText(xml: string, tag: string): string {
  const re = new RegExp(`<(?:[\\w-]+:)?${tag}\\b[^>]*>([\\s\\S]*?)</(?:[\\w-]+:)?${tag}>`, "i");
  const found = xml.match(re)?.[1] || "";
  return clean(found.replace(/<[^>]+>/g, " "));
}

function attr(source: string, name: string): string {
  const re = new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, "i");
  return source.match(re)?.[1] || "";
}

function text(files: Files, path: string): string | null {
  const bytes = files.get(normalize(path)) || lookup(files, path);
  if (!bytes) return null;
  return strFromU8(bytes);
}

function lookup(files: Files, path: string): Uint8Array | undefined {
  const want = normalize(path);
  for (const [key, value] of files) if (key === want) return value;
  const base = want.split("/").pop();
  for (const [key, value] of files) if (key.split("/").pop() === base) return value;
  return undefined;
}

function normalize(path: string): string {
  return decode(path).replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function clean(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function readFile(files: Files, path: string): Uint8Array | undefined {
  return files.get(normalize(path)) || lookup(files, path);
}
