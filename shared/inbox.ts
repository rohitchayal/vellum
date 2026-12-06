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

/**
 * The one capture field, Logseq style: a link on the first line (what follows is the reader's note on it), or a
 * note. A pasted quote, with "— who said it", is read from the first paragraph; whatever is written after it stays
 * in the body. #tags and [[links]] can be anywhere.
 */
export type Capture = { kind: "link"; url: string; note?: string } | { kind: "quote" | "idea"; text: string; attribution?: string };
export function readCapture(raw: string, pasted = false): Capture | null {
  const text = raw.replace(/\r/g, "").trim();
  if (!text) return null;
  const lines = text.split("\n");
  const first = classify(lines[0], false);
  if (first?.kind === "link") return { kind: "link", url: first.url, note: lines.slice(1).join("\n").trim() || undefined };
  const blocks = text.split(/\n[ \t]*\n/);
  const head = classify(blocks[0], pasted);
  if (head?.kind === "quote") return { kind: "quote", text: [head.text, blocks.slice(1).join("\n\n").trim()].filter(Boolean).join("\n\n"), attribution: head.attribution };
  return { kind: "idea", text };
}

export type InboxInput = { kind: "quote" | "idea" | "link" | "image" | "voice" | "file"; text: string; note?: string; attribution?: string; url?: string; siteName?: string; excerpt?: string; readable?: boolean };

/** A Vault card for the inbox (synced like any highlight; it has no book, so it never opens the reader). */
export function inboxCard(input: InboxInput, id: string, now = Date.now()): VaultItem {
  const card: VaultItem = {
    id,
    bookId: INBOX_ID,
    spineIndex: 0,
    start: 0,
    end: 0,
    text: input.text.trim(),
    chapterTitle: input.kind === "link" ? input.siteName || "Link" : input.kind === "quote" ? "Quote" : input.kind === "image" ? "Image" : input.kind === "file" ? "File" : input.kind === "voice" ? "Voice note" : "Idea",
    createdAt: now,
    updatedAt: now,
    sourceTitle: "Inbox",
    sourceKind: "inbox",
    kind: input.kind,
  };
  // Ideas and quotes are one field: anything written as a "comment" joins the body (iPhone Shortcut, older clients).
  if (input.note?.trim()) {
    if (input.kind === "idea" || input.kind === "quote") card.text = card.text ? `${card.text}\n\n${input.note.trim()}` : input.note.trim();
    else card.note = input.note.trim();
  }
  if (input.attribution?.trim()) card.attribution = input.attribution.trim();
  if (input.url) card.url = input.url;
  if (input.siteName) card.siteName = input.siteName;
  if (input.excerpt) card.excerpt = input.excerpt;
  if (input.kind === "link" && input.readable === false) card.readable = false;
  return card;
}

const BARE_URL = /^(?:https?:\/\/|www\.)\S+$/i;
/** "quora.com/Some-long-path" — what the server keeps as a title when a page will not say its own. */
const HOST_PATH = /^[a-z0-9.-]+\.[a-z0-9-]+(?::\d+)?\/\S*$/i;

/** How a saved link reads in a list: its page title, or — when all we have is the address — the domain and a short path. */
export function linkLabel(text: string, url?: string, max = 40): string {
  const shown = text.trim();
  if (shown && !BARE_URL.test(shown) && !HOST_PATH.test(shown)) return shown;
  const raw = shown || url || "";
  try {
    const parsed = new URL(/^https?:/i.test(raw) ? raw : `https://${raw}`);
    const host = parsed.hostname.replace(/^www\./, "");
    let path = parsed.pathname.replace(/\/+$/, "").replace(/^\/+/, "");
    try { path = decodeURIComponent(path); } catch { /* keep it encoded */ }
    if (!path) return host;
    return `${host}/${path.length > max ? `${path.slice(0, max - 1).replace(/[-_/.]+$/, "")}…` : path}`;
  } catch {
    return raw.length > max + 20 ? `${raw.slice(0, max + 19)}…` : raw;
  }
}
