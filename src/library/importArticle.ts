import { hashColor } from "../spine/color";
import { getBook, putBook, sha256, type BookRecord } from "../storage/db";
import { saveBytes } from "../storage/files";

type ArticlePayload = { url: string; title: string; byline: string; siteName: string; excerpt: string; html: string; chars: number; message?: string };

export const ARTICLE_FILE = "article.html";

/** Fetch a web article through the server and keep it on the device, ready for the reader. */
export async function importArticle(rawUrl: string): Promise<BookRecord> {
  const url = normalizeUrl(rawUrl);
  const id = `a-${await sha256(new TextEncoder().encode(url).buffer as ArrayBuffer)}`;
  const existing = await getBook(id);
  if (existing) return existing;
  let response: Response;
  try {
    response = await fetch("/api/article", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url }) });
  } catch {
    throw new Error("You seem to be offline. The article could not be fetched.");
  }
  const body = await response.json().catch(() => ({})) as Partial<ArticlePayload>;
  if (!response.ok || !body.html) throw new Error(body.message || "That page could not be turned into an article.");
  const title = body.title || new URL(url).hostname;
  // Readability often leaves the byline in the body; only add our own when it did not.
  const inBody = body.byline ? body.html.replace(/<[^>]+>/g, " ").includes(body.byline) : false;
  const byline = [inBody ? "" : body.byline, body.siteName].filter(Boolean).join(" · ");
  const html = `<h1>${escapeHtml(title)}</h1>${byline ? `<p class="byline">${escapeHtml(byline)}</p>` : ""}${body.html}`;
  await saveBytes(id, ARTICLE_FILE, new TextEncoder().encode(html).buffer as ArrayBuffer);
  const colors = hashColor(title);
  const record: BookRecord = {
    id,
    title,
    author: body.byline || body.siteName || new URL(url).hostname.replace(/^www\./, ""),
    addedAt: Date.now(),
    wordCount: Math.round((body.chars || 0) / 5.5),
    color: colors.color,
    ink: colors.ink,
    progress: 0,
    spine: [{ href: ARTICLE_FILE, title, chars: body.chars || html.length }],
    toc: [{ title, href: ARTICLE_FILE, spineIndex: 0 }],
    kind: "article",
    url: body.url || url,
    siteName: body.siteName,
  };
  await putBook(record);
  return record;
}

export function normalizeUrl(raw: string): string {
  const value = raw.trim();
  if (!value) throw new Error("Paste a link to an article.");
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new Error("That does not look like a link.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Only web links can be added.");
  url.hash = "";
  return url.toString();
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]!);
}
