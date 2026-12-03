import { resolvePath, toPlain } from "./parse";

export function extractBody(html: string): string {
  const match = html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  return match ? match[1] : html;
}

export function sanitize(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<link\b[^>]*>/gi, "")
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/javascript:/gi, "");
}

export function assetHrefs(html: string): string[] {
  const found = new Set<string>();
  const re = /\b(?:src|href)\s*=\s*["']([^"']+)["']/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html))) {
    const href = match[1];
    if (!href || href.startsWith("#") || href.startsWith("data:") || href.startsWith("mailto:")) continue;
    found.add(href.split("#")[0]);
  }
  return [...found];
}

export function rewriteHrefs(html: string, map: Map<string, string>): string {
  return html.replace(/\b(src|href)\s*=\s*(["'])([^"']+)\2/gi, (full, attr, quote, href) => {
    const key = href.split("#")[0];
    const next = map.get(key);
    if (!next) return full;
    const hash = href.includes("#") ? href.slice(href.indexOf("#")) : "";
    return `${attr}=${quote}${next}${hash}${quote}`;
  });
}

export function chapterPlain(html: string): string {
  return toPlain(extractBody(html));
}

export function splitHtml(html: string, size = 18_000): { html: string; start: number }[] {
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
