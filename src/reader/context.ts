import { getSummary, putSummary, type BookRecord } from "../storage/db";

/**
 * Cheap, rooted context for each chip tap:
 *  - a window of ~1.5k words around the selection (built by the reader), and
 *  - a short "story so far" made of one cached summary per earlier chapter.
 * Summaries are generated on demand, once per chapter, after a tap, so the tap
 * itself never waits on them. They live in IndexedDB on the device.
 */

const STORY_CHAPTERS = 8;
const BACKFILL = 2;
const pending = new Set<string>();

export async function storySoFar(book: BookRecord, spineIndex: number): Promise<string> {
  const from = Math.max(0, spineIndex - STORY_CHAPTERS);
  const rows = await Promise.all(Array.from({ length: spineIndex - from }, (_, i) => getSummary(book.id, from + i).catch(() => undefined)));
  return rows
    .map((row, i) => (row?.summary ? `${book.spine[from + i]?.title || `Chapter ${from + i + 1}`}: ${row.summary}` : ""))
    .filter(Boolean)
    .join(" ");
}

/** Fill in summaries for the chapters just before this one, one request each, in the background. */
export async function backfillSummaries(book: BookRecord, spineIndex: number, chapterText: (index: number) => Promise<string>): Promise<void> {
  for (let index = Math.max(0, spineIndex - BACKFILL); index < spineIndex; index++) {
    const key = `${book.id}:${index}`;
    if (pending.has(key)) continue;
    if (await getSummary(book.id, index).catch(() => undefined)) continue;
    pending.add(key);
    try {
      const text = (await chapterText(index)).replace(/\s+/g, " ").trim();
      if (text.length < 400) continue; // title pages, contents, colophons
      const previous = index > 0 ? (await getSummary(book.id, index - 1).catch(() => undefined))?.summary : undefined;
      const response = await fetch("/api/summary", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ bookTitle: book.title, bookAuthor: book.author, chapterTitle: book.spine[index]?.title || "", chapterText: text, previous }),
      });
      if (!response.ok) break;
      const body = await response.json() as { summary?: string; inputTokens?: number; outputTokens?: number; thoughtTokens?: number; totalMs?: number };
      if (!body.summary) break;
      await putSummary({ key, bookId: book.id, spineIndex: index, summary: body.summary, createdAt: Date.now() });
      window.__vellumTokens = [...(window.__vellumTokens || []), { kind: `summary:${index}`, tokens: body.inputTokens || 0, outputTokens: body.outputTokens, thoughtTokens: body.thoughtTokens, totalMs: body.totalMs }];
    } catch {
      break;
    } finally {
      pending.delete(key);
    }
  }
}

declare global {
  interface Window {
    __vellumTokens?: { kind: string; tokens: number; outputTokens?: number; thoughtTokens?: number; firstTokenMs?: number; totalMs?: number; cached?: boolean; model?: string; uiVisibleMs?: number; uiFirstAiMs?: number; uiTotalMs?: number }[];
    __vellumFlash?: { id: string; text: string; page: number; inView: boolean; at: number };
  }
}
