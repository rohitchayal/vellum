import { resolvePath, toPlain } from "./parse";

export function extractBody(html: string): string {
  const match = html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  return match ? match[1] : html;
}

/** Anything that could navigate, download or open something from inside a book is removed. */
export function sanitize(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<link\b[^>]*>/gi, "")
    .replace(/<(meta|base)\b[^>]*>/gi, "")
    .replace(/<(iframe|frameset|frame|applet)\b[\s\S]*?(?:<\/\1>|$)/gi, "")
    .replace(/<embed\b[^>]*>/gi, "")
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    // A link that downloads, opens a window, pings a server or submits a form is just a link.
    .replace(/<([a-zA-Z][\w:-]*)\b([^>]*)>/g, (full, name: string, attrs: string) => {
      if (!/\s(?:download|ping|formaction|action|target)(?=[\s=>/])/i.test(attrs)) return full;
      return `<${name}${attrs.replace(/\s(?:download|ping|formaction|action|target)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?(?=[\s>/]|$)/gi, "")}>`;
    })
    .replace(/javascript:/gi, "");
}

const SCHEME = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;
/** Tags whose href is a link to follow, never an asset to load. */
const LINK_TAGS = new Set(["a", "area"]);
const TAG = /<([a-zA-Z][\w:-]*)\b([^>]*)>/g;
const ASSET_ATTR = /\b(src|href)\s*=\s*(["'])([^"']*)\2/gi;

/** Files a chapter draws (images, fonts, SVG parts). Links to other chapters are not assets. */
export function assetHrefs(html: string): string[] {
  const found = new Set<string>();
  let tag: RegExpExecArray | null;
  TAG.lastIndex = 0;
  while ((tag = TAG.exec(html))) {
    if (LINK_TAGS.has(tag[1].toLowerCase())) continue;
    ASSET_ATTR.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = ASSET_ATTR.exec(tag[2]))) {
      const href = match[3].trim();
      if (!href || href.startsWith("#") || SCHEME.test(href)) continue;
      found.add(href.split("#")[0]);
    }
  }
  return [...found];
}

export function rewriteHrefs(html: string, map: Map<string, string>): string {
  return html.replace(TAG, (full, name: string) => {
    if (LINK_TAGS.has(name.toLowerCase())) return full;
    return full.replace(ASSET_ATTR, (whole, attr: string, quote: string, href: string) => {
      const key = href.trim().split("#")[0];
      const next = map.get(key);
      if (!next) return whole;
      const hash = href.includes("#") ? href.slice(href.indexOf("#")) : "";
      return `${attr}=${quote}${next}${hash}${quote}`;
    });
  });
}

/** Inline style properties a book may keep: emphasis and alignment. Everything else is the reader's to decide. */
const KEEP_STYLE = new Set(["font-style", "font-weight", "font-variant", "text-align", "text-decoration", "text-transform", "vertical-align", "letter-spacing", "page-break-before", "page-break-after", "break-before", "break-after", "display"]);

function keptStyle(style: string): string {
  return style.split(";").map((d) => d.trim()).filter((d) => {
    const prop = d.split(":")[0]?.trim().toLowerCase();
    if (!prop || !KEEP_STYLE.has(prop)) return false;
    return !(prop === "display" && !/^\s*display\s*:\s*none\b/i.test(d));
  }).join(";");
}

/**
 * Publisher styling that fights the reader: fixed widths, margins, indents, fonts, colours, floats.
 * Italics, bold, centred headings and explicit page breaks stay.
 */
