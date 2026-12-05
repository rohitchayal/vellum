/** What a saved web article is: its address, its id and its HTML. Pure, so the app and the server make the same thing. */

export const ARTICLE_FILE = "article.html";

export type ArticleParts = { url: string; title: string; byline: string; siteName: string; html: string };

function escapeHtml(value: string) {
  return value.replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]!);
}

export function buildArticleHtml(body: ArticleParts): string {
  const title = body.title || new URL(body.url).hostname;
  // Readability often leaves the byline in the body; only add our own when it did not.
  const inBody = body.byline ? body.html.replace(/<[^>]+>/g, " ").includes(body.byline) : false;
  const byline = [inBody ? "" : body.byline, body.siteName].filter(Boolean).join(" · ");
  return `<h1>${escapeHtml(title)}</h1>${byline ? `<p class="byline">${escapeHtml(byline)}</p>` : ""}${body.html}`;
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

/** The id of an article saved from this address: "a-" and the first 20 hex digits of SHA-256 of the normalised URL. */
export const articleIdFromDigest = (hex: string) => `a-${hex.slice(0, 20)}`;
