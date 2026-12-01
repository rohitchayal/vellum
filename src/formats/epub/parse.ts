import { unzipSync, strFromU8 } from "fflate";

export type SpineItem = { href: string; title: string; chars: number };
export type TocItem = { title: string; href: string; spineIndex: number };

export type ParsedBook = {
  title: string;
  author: string;
  language: string;
  wordCount: number;
  spine: SpineItem[];
  toc: TocItem[];
  cover?: { path: string; mime: string; bytes: Uint8Array };
  encrypted: boolean;
};

type Files = Map<string, Uint8Array>;

export class EpubError extends Error {}

export function parseEpubBytes(data: Uint8Array): { book: ParsedBook; files: Files } {
  let raw: Record<string, Uint8Array>;
  try {
    raw = unzipSync(data);
  } catch {
    throw new EpubError("This file is not a readable EPUB.");
  }
  const files: Files = new Map();
  for (const [path, bytes] of Object.entries(raw)) {
    files.set(normalize(path), bytes);
  }
  if (files.has("meta-inf/encryption.xml")) {
    throw new EpubError("This EPUB is locked and can’t be opened.");
  }
  const book = parseFiles(files);
  return { book, files };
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
  for (const id of spineIds) {
    const item = manifest.get(id);
    if (!item) continue;
    if (item.mime && !/html|xml/i.test(item.mime)) continue;
    const html = text(files, item.href) || "";
    const plain = toPlain(html);
    spine.push({ href: item.href, title: "", chars: plain.length });
  }
  if (!spine.length) throw new EpubError("This EPUB has no chapters.");

  const tocRaw = readToc(opf, manifest, files, opfDir);
  const toc: TocItem[] = tocRaw.map((item) => ({
    ...item,
    spineIndex: matchSpine(spine, item.href),
  }));
  spine.forEach((item, index) => {
    item.title = toc.find((entry) => entry.spineIndex === index)?.title || `Chapter ${index + 1}`;
  });

  const cover = findCover(opf, manifest, files);
  const wordCount = spine.reduce((sum, item) => sum + Math.round(item.chars / 5), 0);

  return { title: clean(title), author: clean(creator), language, wordCount, spine, toc, cover, encrypted: false };
}

function readToc(
  opf: string,
  manifest: Map<string, { href: string; mime: string; props: string }>,
  files: Files,
  opfDir: string,
): { title: string; href: string }[] {
  const nav = [...manifest.values()].find((item) => /\bnav\b/.test(item.props));
  if (nav) {
    const html = text(files, nav.href) || "";
    const found = anchors(html, nav.href.split("/").slice(0, -1).join("/"));
    if (found.length) return found;
  }
  const ncxId = opf.match(/<spine\b[^>]*\btoc\s*=\s*["']([^"']+)["']/i)?.[1];
  const ncx = (ncxId && manifest.get(ncxId)) || [...manifest.values()].find((item) => /ncx/i.test(item.mime) || item.href.endsWith(".ncx"));
  if (!ncx) return [];
  const xml = text(files, ncx.href) || "";
  const dir = ncx.href.split("/").slice(0, -1).join("/");
  const points: { title: string; href: string }[] = [];
  const re = /<navPoint\b[\s\S]*?<\/navPoint>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    const label = m[0].match(/<text[^>]*>([\s\S]*?)<\/text>/i)?.[1]?.replace(/<[^>]+>/g, "").trim();
    const src = m[0].match(/<content\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/i)?.[1];
    if (label && src) points.push({ title: clean(label), href: resolvePath(dir, src.split("#")[0]) });
  }
  if (!points.length) return anchors(xml, opfDir);
  return points;
}

function anchors(html: string, dir: string): { title: string; href: string }[] {
  const out: { title: string; href: string }[] = [];
  const re = /<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const title = clean(m[2].replace(/<[^>]+>/g, ""));
    const href = m[1].split("#")[0];
    if (title && href) out.push({ title, href: resolvePath(dir, href) });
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
  return loose >= 0 ? loose : 0;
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