export function normalizeMarkup(html: string): string {
  return html
    .replace(/<font\b[^>]*>/gi, "<span>")
    .replace(/<\/font>/gi, "</span>")
    .replace(/<([a-zA-Z][\w:-]*)\b([^>]*)>/g, (full, name: string, attrs: string) => {
      const tag = name.toLowerCase();
      if (!/\s(?:style|bgcolor|color|face|size|background|width|height|hspace|vspace|valign|nowrap)\s*=/i.test(attrs) && !/\snowrap\b/i.test(attrs)) return full;
      const media = tag === "img" || tag === "svg" || tag === "image" || tag === "video" || tag === "source" || tag === "canvas";
      let next = attrs
        .replace(/\s(?:bgcolor|color|face|size|background|hspace|vspace|valign)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
        .replace(/\snowrap\b(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>]+))?/gi, "");
      if (!media) next = next.replace(/\s(?:width|height)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");
      next = next.replace(/\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i, (_all, a: string | undefined, b: string | undefined) => {
        const kept = keptStyle(a ?? b ?? "");
        return kept ? ` style="${kept}"` : "";
      });
      return `<${name}${next}>`;
    });
}

const BLANK = "(?:\\s|&nbsp;|&#160;|&#xa0;|\\u00a0|<br\\s*/?>|<span[^>]*>\\s*</span>)*";
const BLANK_BLOCK = new RegExp(`<(p|div)\\b[^>]*>${BLANK}</\\1>`, "gi");
const VISIBLE = (html: string) => html.replace(/<[^>]*>/g, "").replace(/&nbsp;|&#160;|&#xa0;|\u00a0/gi, " ").replace(/\s+/g, " ").trim();

const CHAPTER_TITLE = /^\s*(?:(?:chapter|part|book|section|canto|act|scene|volume|letter|stave|day|night)\b|prologue|epilogue|preface|introduction|foreword|appendix|conclusion|afterword|\d+[.)]?\s|[ivxlcdm]+[.)]?\s*$|one\b|two\b|three\b|four\b|five\b|six\b|seven\b|eight\b|nine\b|ten\b)/i;

/** Where a file holds the start of a new section: a main heading, an explicit page break, or a run of blank blocks before a short title. */
export function sectionBreaks(html: string): number[] {
  return sectionBreakInfo(html).map((entry) => entry.at);
}

