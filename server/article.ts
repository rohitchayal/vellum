import { isYouTube, youtubeTitle } from "./youtube";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";

export type Article = {
  url: string;
  title: string;
  byline: string;
  siteName: string;
  excerpt: string;
  html: string;
  chars: number;
};

export class ArticleError extends Error {
  constructor(message: string, public status = 422) {
    super(message);
  }
}

const MAX_BYTES = 5 * 1024 * 1024;
const TIMEOUT_MS = 12_000;

/** Fetch a page server-side and keep only the readable article. */
export async function fetchArticle(raw: string, options: { allowPrivate?: boolean } = {}): Promise<Article> {
  const page = await fetchPage(raw, options);
  return extractArticle(page.html, page.url);
}

export type LinkPeek = { url: string; title: string; siteName: string; excerpt: string; readable: boolean };

/**
 * A pasted link: its title, site and a line about it, and whether it can be saved as an article.
 * A page that cannot be read still gets a card (the link and its host name), never an error.
 */
export async function peekLink(raw: string, options: { allowPrivate?: boolean } = {}): Promise<LinkPeek> {
  return (await readLink(raw, options)).peek;
}

/** A YouTube link: the video title from oEmbed, kept as a link card (never an article). */
async function youtubeLink(raw: string, options: { allowPrivate?: boolean }): Promise<{ peek: LinkPeek; article: Article | null } | null> {
  let url: URL;
  try { url = parseUrl(raw); } catch { return null; }
  if (!isYouTube(url.toString())) return null;
  const title = await youtubeTitle(url.toString());
  if (title) return { peek: { url: url.toString(), title, siteName: "YouTube", excerpt: "", readable: false }, article: null };
  const read = await readPage(raw, options);
  return { ...read, peek: { ...read.peek, readable: false }, article: null };
}

/** Like peekLink, but also hands back the readable article it already extracted (one fetch, not two). */
export async function readLink(raw: string, options: { allowPrivate?: boolean } = {}): Promise<{ peek: LinkPeek; article: Article | null }> {
  const yt = await youtubeLink(raw, options);
  if (yt) return yt;
  return readPage(raw, options);
}

async function readPage(raw: string, options: { allowPrivate?: boolean } = {}): Promise<{ peek: LinkPeek; article: Article | null }> {
  const url = parseUrl(raw);
  const host = url.hostname.replace(/^www\./, "");
  let page: { html: string; url: string };
  try {
    page = await fetchPage(url.toString(), options);
  } catch (error) {
    if (error instanceof ArticleError && error.status === 400) throw error;
    return { peek: { url: url.toString(), title: host + (url.pathname.length > 1 ? url.pathname.replace(/\/$/, "") : ""), siteName: host, excerpt: "", readable: false }, article: null };
  }
  const { document } = parseHTML(page.html);
  const meta = (name: string) => document.querySelector(`meta[property="${name}"], meta[name="${name}"]`)?.getAttribute("content")?.trim() || "";
  const finalHost = new URL(page.url).hostname.replace(/^www\./, "");
  let article: Article | null = null;
  try { article = extractArticle(page.html, page.url); } catch { /* still a link card */ }
  const title = (meta("og:title") || article?.title || document.querySelector("title")?.textContent?.trim() || finalHost).replace(/\s+/g, " ").slice(0, 300);
  return {
    peek: {
      url: page.url,
      title,
      siteName: (meta("og:site_name") || article?.siteName || finalHost).slice(0, 120),
      excerpt: (meta("og:description") || meta("description") || article?.excerpt || "").replace(/\s+/g, " ").slice(0, 300),
      readable: Boolean(article),
    },
    article,
  };
}

async function fetchPage(raw: string, options: { allowPrivate?: boolean }): Promise<{ html: string; url: string }> {
  let url = parseUrl(raw);
  let response: Response | null = null;
  for (let hop = 0; hop < 5; hop++) {
    await assertPublic(url, options.allowPrivate);
    try {
      response = await fetch(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          "user-agent": "Mozilla/5.0 (compatible; VellumReader/1.0; +https://vellum.local)",
          accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
        },
      });
    } catch (error) {
      const timeout = error instanceof Error && error.name === "TimeoutError";
      throw new ArticleError(timeout ? "The page took too long to answer." : "The page could not be reached.", 502);
    }
    if (response.status >= 300 && response.status < 400 && response.headers.get("location")) {
      url = new URL(response.headers.get("location")!, url);
      continue;
    }
    break;
  }
  if (!response || (response.status >= 300 && response.status < 400)) throw new ArticleError("The page redirected too many times.", 502);
  if (response.status === 403 || response.status === 429 || response.status === 503) {
    let snippet = "";
    const type = response.headers.get("content-type") || "";
    if (!type || /html|xml|text/i.test(type)) {
      try { snippet = (await readCapped(response)).slice(0, 4000); } catch { /* headers are enough */ }
    }
    if (isChallengeResponse(response.status, response.headers, snippet)) throw new ArticleError("No readable article was found on that page.");
  }
  if (!response.ok) throw new ArticleError(`The page answered with an error (${response.status}).`, 502);
  const type = response.headers.get("content-type") || "";
  if (type && !/html|xml/i.test(type)) throw new ArticleError("That link is not a web page with an article.");
  const html = await readCapped(response);
  return { html, url: url.toString() };
}

