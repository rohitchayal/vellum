import MiniSearch, { type SearchResult } from "minisearch";
import { tagsOf, writing, type VaultItem } from "../../shared/vault";

/**
 * Vault search on MiniSearch (MIT): full text with prefix and fuzzy matching
 * across the passage, the reader's comment, saved answers and follow-ups,
 * handwriting (OCR) text, tags, source title, author and chapter.
 */
export type VaultDoc = { id: string; text: string; note: string; answer: string; thread: string; ink: string; tags: string; title: string; author: string; chapter: string };

export const FIELDS: (keyof VaultDoc)[] = ["text", "note", "answer", "thread", "ink", "tags", "title", "author", "chapter"];

export function docOf(item: VaultItem, title = "", author = ""): VaultDoc {
  return {
    id: item.id,
    text: item.text,
    note: [item.note, ...(item.aiClips || []).map((c) => c.note), item.excerpt, item.url, item.voice?.transcript].filter(Boolean).join(" "),
    answer: [item.answer?.text, ...(item.aiClips || []).map((c) => c.text)].filter(Boolean).join(" "),
    thread: (item.thread || []).map((turn) => `${turn.q} ${turn.a}`).join(" "),
    ink: item.ink?.text || "",
    tags: tagsOf(...writing(item)).join(" "),
    title: title || item.sourceTitle || item.work || "",
    author: author || item.sourceAuthor || item.attribution || "",
    chapter: item.chapterTitle || "",
  };
}

export function createIndex(): MiniSearch<VaultDoc> {
  return new MiniSearch<VaultDoc>({
    fields: FIELDS as string[],
    storeFields: [],
    searchOptions: {
      prefix: true,
      // One typo in words of 5+ letters, two in long words.
      fuzzy: (term) => (term.length >= 9 ? 2 : term.length >= 5 ? 1 : 0),
      combineWith: "AND",
      boost: { text: 3, note: 2.5, ink: 2.5, tags: 3, answer: 1.2, thread: 1, title: 1.5, author: 1.2, chapter: 1 },
    },
  });
}

/** Split a query into free text and #tag filters. */
export function parseQuery(query: string): { text: string; tags: string[] } {
  const tags: string[] = [];
  const text = query.replace(/(^|\s)#([\p{L}\p{N}_-]+)/gu, (_match, lead: string, tag: string) => {
    tags.push(tag.toLowerCase());
    return lead;
  }).replace(/(^|\s)#(?=\s|$)/g, "$1").trim();
  return { text, tags };
}

/** `meaning` is set on a match that came from the meaning search alone (no keyword hit); it is the cosine similarity. */
export type Hit = { id: string; score: number; terms: string[]; meaning?: number };

export function search(index: MiniSearch<VaultDoc>, text: string): Hit[] {
  if (!text.trim()) return [];
  return index.search(text).map((result: SearchResult) => ({ id: String(result.id), score: result.score, terms: result.terms }));
}

/** Split text into plain and matched parts for <mark>, matching whole words that start with a matched term. */
export function markParts(text: string, terms: string[]): { text: string; hit: boolean }[] {
  if (!terms.length || !text) return [{ text, hit: false }];
  const escaped = [...new Set(terms)].filter(Boolean).sort((a, b) => b.length - a.length).map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(${escaped.join("|")})[\\p{L}\\p{N}'’-]*`, "giu");
  const parts: { text: string; hit: boolean }[] = [];
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const at = match.index ?? 0;
    if (at > last) parts.push({ text: text.slice(last, at), hit: false });
    parts.push({ text: match[0], hit: true });
    last = at + match[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last), hit: false });
  return parts.length ? parts : [{ text, hit: false }];
}

/** A window of `size` characters around the first match, for long answers. */
export function snippet(text: string, terms: string[], size = 180): string {
  if (text.length <= size) return text;
  const lower = text.toLowerCase();
  const at = terms.map((term) => lower.indexOf(term.toLowerCase())).filter((index) => index >= 0).sort((a, b) => a - b)[0];
  if (at === undefined) return `${text.slice(0, size).trim()}…`;
  const from = Math.max(0, at - Math.floor(size / 3));
  return `${from > 0 ? "…" : ""}${text.slice(from, from + size).trim()}${from + size < text.length ? "…" : ""}`;
}