/** `title` marks a break found by blank-block spacing: the lines after it are a title, not text. */
export function sectionBreakInfo(html: string): { at: number; title: boolean }[] {
  const breaks = new Map<number, boolean>();
  // Position of the first visible character: a break before it would only leave an empty page.
  let firstText = html.length;
  for (const text of html.matchAll(/(?:^|>)([^<]+)/g)) {
    if (text[1].replace(/&nbsp;|&#160;|&#xa0;|\u00a0|\s/gi, "")) { firstText = text.index! + text[0].length - text[1].length; break; }
  }
  const textBefore = (at: number) => (at > firstText ? 1 : 0);
  const headings = [...html.matchAll(/<h([12])\b[^>]*>([\s\S]*?)<\/h\1>/gi)];
  const hasH1 = headings.some((m) => m[1] === "1");
  for (const m of headings) {
    // A first-level heading always opens a section; a second-level one only when it reads like a chapter (not a figure caption or a subsection).
    const opens = m[1] === "1" || (!hasH1 && CHAPTER_TITLE.test(VISIBLE(m[2])));
    if (opens && m.index! > 0 && textBefore(m.index!) > 0) breaks.set(m.index!, breaks.get(m.index!) ?? false);
  }
  for (const m of html.matchAll(/<[a-zA-Z][^>]*\sstyle\s*=\s*["'][^"']*(?:page-break-before|break-before)\s*:\s*(?:always|page|left|right)[^"']*["'][^>]*>/gi)) {
    if (textBefore(m.index!) > 0) breaks.set(m.index!, breaks.get(m.index!) ?? false);
  }
  // Blank blocks used as spacing: three or more in a row, then a short line, is a title page, a contents page, a chapter heading.
  const blanks = [...html.matchAll(BLANK_BLOCK)];
  let run: RegExpMatchArray[] = [];
  const flush = () => {
    if (run.length >= 3) {
      const last = run[run.length - 1];
      let at = last.index! + last[0].length;
      const rest = html.slice(at);
      const gap = rest.match(/^(?:\s|<\/?div\b[^>]*>)*/);
      at += gap ? gap[0].length : 0;
      const next = html.slice(at).match(/^<(p|div|h[1-6]|blockquote)\b[^>]*>[\s\S]*?<\/\1>/i);
      const line = next ? VISIBLE(next[0]) : "";
      if (line && line.length <= 80 && textBefore(run[0].index!) > 0) breaks.set(at, true);
    }
    run = [];
  };
  for (const m of blanks) {
    const prev = run[run.length - 1];
    if (prev) {
      const between = html.slice(prev.index! + prev[0].length, m.index!);
      if (!/^(?:\s|<\/?div\b[^>]*>)*$/i.test(between)) flush();
    }
    run.push(m);
  }
  flush();
  return [...breaks].sort((a, b) => a[0] - b[0]).map(([at, title]) => ({ at, title }));
}

export function chapterPlain(html: string): string {
  return toPlain(extractBody(html));
}

export function splitHtml(html: string, size = 18_000): { html: string; start: number }[] {
  // Every section (chapter heading, title page, contents page) opens a window of its own, so it starts on a fresh page.
  const info = sectionBreakInfo(html).filter((entry) => entry.at > 0);
  const cuts = [0, ...info.map((entry) => entry.at), html.length];
  const titled = new Set(info.filter((entry) => entry.title).map((entry) => entry.at));
  const out: { html: string; start: number }[] = [];
  for (let i = 0; i < cuts.length - 1; i++) {
    const segment = (titled.has(cuts[i]) ? "<span data-vsec></span>" : "") + html.slice(cuts[i], cuts[i + 1]);
    if (!segment.trim() || !VISIBLE(segment) && !/<(img|svg|image|video|hr)\b/i.test(segment) && out.length) continue;
    for (const piece of splitBySize(segment, size)) out.push({ html: dropStrayClosers(piece.html), start: cuts[i] + piece.start });
  }
  return out.length ? out : [{ html, start: 0 }];
}

const VOID = new Set(["br", "hr", "img", "input", "meta", "link", "col", "area", "base", "source", "wbr", "image", "path", "rect", "circle", "line", "use"]);

/** A window cut out of the middle of a chapter starts inside wrappers it never opened; a stray </div> would close the reader's own page. */
export function dropStrayClosers(html: string): string {
  const open: Record<string, number> = {};
  return html.replace(/<(\/?)([a-zA-Z][\w:-]*)\b[^>]*?(\/?)>/g, (full, close: string, name: string, self: string) => {
    const tag = name.toLowerCase();
    if (self || VOID.has(tag)) return full;
    if (!close) { open[tag] = (open[tag] || 0) + 1; return full; }
    if (!open[tag]) return "";
    open[tag]--;
    return full;
  });
}

function splitBySize(html: string, size: number): { html: string; start: number }[] {
  if (html.length <= size) return [{ html, start: 0 }];
  const parts = html.split(/(<\/p>|<\/div>|<\/h[1-6]>|<\/blockquote>)/i);
  const chunks: { html: string; start: number }[] = [];
  let current = "";
  let start = 0;
  let cursor = 0;
  const push = () => {
    if (!current.trim()) return;
    chunks.push({ html: current, start });
    start = cursor;
    current = "";
  };
  for (let i = 0; i < parts.length; i++) {
    current += parts[i];
    cursor += parts[i].length;
    if (current.length >= size && /<\/(p|div|h[1-6]|blockquote)>/i.test(parts[i] || "")) push();
  }
  push();
  return chunks.length ? chunks : [{ html, start: 0 }];
}

export function resolveAsset(chapterHref: string, src: string): string {
  const dir = chapterHref.split("/").slice(0, -1).join("/");
  return resolvePath(dir, src.split("#")[0]);
}

const MIME: Record<string, string> = { svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", css: "text/css", mp3: "audio/mpeg", mp4: "video/mp4" };

/** A Blob needs its type: WebKit will not draw an <img> from an untyped blob when the file is an SVG. */
export function mimeOf(path: string): string {
  return MIME[(path.split(".").pop() || "").toLowerCase()] || "";
}
