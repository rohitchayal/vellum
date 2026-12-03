/** The Vault inbox: what a paste is, and the card it becomes. Pure, for tests. */
import { INBOX_ID, type VaultItem } from "./vault";

export type Pasted = { kind: "link"; url: string } | { kind: "quote"; text: string; attribution?: string } | { kind: "idea"; text: string };

const URL_ONLY = /^(?:https?:\/\/[^\s]+|www\.[^\s]+\.[a-z]{2,}[^\s]*)$/i;

/** A link if the whole thing is one web address; a quote if it was pasted or is in quote marks; else an idea. */
export function classify(raw: string, pasted = false): Pasted | null {
  const text = raw.replace(/\r/g, "").trim();
  if (!text) return null;
  if (URL_ONLY.test(text)) return { kind: "link", url: /^https?:/i.test(text) ? text : `https://${text}` };
  const quoted = text.match(/^["“«„'‘]([\s\S]+?)["”»“'’]\s*(?:\n|\s)?(?:[—–-]{1,2}\s*([^\n]{1,120}))?$/u);
  if (quoted) return { kind: "quote", text: quoted[1].trim(), attribution: quoted[2]?.trim() || undefined };
  const signed = text.match(/^([\s\S]+?)\n\s*[—–-]{1,2}\s*([^\n]{1,120})$/u);
  if (signed && pasted) return { kind: "quote", text: signed[1].trim(), attribution: signed[2].trim() };
  if (pasted) return { kind: "quote", text };
  return { kind: "idea", text };
}

export type InboxInput = { kind: "quote" | "idea" | "link" | "image" | "voice"; text: string; note?: string; attribution?: string; url?: string; siteName?: string; excerpt?: string; readable?: boolean };

/** A Vault card for the inbox (synced like any highlight; it has no book, so it never opens the reader). */
export function inboxCard(input: InboxInput, id: string, now = Date.now()): VaultItem {
  const card: VaultItem = {
    id,
    bookId: INBOX_ID,
    spineIndex: 0,
    start: 0,
    end: 0,
    text: input.text.trim(),
    chapterTitle: input.kind === "link" ? input.siteName || "Link" : input.kind === "quote" ? "Quote" : input.kind === "image" ? "Image" : input.kind === "voice" ? "Voice note" : "Idea",
    createdAt: now,
    updatedAt: now,
    sourceTitle: "Inbox",
    sourceKind: "inbox",
    kind: input.kind,
  };
  if (input.note?.trim()) card.note = input.note.trim();
  if (input.attribution?.trim()) card.attribution = input.attribution.trim();
  if (input.url) card.url = input.url;
  if (input.siteName) card.siteName = input.siteName;
  if (input.excerpt) card.excerpt = input.excerpt;
  if (input.kind === "link" && input.readable === false) card.readable = false;
  return card;
}
