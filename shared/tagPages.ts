import type { CommentIntegration } from "./commentIntegration";
/**
 * Tag pages (Logseq style): every #tag and [[link]] name is one page. A page is a synced "page" record holding
 * its written blocks and the order of the note cards placed among them. Notes stay standalone Vault items; a card
 * on a page is only a reference to one. Pure helpers, for tests.
 */
import { linksOf } from "./links";
import type { SuggestedTag, TagCluster } from "./tagSuggestions";
import { isForbiddenSuggestion } from "./tagPolicy";
import { isOneField, tagsOf, writing } from "./vault";

/** One paragraph of writing, or a reference to a Vault note. */
export type PageEntry = { t: "b"; id: string; text: string } | { t: "n"; id: string };

export type PageRecord = {
  id: string;
  /** The name as first typed (shown as the title). */
  name: string;
  /** pageKey(name): what #tags and [[links]] are matched on. */
  key: string;
  /** Writing blocks and placed note cards, in page order. */
  body: PageEntry[];
  /** Notes unlinked by hand whose own text still carries the tag (their text is never edited for them). */
  hidden?: string[];
  /** The page was proposed as a new hashtag; its title stays italic until the first confirmation. */
  suggestedTag?: boolean;
  /** Named groups of highlights pointing at this page. Stored once so a cluster keeps its name. */
  tagClusters?: TagCluster[];
  /** Notes marked "Not for this page" from its Unlinked section: never shown there again on this page (per page only). */
  dismissed?: string[];
  createdAt: number;
  updatedAt: number;
  deleted?: boolean;
};

type Note = { id: string; bookId?: string; kind?: string; image?: unknown; text?: string; note?: string; ink?: { text?: string }; voice?: { transcript?: string }; tags?: string[]; deleted?: boolean };

/** "#Mental-Models", "[[mental models]]" and "mental_models" are the same page: lower case, spaces/underscores/dashes as one dash. */
export function pageKey(name: string): string {
  return name.normalize("NFC").trim().replace(/^#/, "").toLowerCase().replace(/[\s_-]+/g, "-").replace(/^-+|-+$/g, "");
}

/** A record id from the key: the same on every device, so two devices that open the same page write one record. */
export function pageId(key: string): string {
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < key.length; i++) {
    const c = key.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
  }
  const slug = key.replace(/[^a-z0-9-]/g, "").slice(0, 40);
  return "page-" + slug + "-" + h1.toString(16) + h2.toString(16);
}

/** The pages a note carries in its own writing: #tags and [[links]]. */
export function textRefs(item: Note): Set<string> {
  const out = new Set<string>();
  const texts = writing({ ...item, tags: undefined } as never);
  for (const tag of tagsOf(...texts)) out.add(pageKey(tag));
  for (const name of linksOf(...texts)) out.add(pageKey(name));
  return out;
}

/** Its writing plus the tags field (set by the chain button). */
export function noteRefs(item: Note): Set<string> {
  const out = textRefs(item);
  for (const tag of item.tags || []) if (typeof tag === "string" && pageKey(tag)) out.add(pageKey(tag));
  return out;
}

