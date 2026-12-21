import { DEMO } from "../demo/demo";
import { hashColor } from "../spine/color";
import { getBookRaw, patchBook, putBook, sha256, type BookRecord } from "../storage/db";
import { loadBytes, saveBytes } from "../storage/files";
import { ARTICLE_FILE, buildArticleHtml, normalizeUrl } from "../../shared/articleDoc";
import { PDF_FILE } from "../../shared/pdfDoc";

type ArticlePayload = { url: string; title: string; byline: string; siteName: string; excerpt: string; html: string; chars: number; message?: string };

export { ARTICLE_FILE, buildArticleHtml, normalizeUrl };

/** The file that holds the item itself: book.epub, book.pdf or article.html. */
export function mainFile(book: Pick<BookRecord, "kind">): string {
  return book.kind === "article" ? ARTICLE_FILE : book.kind === "pdf" ? PDF_FILE : "book.epub";
}

/** Every file name a library item can have (for clean-up after a removal). */
export const ALL_BOOK_FILES = ["book.epub", PDF_FILE, "cover", ARTICLE_FILE];

/** The file(s) that must live in the cloud for this item to open on another device. */
export function contentNames(book: Pick<BookRecord, "kind" | "coverMime" | "noFile">): string[] {
  if (book.kind === "article") return [ARTICLE_FILE];
  // A book with no file yet has only its cover to keep in the cloud.
  if (book.noFile) return book.coverMime ? ["cover"] : [];
  return book.coverMime ? [mainFile(book), "cover"] : [mainFile(book)];
}

async function fetchArticlePayload(url: string): Promise<ArticlePayload> {
  let response: Response;
  try {
    response = await fetch("/api/article", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url }) });
  } catch {
    throw new Error("You seem to be offline. The article could not be fetched.");
  }
  const body = await response.json().catch(() => ({})) as Partial<ArticlePayload>;
  if (!response.ok || !body.html) throw new Error(body.message || "That page could not be turned into an article.");
  return {
    url: body.url || url,
    title: body.title || "",
    byline: body.byline || "",
    siteName: body.siteName || "",
    excerpt: body.excerpt || "",
    html: body.html,
    chars: body.chars || 0,
    message: body.message,
  };
}

/** Fetch a web article through the server and keep it on the device, ready for the reader. */
export async function importArticle(rawUrl: string): Promise<BookRecord> {
  const url = normalizeUrl(rawUrl);
  const id = `a-${await sha256(new TextEncoder().encode(url).buffer as ArrayBuffer)}`;
  const existing = await getBookRaw(id);
  if (existing && !existing.deleted) return existing;
  const body = await fetchArticlePayload(url);
  const title = body.title || new URL(url).hostname;
  const html = buildArticleHtml({ ...body, title, url: body.url || url });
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

/**
 * Re-fetch an existing article from its source URL and store the HTML under the same id
 * (highlights and reading position stay attached). Used when the file is missing locally
 * and is not in the cloud either.
 */
export async function refetchArticle(book: BookRecord): Promise<ArrayBuffer> {
  if (!book.url) throw new Error("This article has no source link to fetch.");
  const body = await fetchArticlePayload(book.url);
  const title = body.title || book.title;
  const html = buildArticleHtml({ ...body, title, url: body.url || book.url });
  const bytes = new TextEncoder().encode(html).buffer as ArrayBuffer;
  await saveBytes(book.id, ARTICLE_FILE, bytes);
  const chars = body.chars || html.length;
  const spine = book.spine?.length ? [{ ...book.spine[0], href: ARTICLE_FILE, chars }, ...book.spine.slice(1)] : [{ href: ARTICLE_FILE, title: book.title, chars }];
  await patchBook(book.id, { spine, wordCount: Math.round((body.chars || 0) / 5.5) });
  return bytes;
}

/** Local file, then the server copy, then (articles with a URL) a fresh fetch. Always keeps the same id. */
export async function ensureBookBytes(book: BookRecord): Promise<ArrayBuffer | null> {
  const name = mainFile(book);
  const existing = await loadBytes(book.id, name);
  if (existing && existing.byteLength > 0) return existing;
  if (book.kind === "article" && book.url) {
    try {
      return await refetchArticle(book);
    } catch {
      return null;
    }
  }
  if (DEMO && book.kind !== "article") {
    try {
      const { recoverDemoBookBytes } = await import("../demo/seed");
      return await recoverDemoBookBytes(book.id);
    } catch {
      return null;
    }
  }
  return null;
}
