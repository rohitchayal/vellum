/**
 * Contents for books whose own table of contents is missing or useless (a publisher's one-line NCX, a nav with only
 * "Start"). The reader falls back, in order, to: the contents page printed inside the book (when it is the real
 * list), the headings of the chapters, and the reading order itself. Only runs for a trivial table of contents, so a
 * well-made book costs nothing extra.
 */

export type DerivedItem = { title: string; href: string; spineIndex: number; anchor?: string; find?: string; nth?: number };
type Doc = { href: string; chars: number };

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", copy: "©" };

export function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body[0] === "#") {
      const code = body[1].toLowerCase() === "x" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      try { return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : whole; } catch { return whole; }
    }
    return NAMED[body.toLowerCase()] ?? whole;
  });
}

export const tidy = (value: string) => decodeEntities(value.replace(/<br\b[^>]*>|<\/?(?:p|div|li|h[1-6]|tr|td|ol|ul)\b[^>]*>/gi, " ").replace(/<[^>]+>/g, "")).replace(/[\s\u00a0]+/g, " ").trim();

const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The text node a heading of these words sits in (a leading chapter number, entities, and non-breaking spaces forgiven). */
export function findPattern(words: string): RegExp {
  const body = words.trim().split(/\s+/).map((word) => [...word].map((ch) => (/[A-Za-z0-9]/.test(ch) ? ch : `(?:${escapeRe(ch)}|&#?[A-Za-z0-9]+;)`)).join("")).join("(?:\\s|&nbsp;|&#160;)+");
  return new RegExp(`>\\s*(?:\\d+[.)]?\\s*)?${body}\\s*<`, "gi");
}

/** Chapter html with the words inside links blanked, so a contents list is never mistaken for the heading it names. */
export const masked = (html: string) => html.replace(/<a\b[\s\S]*?<\/a>/gi, (m) => " ".repeat(m.length));

function starts(html: string, words: string): number[] {
  const re = findPattern(words);
  const out: number[] = [];
  let hit: RegExpExecArray | null;
  while ((hit = re.exec(html))) { out.push(hit.index); if (!hit[0]) re.lastIndex++; }
  return out;
}

export function isTrivial(toc: { spineIndex: number }[], docs: Doc[]): boolean {
  if (toc.length <= 2) return true;
  const real = docs.filter((doc) => doc.chars > 600).length;
  return toc.length <= 5 && real >= 8 && new Set(toc.map((item) => item.spineIndex)).size <= 2;
}

/** The better contents for a book whose own is trivial, or null when nothing found is any better. */
export function deriveToc(docs: Doc[], read: (index: number) => string, own: { title: string; spineIndex: number }[]): DerivedItem[] | null {
  const have = new Set(own.map((item) => item.title)).size;
  const cache = new Map<number, { html: string; hid: string }>();
  const page = (i: number) => {
    let hit = cache.get(i);
    if (!hit) { const html = read(i); hit = { html, hid: masked(html) }; cache.set(i, hit); }
    return hit;
  };
  for (const attempt of [() => printed(docs, page), () => headings(docs, page), () => spineTitles(docs, page)]) {
    let found: DerivedItem[] | null = null;
    try { found = attempt(); } catch { found = null; }
    if (found && found.length >= 3 && found.length > have) return found;
  }
  return null;
}

type Page = (i: number) => { html: string; hid: string };

const NUMBERING = /^(?:\d{1,3}|[ivxlcdm]{1,7})[.):]?\s+(?=\S)/i;
const stripNumber = (title: string) => title.replace(NUMBERING, "").replace(/\s*(?:\.{2,}|·{2,}|…+)\s*\d{1,4}$/, "").trim();