/** Phrases that mark a bot-check, challenge, or access-denied page rather than an article. */
const CHALLENGE_RE = /browser check|just a moment|checking your browser|verify you are human|are you a robot|access denied|enable javascript and cookies|attention required|captcha/i;
const CHALLENGE_MAX_CHARS = 1500;

/**
 * A short interstitial (Cloudflare, "browser check", captcha, access denied) is not a readable article.
 * Long pages that merely mention those words, such as an essay about captchas, are left alone.
 */
export function isChallengePage(title: string, text: string, maxChars = CHALLENGE_MAX_CHARS): boolean {
  const body = String(text || "").replace(/\s+/g, " ").trim();
  if (body.length >= maxChars) return false;
  return CHALLENGE_RE.test(String(title || "")) || CHALLENGE_RE.test(body);
}

/** 403, 429 or 503 together with a Cloudflare mitigation header or a challenge marker in the body. */
export function isChallengeResponse(status: number, headers: { get(name: string): string | null }, body = ""): boolean {
  if (status !== 403 && status !== 429 && status !== 503) return false;
  if (headers.get("cf-mitigated")) return true;
  const marker = `${headers.get("server") || ""} ${body}`;
  return CHALLENGE_RE.test(marker) || /cf-challenge|challenge-platform|cdn-cgi\/challenge/i.test(marker);
}

export function extractArticle(html: string, url: string): Article {
  const { document } = parseHTML(html);
  absolutize(document as unknown as Document, url);
  const titleFallback = document.querySelector("title")?.textContent?.trim() || new URL(url).hostname;
  const parsed = new Readability(document as unknown as Document, { charThreshold: 300, keepClasses: false }).parse();
  const text = parsed?.textContent?.replace(/\s+/g, " ").trim() || "";
  const bodyText = (document.body?.textContent || "").replace(/\s+/g, " ").trim() || text;
  if (isChallengePage(parsed?.title || titleFallback, text) || isChallengePage(titleFallback, bodyText)) {
    throw new ArticleError("No readable article was found on that page.");
  }
  if (!parsed?.content || text.length < 200) throw new ArticleError("No readable article was found on that page.");
  return {
    url,
    title: (parsed.title || titleFallback).trim().slice(0, 300),
    byline: (parsed.byline || "").trim().slice(0, 200),
    siteName: (parsed.siteName || new URL(url).hostname.replace(/^www\./, "")).trim().slice(0, 120),
    excerpt: (parsed.excerpt || "").trim().slice(0, 400),
    html: clean(parsed.content),
    chars: text.length,
  };
}

function parseUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(String(raw || "").trim());
  } catch {
    throw new ArticleError("That does not look like a link.", 400);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new ArticleError("Only http and https links can be added.", 400);
  return url;
}

export async function assertPublic(url: URL, allowPrivate?: boolean) {
  if (allowPrivate) return;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  let addresses: string[];
  try {
    addresses = isIP(host) ? [host] : (await lookup(host, { all: true })).map((entry) => entry.address);
  } catch {
    throw new ArticleError("That site could not be found.", 502);
  }
  if (!addresses.length || addresses.some(isPrivate)) throw new ArticleError("That address is not on the public web.", 400);
}

export function isPrivate(address: string): boolean {
  const ip = address.toLowerCase();
  if (ip === "::1" || ip === "::" || ip.startsWith("fc") || ip.startsWith("fd") || ip.startsWith("fe80")) return true;
  const v4 = ip.startsWith("::ffff:") ? ip.slice(7) : ip;
  const parts = v4.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => Number.isNaN(part))) return false;
  const [a, b] = parts;
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}

async function readCapped(response: Response): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      throw new ArticleError("That page is too large to import.", 413);
    }
    parts.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.byteLength;
  }
  const charset = /charset=([\w-]+)/i.exec(response.headers.get("content-type") || "")?.[1] || "utf-8";
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

function absolutize(document: Document, base: string) {
  for (const node of document.querySelectorAll("[src],[href]")) {
    for (const attr of ["src", "href"]) {
      const value = node.getAttribute(attr);
      if (!value || value.startsWith("#") || value.startsWith("data:")) continue;
      try {
        node.setAttribute(attr, new URL(value, base).toString());
      } catch { /* leave odd values alone */ }
    }
  }
  for (const node of document.querySelectorAll("img[srcset], source[srcset]")) node.removeAttribute("srcset");
}

/** Readability output is already tidy. Strip anything active before it reaches the reader. */
export function clean(html: string): string {
  return html
    .replace(/<(script|style|iframe|object|embed|form|noscript|svg)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<(input|button|select|textarea|link|meta)\b[^>]*>/gi, "")
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\s(?:style|class|id)\s*=\s*("[^"]*"|'[^']*')/gi, "")
    .replace(/javascript:/gi, "")
    .replace(/<a\b/gi, '<a target="_blank" rel="noopener noreferrer"')
    .trim();
}