export function newPage(name: string, now = Date.now()): PageRecord {
  const key = pageKey(name);
  return { id: pageId(key), name: name.trim().replace(/^#/, ""), key, body: [], createdAt: now, updatedAt: now };
}

export function blockId(): string {
  return "b" + Math.random().toString(36).slice(2, 10);
}

/** Notes linked to a page: carrying the tag (text or tags field), minus ones unlinked by hand. */
export function linkedIds(items: Note[], page: Pick<PageRecord, "key" | "hidden">): Set<string> {
  const hidden = new Set(page.hidden || []);
  const out = new Set<string>();
  for (const item of items) if (!item.deleted && !hidden.has(item.id) && noteRefs(item).has(page.key)) out.add(item.id);
  return out;
}

/** What the page shows, in order: its blocks, the placed cards still linked, then linked cards not placed yet (after the last block). */
export function layout(page: Pick<PageRecord, "body">, linked: Set<string>): PageEntry[] {
  const placed = new Set<string>();
  const out: PageEntry[] = [];
  for (const entry of page.body) {
    if (entry.t === "n") {
      if (!linked.has(entry.id) || placed.has(entry.id)) continue;
      placed.add(entry.id);
    }
    out.push(entry);
  }
  for (const id of linked) if (!placed.has(id)) out.push({ t: "n", id });
  return out;
}

/** Link a note with the chain: its card goes after the last block of the page (never the top). */
export function linkInto<P extends Pick<PageRecord, "body" | "hidden">>(page: P, noteId: string): P {
  const body = page.body.filter((entry) => !(entry.t === "n" && entry.id === noteId));
  body.push({ t: "n", id: noteId });
  const hidden = (page.hidden || []).filter((id) => id !== noteId);
  return { ...page, body, hidden: hidden.length ? hidden : undefined };
}

/** The tags field after linking: the page's key added once (the note's text is never edited). */
export function withTag(tags: string[] | undefined, key: string): string[] {
  return [...(tags || []).filter((tag) => pageKey(tag) !== key), key];
}

export function withoutTag(tags: string[] | undefined, key: string): string[] | undefined {
  const list = (tags || []).filter((tag) => pageKey(tag) !== key);
  return list.length ? list : undefined;
}

/** Unlink a card: off the page; if its own text still names the page, remember it as hidden so it stays in Unlinked. */
export function unlinkFrom<P extends Pick<PageRecord, "body" | "hidden">>(page: P, noteId: string, textCarriesTag: boolean): P {
  const body = page.body.filter((entry) => !(entry.t === "n" && entry.id === noteId));
  const hidden = (page.hidden || []).filter((id) => id !== noteId);
  if (textCarriesTag) hidden.push(noteId);
  return { ...page, body, hidden: hidden.length ? hidden : undefined };
}

const escapeRe = (value: string) => value.replace(/[.*+?^$()|{}[\]\\]/g, "\\$&");

/** Words of a page name as a whole-word pattern ("mental-models" matches "mental models" and "Mental-Models"). */
function namePattern(name: string): RegExp | null {
  const words = pageKey(name).split("-").filter(Boolean).map(escapeRe);
  if (!words.length) return null;
  return new RegExp("(^|[^\\p{L}\\p{N}_])" + words.join("[\\s_-]+") + "(?=$|[^\\p{L}\\p{N}_])", "iu");
}

/** Everything a note says (passage, comment, handwriting, transcript) with #tags and [[links]] taken out. */
function plainText(item: Note): string {
  return [item.text, item.note, item.ink?.text, item.voice?.transcript].filter(Boolean).join("\n")
    .replace(/\[\[[^[\]\n]{1,120}\]\]/g, " ").replace(/(^|\s)#[\p{L}\p{N}_-]{1,40}/gu, " ");
}

/** Notes that name the page as a plain word (not as a tag), and are not linked to it. */
export function keywordMentions(items: Note[], name: string, linked: Set<string>): string[] {
  const re = namePattern(name);
  if (!re) return [];
  return items.filter((item) => !item.deleted && !linked.has(item.id) && re.test(plainText(item))).map((item) => item.id);
}

export type PageSummary = { key: string; name: string; notes: number; written: boolean; updatedAt: number; suggested?: number };

/** Every page there is: named by a note, or written on. Most used first. */
export function allPages(items: (Note & { updatedAt?: number; createdAt?: number; purged?: boolean; suggestedTags?: SuggestedTag[]; handledTagSuggestions?: string[] })[], records: PageRecord[]): PageSummary[] {
  const map = new Map<string, PageSummary>();
  for (const item of items) {
    if (item.deleted) continue;
    const texts = writing(item as never);
    const names = new Map<string, string>();
    for (const raw of [...tagsOf(...texts), ...linksOf(...texts), ...(item.tags || [])]) {
      const key = pageKey(raw);
      if (key && !names.has(key)) names.set(key, raw);
    }
    for (const [key, raw] of names) {
      const row = map.get(key) || { key, name: raw, notes: 0, written: false, updatedAt: 0 };
      row.notes++;
      row.updatedAt = Math.max(row.updatedAt, item.updatedAt || item.createdAt || 0);
      map.set(key, row);
    }
  }
  for (const page of records) {
    if (page.deleted || !page.key) continue;
    // Tags written on a page are pages too.
    for (const entry of page.body || []) {
      if (entry.t !== "b") continue;
      for (const raw of [...tagsOf(entry.text), ...linksOf(entry.text)]) {
        const key = pageKey(raw);
        if (key && key !== page.key && !map.has(key)) map.set(key, { key, name: raw, notes: 0, written: false, updatedAt: page.updatedAt || 0 });
      }
    }
    const written = (page.body || []).some((entry) => entry.t === "b" && entry.text.trim());
    const row = map.get(page.key) || { key: page.key, name: page.name, notes: 0, written: false, updatedAt: 0 };
    row.name = page.name || row.name;
    row.written = written;
    row.updatedAt = Math.max(row.updatedAt, page.updatedAt || 0);
    if (row.written || row.notes) map.set(page.key, row);
  }
  for (const item of items) {
    if (item.deleted || item.purged || !Array.isArray(item.suggestedTags)) continue;
    const carried = noteRefs(item);
    const handled = new Set((item.handledTagSuggestions || []).map(pageKey));
    const seen = new Set<string>();
    for (const suggestion of item.suggestedTags) {
      if (!suggestion || typeof suggestion.tag !== "string") continue;
      const key = pageKey(suggestion.tag);
      if (!key || isForbiddenSuggestion(key) || carried.has(key) || handled.has(key) || seen.has(key)) continue;
      if (seen.size >= 2) break;
      seen.add(key);
      const record = records.find((page) => !page.deleted && page.key === key);
      const row = map.get(key) || { key, name: record?.name || key, notes: 0, written: false, updatedAt: 0 };
      row.suggested = (row.suggested || 0) + 1;
      map.set(key, row);
    }
  }
  return [...map.values()].sort((a, b) => b.notes - a.notes || b.updatedAt - a.updatedAt || a.name.localeCompare(b.name));
}

/** Enter: split a block at the caret into two. */
export function splitBlock(body: PageEntry[], id: string, caret: number, newId = blockId()): PageEntry[] {
  const out: PageEntry[] = [];
  for (const entry of body) {
    if (entry.t === "b" && entry.id === id) out.push({ ...entry, text: entry.text.slice(0, caret) }, { t: "b", id: newId, text: entry.text.slice(caret) });
    else out.push(entry);
  }
  return out;
}

/** Backspace at the start of a block: merge it into the previous writing block (an empty first block just goes). */
export function mergeBack(body: PageEntry[], id: string): { body: PageEntry[]; focus?: string; caret?: number } {
  const at = body.findIndex((entry) => entry.t === "b" && entry.id === id);
  if (at < 0) return { body };
  const current = body[at] as Extract<PageEntry, { t: "b" }>;
  let prev = -1;
  for (let i = at - 1; i >= 0; i--) if (body[i].t === "b") { prev = i; break; }
  if (prev < 0) {
    if (current.text) return { body };
    const next = body.filter((_, i) => i !== at);
    return next.some((entry) => entry.t === "b") ? { body: next } : { body };
  }
  const before = body[prev] as Extract<PageEntry, { t: "b" }>;
  const out = body.map((entry, i) => (i === prev ? { ...before, text: before.text + current.text } : entry)).filter((_, i) => i !== at);
  return { body: out, focus: before.id, caret: before.text.length };
}

/** "Not for this page": keep the note out of this page's Unlinked. The note itself is untouched. */
export function dismiss<P extends Pick<PageRecord, "dismissed">>(page: P, noteId: string): P {
  const list = (page.dismissed || []).filter((id) => id !== noteId);
  return { ...page, dismissed: [...list, noteId] };
}

/** "Show again": the note may appear in this page's Unlinked again. */
export function undismiss<P extends Pick<PageRecord, "dismissed">>(page: P, noteId: string): P {
  const list = (page.dismissed || []).filter((id) => id !== noteId);
  return { ...page, dismissed: list.length ? list : undefined };
}

/** The notes hidden from this page's Unlinked: dismissed, still there, and not linked now (an explicit link wins). */
export function hiddenIds(items: { id: string; deleted?: boolean }[], page: Pick<PageRecord, "dismissed">, linked: Set<string>): string[] {
  const live = new Set(items.filter((item) => !item.deleted).map((item) => item.id));
  return [...new Set(page.dismissed || [])].filter((id) => live.has(id) && !linked.has(id));
}

/** Stored dismissed list after dropping notes that became linked (undefined when empty). */
export function pruneDismissed(page: Pick<PageRecord, "dismissed">, linked: Set<string>): string[] | undefined {
  const list = (page.dismissed || []).filter((id) => !linked.has(id));
  return list.length ? list : undefined;
}

// ---- the hashtag in the text is the only tag (Rohit, 14 Dec) ----

type Written = { id?: string; deleted?: boolean; bookId?: string; kind?: string; image?: unknown; text?: string; note?: string; ink?: { text?: string }; voice?: { transcript?: string }; tags?: string[] };

/** Where a chain link writes the hashtag: the note text for Inbox notes written in one field, else the comment. */
export function tagTarget(item: Written): "text" | "note" {
  return isOneField(item) ? "text" : "note";
}

const tagRe = () => /(^|\s)#([\p{L}\p{N}_-]{1,40})/gu;
const linkRe = () => /\[\[([^[\]\n]{1,120})\]\]/g;

/** Does this text carry the page as #tag or [[link]]? */
export function carriesPage(text: string | undefined, key: string): boolean {
  if (!text) return false;
  for (const m of text.matchAll(tagRe())) if (pageKey(m[2]) === key) return true;
  for (const m of text.matchAll(linkRe())) if (pageKey(m[1]) === key) return true;
  return false;
}

/** Chain "Link to this page": the hashtag goes at the end of the comment (or the note text), once. */
export function appendPageTag<T extends Written>(item: T, key: string): T {
  if (noteRefs(item as Note).has(key)) {
    // Already linked in the text; only an old tags-field link needs writing out.
    if (!(item.tags || []).length) return item;
  }
  const field = tagTarget(item);
  const before = (item[field] || "").replace(/\s+$/, "");
  // On its own last line, so unlinking can tell it from a circled word tagged inside a sentence.
  const next = carriesPage(before, key) ? before : before ? before + "\n#" + key : "#" + key;
  return { ...item, [field]: next, tags: undefined };
}

/** Tag-page linking that appends to the original writing without trimming or changing any of it. */
export function appendPageTagPreservingText<T extends Written>(item: T, key: string): T {
  let next: T = { ...item };
  const legacy = (item.tags || []).filter((tag) => typeof tag === "string" && pageKey(tag)).map(pageKey);
  for (const tag of [...legacy, key]) {
    if (carriesPage(next[tagTarget(next)], tag)) continue;
    if (tag !== key && (carriesPage(next.ink?.text, tag) || carriesPage(next.voice?.transcript, tag))) continue;
    if (tag === key && noteRefs(next as Note).has(key) && !legacy.length) continue;
    const field = tagTarget(next);
    const before = next[field] || "";
    next = { ...next, [field]: before ? before + (before.endsWith("\n") ? "" : "\n") + "#" + tag : "#" + tag };
  }
  return { ...next, tags: undefined };
}

/**
 * Remove the page's hashtag from a text. A tag standing alone (its own line, or after other tags at the end) goes
 * whole; a tag inside a sentence ("build better #habits") loses only the #, so the word stays. [[links]] to the
 * page become the plain words.
 */
export function removePageTagFromText(text: string | undefined, key: string): string | undefined {
  if (!text) return text;
  const lines = text.split("\n").map((line) => {
    // Standalone: the line is only tags/links, or the tag sits at the very end after other tags.
    const onlyTags = line.trim() && line.trim().split(/\s+/).every((word) => /^#[\p{L}\p{N}_-]+$/u.test(word) || /^\[\[[^\]]+\]\]$/.test(word));
    let out = line.replace(tagRe(), (all, lead: string, tag: string, at: number, whole: string) => {
      if (pageKey(tag) !== key) return all;
      if (onlyTags) return "";
      return lead + tag;
    });
    out = out.replace(linkRe(), (all, name: string) => (pageKey(name) === key ? name.trim() : all));
    return out.replace(/[ \t]{2,}/g, " ").replace(/[ \t]+$/g, "");
  });
  // Drop lines left empty only if they held the removed tag.
  const joined = lines.filter((line, i) => line.trim() || !text.split("\n")[i].trim() || !carriesPage(text.split("\n")[i], key)).join("\n").replace(/\n{3,}/g, "\n\n").replace(/\s+$/, "");
  return joined.replace(/^\n+/, "") || undefined;
}

/**
 * Chain "Unlink from this page": take the hashtag out of the comment and the note text (Inbox notes), and clear an
 * old tags-field entry. Returns the changed fields and whether the page is still carried (only possible from a book
 * passage, handwriting or a transcript, which are never edited): then the old hidden behaviour applies.
 */
export function removePageTag<T extends Written>(item: T, key: string): { patch: Partial<T>; stillCarried: boolean } {
  const patch: Record<string, unknown> = {};
  // The comment always; the note text for Inbox cards (quotes from page photos carry circled tags in their text).
  if (carriesPage(item.note, key)) patch.note = removePageTagFromText(item.note, key);
  if (item.bookId === "inbox" && carriesPage(item.text, key)) patch.text = removePageTagFromText(item.text, key) ?? "";
  if ((item.tags || []).length) patch.tags = undefined;
  const after = { ...item, ...patch } as T;
  return { patch: patch as Partial<T>, stillCarried: noteRefs(after as Note).has(key) };
}

/**
 * Migration: a note whose old tags field links it gets those written as hashtags at the end of its comment (or its
 * text, for one-field Inbox notes), and the field is cleared. Null when there is nothing to do (idempotent).
 */
export function migrateTagsField<T extends Written & { deleted?: boolean }>(item: T): T | null {
  if (!Array.isArray(item.tags)) return null;
  const field = tagTarget(item);
  let text = item[field] || "";
  for (const tag of item.tags) {
    const key = typeof tag === "string" ? pageKey(tag) : "";
    if (!key || carriesPage(text, key) || carriesPage(item.ink?.text, key) || carriesPage(item.voice?.transcript, key)) continue;
    text = text.replace(/\s+$/, "");
    text = text ? text.replace(/\s+$/, "") + "\n#" + key : "#" + key;
  }
  return { ...item, [field]: text || item[field], tags: undefined };
}

/** Minimal shape of a Vault highlight/card for single-tag-page Markdown export. */
export type TagExportItem = {
  id: string;
  bookId: string;
  text: string;
  note?: string;
  chapterTitle?: string;
  sourceTitle?: string;
  sourceAuthor?: string;
  work?: string;
  attribution?: string;
  kind?: string;
  url?: string;
  ink?: { text?: string };
  voice?: { transcript?: string; audio?: string; at?: number };
  commentIntegration?: CommentIntegration;
};

export function tagPageFileName(name: string): string {
  const slug = pageKey(name).replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "page";
  return slug + ".md";
}

function formatCardMarkdown(item: TagExportItem, titles: Map<string, string>): string {
  const parts: string[] = [];
  const source = item.bookId === "inbox"
    ? [item.work || item.sourceTitle, item.attribution || item.sourceAuthor].filter(Boolean).join(" · ")
    : [titles.get(item.bookId) || item.sourceTitle, item.sourceAuthor, item.chapterTitle?.split(" stripe.press")[0]].filter(Boolean).join(" · ");
  const isOneFieldNote = item.bookId === "inbox" && (!item.kind || item.kind === "idea" || item.kind === "note") && !item.work && !item.attribution && !item.url;
  const text = (item.text || "").trim();
  const note = (item.note || "").trim();
  const voice = (item.voice?.transcript || "").trim();
  const inkText = (item.ink?.text || "").trim();

  if (isOneFieldNote) {
    if (text) parts.push(text);
    if (note && note !== text) parts.push(note);
  } else {
    if (text) {
      const quoted = text.split(/\r?\n/).map((line) => "> " + line).join("\n");
      parts.push(quoted);
    }
    if (item.url) parts.push(item.url);
    if (source) parts.push("— " + source);
    if (note) parts.push(note);
  }
  if (voice && voice !== text && voice !== note && !item.commentIntegration?.voices?.some((key) => key === (item.voice?.audio || String(item.voice?.at)))) parts.push(voice);
  if (inkText && inkText !== note) parts.push(inkText);
  return parts.join("\n\n");
}

/**
 * Clean, structured Markdown for a single #hashtag page: title, page notes, linked cards in page order,
 * and visible unlinked matches under "## Unlinked" (excluding dismissed cards and cards from other tags).
 */
export function tagPageMarkdown(input: {
  name: string;
  entries: PageEntry[];
  unlinkedIds: string[];
  byId: Map<string, TagExportItem>;
  titles: Map<string, string>;
}): string {
  const title = input.name.replace(/^#/, "").trim() || "page";
  const sections: string[] = ["# #" + title];
  const bodyParts: string[] = [];

  for (const entry of input.entries) {
    if (entry.t === "b") {
      const t = entry.text.trim();
      if (t) bodyParts.push(t);
    } else {
      const item = input.byId.get(entry.id);
      if (!item) continue;
      const md = formatCardMarkdown(item, input.titles);
      if (md) bodyParts.push(md);
    }
  }
  if (bodyParts.length) sections.push(bodyParts.join("\n\n---\n\n"));

  const unlinkedParts: string[] = [];
  for (const id of input.unlinkedIds) {
    const item = input.byId.get(id);
    if (!item) continue;
    const md = formatCardMarkdown(item, input.titles);
    if (md) unlinkedParts.push(md);
  }
  if (unlinkedParts.length) {
    sections.push("## Unlinked\n\n" + unlinkedParts.join("\n\n---\n\n"));
  }

  return sections.join("\n\n") + "\n";
}

// ---- renaming a tag page (Logseq style): #old and [[old]] become #new / [[new]] everywhere ----

/** Rewrite #old → #new and [[old]] → [[new]] in a text. Exact page match (pageKey), so renaming #idea leaves #ideas alone. */
export function renameTagInText(text: string, oldKey: string, newName: string): string {
  const hashName = pageKey(newName);
  const linkName = newName.trim().replace(/^#/, "").trim() || hashName;
  return text
    .replace(tagRe(), (all: string, lead: string, tag: string) => (pageKey(tag) === oldKey ? lead + "#" + hashName : all))
    .replace(linkRe(), (all: string, name: string) => (pageKey(name) === oldKey ? "[[" + linkName + "]]" : all));
}

type Renamable = { text?: string; note?: string; ink?: { text?: string }; voice?: { transcript?: string }; tags?: string[] };

/** The changed fields of one note after a rename, or null when it does not mention the old page. */
export function renameTagInNote<T extends Renamable>(item: T, oldKey: string, newName: string): Partial<T> | null {
  const patch: Record<string, unknown> = {};
  for (const field of ["text", "note"] as const) {
    const value = item[field];
    if (typeof value !== "string") continue;
    const next = renameTagInText(value, oldKey, newName);
    if (next !== value) patch[field] = next;
  }
  if (item.ink?.text) {
    const next = renameTagInText(item.ink.text, oldKey, newName);
    if (next !== item.ink.text) patch.ink = { ...item.ink, text: next };
  }
  if (item.voice?.transcript) {
    const next = renameTagInText(item.voice.transcript, oldKey, newName);
    if (next !== item.voice.transcript) patch.voice = { ...item.voice, transcript: next };
  }
  if (Array.isArray(item.tags) && item.tags.some((tag) => typeof tag === "string" && pageKey(tag) === oldKey)) {
    patch.tags = [...new Set(item.tags.map((tag) => (typeof tag === "string" && pageKey(tag) === oldKey ? pageKey(newName) : tag)))];
  }
  return Object.keys(patch).length ? (patch as Partial<T>) : null;
}

/** Rename a page record's writing (blocks) to the new name. */
export function renamePageBody(body: PageEntry[], oldKey: string, newName: string): PageEntry[] {
  return body.map((entry) => {
    if (entry.t !== "b") return entry;
    const text = renameTagInText(entry.text, oldKey, newName);
    return text === entry.text ? entry : { ...entry, text };
  });
}

/**
 * The page records after renaming old → new. Without a stored target, the old page moves to the new id.
 * With a stored target, the old page's writing and lists merge into it (target first, nothing dropped).
 * The old record is kept as a deleted tombstone so the removal syncs to other devices.
 */
export function renamePageRecords(old: PageRecord | undefined, target: PageRecord | undefined, oldName: string, newName: string, now = Date.now()): { next: PageRecord; tombstone: PageRecord | null; merged: boolean } {
  const oldKey = pageKey(oldName);
  const key = pageKey(newName);
  const name = newName.trim().replace(/^#/, "").trim();
  const source: PageRecord = old && !old.deleted ? old : { ...newPage(oldName, now), ...(old ? { body: [], hidden: undefined, dismissed: undefined } : {}) };
  const sourceBody = renamePageBody(source.body, oldKey, name);
  if (key === oldKey) {
    return { next: { ...source, id: pageId(key), name, key, body: sourceBody, updatedAt: now, deleted: undefined }, tombstone: null, merged: false };
  }
  const tombstone: PageRecord | null = old ? { ...old, updatedAt: now, deleted: true } : null;
  if (target && !target.deleted) {
    const seen = new Set(target.body.map((entry) => entry.t + ":" + entry.id));
    const body = [...renamePageBody(target.body, oldKey, name), ...sourceBody.filter((entry) => !seen.has(entry.t + ":" + entry.id))];
    const hidden = [...new Set([...(target.hidden || []), ...(source.hidden || [])])];
    const dismissed = [...new Set([...(target.dismissed || []), ...(source.dismissed || [])])];
    const clusters = [...(target.tagClusters || []), ...(source.tagClusters || []).filter((c) => !(target.tagClusters || []).some((t) => t.id === c.id))];
    return { next: { ...target, ...(clusters.length ? { tagClusters: clusters } : {}), body, hidden: hidden.length ? hidden : undefined, dismissed: dismissed.length ? dismissed : undefined, updatedAt: now }, tombstone, merged: true };
  }
  return { next: { ...source, id: pageId(key), name, key, body: sourceBody, createdAt: target?.createdAt ?? source.createdAt, updatedAt: now, deleted: undefined }, tombstone, merged: false };
}
