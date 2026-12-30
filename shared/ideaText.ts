/**
 * Text used only for tag suggestions: the idea in the reader's own comment when there is one,
 * otherwise the passage. The source title, author and chapter are never included, so notes are
 * grouped by what they say rather than by the book they come from. Search embeddings are unchanged.
 */
import { INBOX_ID } from "./vault";

type IdeaItem = {
  bookId?: string;
  text?: string;
  note?: string;
  excerpt?: string;
  ink?: { text?: string };
  voice?: { transcript?: string };
  aiClips?: { note?: string }[];
  sourceTitle?: string;
  sourceAuthor?: string;
  chapterTitle?: string;
  deleted?: boolean;
  purged?: boolean;
};

const clean = (value: unknown) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");

function stripTags(text: string): string {
  return text.replace(/(^|\s)#[\p{L}\p{N}_-]+/gu, " ").replace(/\s+/g, " ").trim();
}

/** Words that only say a note is material for a reel, not what the note is about. */
const PLANNING = new Set([
  "for", "next", "the", "our", "in", "same", "reel", "reels", "idea", "ideas", "a", "this", "is", "one",
  "good", "to", "of", "and", "it", "its", "we", "can", "do", "something", "like", "about",
]);

function substantive(text: string): boolean {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  return words.filter((word) => !PLANNING.has(word)).length >= 3;
}

function removeNames(text: string, names: string[]): string {
  let out = text;
  for (const name of names) {
    const trimmed = name.replace(/\s+/g, " ").trim();
    if (trimmed.length < 3) continue;
    const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(escaped, "gi"), " ");
  }
  return out.replace(/\s+/g, " ").trim();
}

export function readerComment(item: IdeaItem): string {
  const parts = [item.note, item.ink?.text, item.voice?.transcript, ...(item.aiClips || []).map((clip) => clip.note)]
    .map(clean).filter(Boolean);
  return stripTags([...new Set(parts)].join(" "));
}

export function ideaText(item: IdeaItem, source: { title?: string; author?: string } = {}): string {
  if (item.deleted || item.purged) return "";
  const comment = readerComment(item);
  const quote = clean(item.text) || clean(item.excerpt);
  const chosen = substantive(comment) ? comment : quote;
  if (!chosen) return "";
  const names = item.bookId === INBOX_ID ? [] : [source.title || "", source.author || "", item.sourceTitle || "", item.sourceAuthor || "", item.chapterTitle || ""];
  const stripped = removeNames(chosen, names);
  return (stripped || chosen).slice(0, 2000);
}

import { dot } from "./tagSuggestions";

export const IDEA_CLUSTER_MIN = 0.68;
export const IDEA_EXISTING_MIN = 0.64;
export const IDEA_SINGLE_BOOK_EXTRA = 0.02;

/** How much more alike notes from the same book are than notes in general. */
export function bookExcess(vectors: Map<string, Float32Array>, books: Map<string, string>): Map<string, number> {
  const ids = [...vectors.keys()];
  let all = 0, allN = 0;
  const byBook = new Map<string, string[]>();
  for (const id of ids) {
    const book = books.get(id) || "";
    const list = byBook.get(book) || [];
    list.push(id);
    byBook.set(book, list);
  }
  for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
    all += dot(vectors.get(ids[i])!, vectors.get(ids[j])!);
    allN++;
  }
  const baseline = allN ? all / allN : 0;
  const excess = new Map<string, number>();
  for (const [book, members] of byBook) {
    if (!book || book === "inbox" || members.length < 2) continue;
    let sum = 0, n = 0;
    for (let i = 0; i < members.length; i++) for (let j = i + 1; j < members.length; j++) {
      sum += dot(vectors.get(members[i])!, vectors.get(members[j])!);
      n++;
    }
    excess.set(book, Math.max(0, sum / n - baseline));
  }
  return excess;
}

export function adjustedSimilarity(a: string, b: string, vectors: Map<string, Float32Array>, books: Map<string, string>, excess: Map<string, number>): number {
  const va = vectors.get(a), vb = vectors.get(b);
  if (!va || !vb) return 0;
  let score = dot(va, vb);
  const book = books.get(a);
  if (book && book === books.get(b) && book !== "inbox") score -= excess.get(book) || 0;
  return score;
}