/** The contents page printed in the book: entries that are links, list items, or numbered lines right after a "Contents" heading. */
function printed(docs: Doc[], page: Page): DerivedItem[] | null {
  for (let i = 0; i < Math.min(docs.length, 6); i++) {
    const html = page(i).html;
    const marker = /(>\s*(?:table\s+of\s+)?contents\s*<)/i.exec(html);
    if (!marker) continue;
    const from = marker.index + marker[0].length;
    const entries = readList(html.slice(from));
    if (entries.entries.length < 3) continue;
    const endAt = from + entries.end;

    // Links that really go somewhere are the best list there is.
    const live: DerivedItem[] = [];
    for (const entry of entries.entries) {
      if (!entry.href) continue;
      const hash = entry.href.indexOf("#");
      const path = hash >= 0 ? entry.href.slice(0, hash) : entry.href;
      const id = hash >= 0 ? decodeEntities(entry.href.slice(hash + 1)) : "";
      const target = path ? spineFor(docs, i, path) : i;
      if (target < 0 || (!id && target === i)) continue;
      live.push({ title: entry.title, href: docs[target].href, spineIndex: target, ...(id ? { anchor: id } : {}) });
    }
    if (live.length >= 3 && live.length >= entries.entries.length * 0.6) return live;

    // Dead links or plain text: find each title where the book sets it as a heading, in reading order.
    const list = entries.entries.slice(0, 300);
    const slots: ({ d: number; at: number; find: string; nth: number } | null)[] = [];
    let doc = i;
    let after = endAt;
    let misses = 0;
    for (const entry of list) {
      let slot: (typeof slots)[number] = null;
      for (let d = doc; d < docs.length && !slot; d++) {
        const all = starts(page(d).hid, entry.title);
        const rank = all.findIndex((at) => at >= (d === doc ? after : 0));
        if (rank >= 0) slot = { d, at: all[rank], find: entry.title, nth: rank };
      }
      slots.push(slot);
      if (slot) { doc = slot.d; after = slot.at + 1; } else if (++misses > 8 && slots.filter(Boolean).length < misses) return null;
    }
    // A title the book spells differently (a typo, "0asis") still stands after its chapter number: look there, between its neighbours.
    slots.forEach((slot, k) => {
      if (slot) return;
      const before = slots.slice(0, k).reverse().find(Boolean) || null;
      const next = slots.slice(k + 1).find(Boolean) || null;
      const n = list[k].n;
      const re = new RegExp(`>\\s*${n}[.)]?\\s*(?:<[^>]*>|\\s|&nbsp;|&#160;)+([^<>\\s][^<>]{0,78}?)\\s*<`, "g");
      for (let d = before ? before.d : i; d <= (next ? next.d : docs.length - 1); d++) {
        const hid = page(d).hid;
        re.lastIndex = 0;
        let hit: RegExpExecArray | null;
        while ((hit = re.exec(hid))) {
          const at = hit.index;
          if (before && d === before.d && at <= before.at) continue;
          if (next && d === next.d && at >= next.at) continue;
          const words = tidy(hit[1]);
          if (d === i && at < endAt) continue;
          const all = starts(hid, words);
          const rank = all.findIndex((x) => x >= at);
          if (words && rank >= 0) { slots[k] = { d, at: all[rank], find: words, nth: rank }; return; }
        }
      }
    });
    const out: DerivedItem[] = [];
    slots.forEach((slot, k) => { if (slot) out.push({ title: list[k].title, href: docs[slot.d].href, spineIndex: slot.d, find: slot.find, nth: slot.nth }); });
    if (out.length >= 3 && out.length >= list.length * 0.6) return out;
  }
  return null;
}

function spineFor(docs: Doc[], from: number, path: string): number {
  const dir = docs[from].href.split("/").slice(0, -1);
  const parts: string[] = [];
  let clean = path;
  try { clean = decodeURIComponent(path); } catch { /* as written */ }
  for (const part of [...(clean.startsWith("/") ? [] : dir), ...clean.split("/")]) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop(); else parts.push(part);
  }
  const want = parts.join("/").toLowerCase();
  const exact = docs.findIndex((doc) => doc.href.toLowerCase() === want);
  if (exact >= 0) return exact;
  const base = want.split("/").pop();
  const hits = docs.map((doc, index) => (doc.href.toLowerCase().split("/").pop() === base ? index : -1)).filter((index) => index >= 0);
  return hits.length === 1 ? hits[0] : -1;
}

/** Entries of the list that follows a "Contents" heading, and where in the text it ends. */
type Entry = { title: string; href?: string; n: number };
function readList(rest: string): { entries: Entry[]; end: number } {
  const stop = rest.search(/<h[1-6]\b/i);
  const zone = stop > 0 && stop < 20_000 ? rest.slice(0, stop) : rest.slice(0, 40_000);
  const gap = (from: number, to: number) => tidy(zone.slice(from, to)).length;

  const links: Entry[] = [];
  let at = 0;
  let end = 0;
  const reLink = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = reLink.exec(zone))) {
    if (gap(at, m.index) > 40) break;
    const title = stripNumber(tidy(m[2]));
    const href = /\bhref\s*=\s*["']([^"']*)["']/i.exec(m[1])?.[1];
    if (title && title.length <= 140) links.push({ title, href: href && href !== "#" ? href : undefined, n: links.length + 1 });
    at = end = m.index + m[0].length;
  }
  if (links.length >= 3) return { entries: dedupe(links), end };

  const items: Entry[] = [];
  at = end = 0;
  const reItem = /<li\b[^>]*>([\s\S]*?)<\/li>/gi;
  while ((m = reItem.exec(zone))) {
    if (gap(at, m.index) > 12) break;
    const title = stripNumber(tidy(m[1]));
    if (title && title.length <= 140) items.push({ title, n: items.length + 1 });
    at = end = m.index + m[0].length;
  }
  if (items.length >= 3) return { entries: dedupe(items), end };

  // Numbered lines: "1. The Craft", one to a paragraph.
  const lines: Entry[] = [];
  end = 0;
  const reLine = /<(p|div)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  while ((m = reLine.exec(zone))) {
    const text = tidy(m[2]);
    if (!text) { if (lines.length) end = m.index + m[0].length; continue; }
    if (!NUMBERING.test(text) || text.length > 100) { if (lines.length) break; continue; }
    lines.push({ title: stripNumber(text), n: Number(/^\d+/.exec(text)?.[0]) || lines.length + 1 });
    end = m.index + m[0].length;
  }
  return { entries: lines.length >= 3 ? dedupe(lines) : [], end };
}

function dedupe(rows: Entry[]): Entry[] {
  type T = Entry;
  const out: T[] = [];
  for (const row of rows) if (!out.length || out[out.length - 1].title !== row.title) out.push(row);
  return out;
}

/** The chapters' own headings (h1, else h1-h2, else h1-h3). */
function headings(docs: Doc[], page: Page): DerivedItem[] | null {
  for (const depth of [1, 2, 3]) {
    const out: DerivedItem[] = [];
    docs.forEach((doc, d) => {
      if (doc.chars <= 0) return;
      const { html, hid } = page(d);
      const re = new RegExp(`<h([1-${depth}])\\b([^>]*)>([\\s\\S]*?)</h\\1>`, "gi");
      let m: RegExpExecArray | null;
      let first = true;
      while ((m = re.exec(html))) {
        const title = tidy(m[3]);
        const mine = first;
        first = false;
        if (!title || title.length > 150 || /^(?:table of )?contents$/i.test(title) || /^[\divxlc.\s]+$/i.test(title)) continue;
        const id = /\b(?:id)\s*=\s*["']([^"']+)["']/i.exec(m[2])?.[1];
        if (id) { out.push({ title, href: doc.href, spineIndex: d, anchor: decodeEntities(id) }); continue; }
        const all = starts(hid, title);
        const rank = all.findIndex((at) => at >= m!.index);
        if (rank >= 0) out.push({ title, href: doc.href, spineIndex: d, find: title, nth: rank });
        else if (mine) out.push({ title, href: doc.href, spineIndex: d });
      }
    });
    if (out.length >= 3) return out.slice(0, 600);
  }
  return null;
}

/** Last resort: one entry per real chapter file, named by its first heading, else by its place in the book. */
function spineTitles(docs: Doc[], page: Page): DerivedItem[] | null {
  const out: DerivedItem[] = [];
  docs.forEach((doc, d) => {
    if (doc.chars < 600) return;
    const head = /<h[1-4]\b[^>]*>([\s\S]*?)<\/h[1-4]>/i.exec(page(d).html);
    const title = head ? tidy(head[1]) : "";
    out.push({ title: title && title.length <= 150 ? title : `Chapter ${d + 1}`, href: doc.href, spineIndex: d });
  });
  return out.length >= 3 ? out : null;
}

/** A chapter label for display: a web address printed in the heading (stripe.press/pca-3) is not part of the title. */
export function displayTitle(title: string): string {
  const cleaned = title.replace(/(?:^|\s)(?:https?:\/\/)?(?:www\.)?[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\/\S*/gi, " ").replace(/\s+/g, " ").trim();
  return cleaned || title;
}
