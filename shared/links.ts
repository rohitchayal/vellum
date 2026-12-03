/**
 * #tags and [[links]] in comments: what is being typed, what to suggest, and which Vault cards connect.
 * Pure, for tests. A [[link]] names a Vault card (by its short title) or a concept (any other name).
 */
import { tagsOf } from "./vault";

export type LinkCard = { id: string; text: string; note?: string; ink?: { text?: string }; voice?: { transcript?: string }; sourceTitle?: string; createdAt: number; updatedAt?: number; deleted?: boolean };
export type Trigger = { kind: "tag" | "link"; start: number; end: number; query: string };
export type Suggestion = { kind: "tag" | "card" | "concept"; value: string; label: string; detail?: string; id?: string };

/** The short title a card is linked by: the first words of its passage, about 48 characters. */
export function cardTitle(text: string, max = 48): string {
  const clean = text.replace(/\s+/g, " ").replace(/[[\]|#]/g, "").trim();
  if (clean.length <= max) return clean.replace(/[\s,.;:!?—-]+$/u, "");
  const cut = clean.slice(0, max + 1);
  const space = cut.lastIndexOf(" ");
  return (space > max * 0.5 ? cut.slice(0, space) : cut.slice(0, max)).replace(/[\s,.;:!?—-]+$/u, "");
}

/** [[link]] names in a text, in order, unique (case kept from the first use). */
export function linksOf(...texts: (string | undefined)[]): string[] {
  const seen = new Map<string, string>();
  for (const text of texts) {
    for (const match of (text || "").matchAll(/\[\[([^[\]\n]{1,120})\]\]/g)) {
      const name = match[1].trim();
      if (name && !seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), name);
    }
  }
  return [...seen.values()];
}

/** The token being typed at the caret: "#att" or "[[the qu", else null. */
export function triggerAt(text: string, caret: number): Trigger | null {
  const before = text.slice(0, caret);
  const link = before.lastIndexOf("[[");
  if (link >= 0) {
    const inside = before.slice(link + 2);
    if (!/[\]\n]/.test(inside) && inside.length <= 80) {
      const after = text.slice(caret);
      const close = after.startsWith("]]") ? 2 : 0;
      return { kind: "link", start: link, end: caret + close, query: inside };
    }
  }
  const tag = before.match(/(^|\s)#([\p{L}\p{N}_-]{0,40})$/u);
  if (tag) {
    const start = caret - tag[2].length - 1;
    const rest = text.slice(caret).match(/^[\p{L}\p{N}_-]*/u)?.[0] || "";
    return { kind: "tag", start, end: caret + rest.length, query: tag[2] };
  }
  return null;
}

/** Put the chosen suggestion in place of the token; returns the new text and caret. */
export function applySuggestion(text: string, trigger: Trigger, choice: Suggestion): { text: string; caret: number } {
  const insert = choice.kind === "tag" ? `#${choice.value}` : `[[${choice.value}]]`;
  const tail = text.slice(trigger.end);
  const space = tail.startsWith(" ") || tail.startsWith("\n") ? "" : " ";
  const next = text.slice(0, trigger.start) + insert + space + tail;
  return { text: next, caret: trigger.start + insert.length + space.length };
}

export type LinkWorld = { tags: { tag: string; count: number }[]; cards: { id: string; title: string; source?: string; at: number }[]; concepts: string[] };

/** Everything a comment can point at, built once from the Vault. */
export function linkWorld(items: LinkCard[]): LinkWorld {
  const live = items.filter((item) => !item.deleted);
  const counts = new Map<string, number>();
  for (const item of live) for (const tag of tagsOf(item.note, item.ink?.text, item.voice?.transcript)) counts.set(tag, (counts.get(tag) || 0) + 1);
  const cards = live.map((item) => ({ id: item.id, title: cardTitle(item.text), source: item.sourceTitle, at: item.updatedAt || item.createdAt })).filter((card) => card.title);
  const titles = new Set(cards.map((card) => card.title.toLowerCase()));
  const concepts = new Map<string, string>();
  for (const item of live) for (const name of linksOf(item.note, item.ink?.text, item.voice?.transcript)) if (!titles.has(name.toLowerCase()) && !resolvesByPrefix(name, cards) && !concepts.has(name.toLowerCase())) concepts.set(name.toLowerCase(), name);
  return {
    tags: [...counts.entries()].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag)),
    cards: cards.sort((a, b) => b.at - a.at),
    concepts: [...concepts.values()].sort((a, b) => a.localeCompare(b)),
  };
}

function resolvesByPrefix(name: string, cards: { title: string }[]): boolean {
  const lower = name.toLowerCase();
  return lower.length >= 8 && cards.some((card) => card.title.toLowerCase().startsWith(lower));
}

function score(label: string, query: string): number {
  if (!query) return 1;
  const lower = label.toLowerCase();
  const q = query.toLowerCase().trim();
  if (!q) return 1;
  if (lower.startsWith(q)) return 3;
  if (lower.split(/[\s-_]+/).some((word) => word.startsWith(q))) return 2;
  if (lower.includes(q)) return 1;
  return 0;
}

/** Up to `limit` suggestions for a trigger. Links offer cards and concepts, plus "new concept" for fresh words. */
export function suggest(world: LinkWorld, trigger: Trigger, excludeId?: string, limit = 6): Suggestion[] {
  if (trigger.kind === "tag") {
    const q = trigger.query.toLowerCase();
    return world.tags
      .map((entry) => ({ entry, s: score(entry.tag, q) }))
      .filter(({ entry, s }) => (q.length > 2 ? s > 0 : s >= 2) && entry.tag !== q)
      .sort((a, b) => b.s - a.s || b.entry.count - a.entry.count)
      .slice(0, limit)
      .map(({ entry }) => ({ kind: "tag" as const, value: entry.tag, label: `#${entry.tag}`, detail: entry.count === 1 ? "1 card" : `${entry.count} cards` }));
  }
  const q = trigger.query.trim();
  const concepts = world.concepts
    .map((name) => ({ s: score(name, q), out: { kind: "concept" as const, value: name, label: name, detail: "Concept" } }))
    .filter((row) => row.s > 0);
  const cards = world.cards
    .filter((card) => card.id !== excludeId)
    .map((card) => ({ s: score(card.title, q), out: { kind: "card" as const, value: card.title, label: card.title, detail: card.source, id: card.id } }))
    .filter((row) => row.s > 0);
  const ranked = [...concepts, ...cards].sort((a, b) => b.s - a.s).slice(0, limit).map((row) => row.out as Suggestion);
  // A fresh name is offered last, unless something already known starts with what was typed.
  if (q && !ranked.some((row) => row.value.toLowerCase().startsWith(q.toLowerCase()))) {
    ranked.splice(Math.min(ranked.length, limit - 1), 0, { kind: "concept", value: q, label: q, detail: "New concept" });
  }
  return ranked.slice(0, limit);
}

export type Connection = { id: string; via: string[]; strength: number };

/**
 * Cards connected to each card: a [[link]] either way (to its title), the same [[concept]], or a shared #tag.
 * Strongest first: links, then concepts, then the number of shared tags.
 */
export function connections(items: LinkCard[]): Map<string, Connection[]> {
  const live = items.filter((item) => !item.deleted);
  const byTitle = new Map<string, string>();
  const titled = live.map((item) => ({ id: item.id, title: cardTitle(item.text).toLowerCase() }));
  for (const card of titled) if (card.title && !byTitle.has(card.title)) byTitle.set(card.title, card.id);
  const resolve = (name: string): string | null => {
    const lower = name.toLowerCase();
    const exact = byTitle.get(lower);
    if (exact) return exact;
    if (lower.length < 8) return null;
    return titled.find((card) => card.title.startsWith(lower))?.id || null;
  };
  const out = new Map<string, Map<string, Connection>>();
  const add = (a: string, b: string, via: string, strength: number) => {
    if (a === b) return;
    for (const [from, to] of [[a, b], [b, a]]) {
      const row = out.get(from) || new Map<string, Connection>();
      out.set(from, row);
      const known = row.get(to) || { id: to, via: [], strength: 0 };
      if (!known.via.includes(via)) known.via.push(via);
      known.strength += strength;
      row.set(to, known);
    }
  };
  const tagIndex = new Map<string, string[]>();
  const conceptIndex = new Map<string, { name: string; ids: string[] }>();
  for (const item of live) {
    for (const tag of tagsOf(item.note, item.ink?.text, item.voice?.transcript)) tagIndex.set(tag, [...(tagIndex.get(tag) || []), item.id]);
    for (const name of linksOf(item.note, item.ink?.text, item.voice?.transcript)) {
      const target = resolve(name);
      if (target) add(item.id, target, "link", 100);
      else {
        const key = name.toLowerCase();
        const entry = conceptIndex.get(key) || { name, ids: [] };
        entry.ids.push(item.id);
        conceptIndex.set(key, entry);
      }
    }
  }
  for (const { name, ids } of conceptIndex.values()) for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) add(ids[i], ids[j], `[[${name}]]`, 10);
  // A tag on hundreds of cards says little; cap the pairs it makes.
  for (const [tag, ids] of tagIndex) {
    if (ids.length > 60) continue;
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) add(ids[i], ids[j], `#${tag}`, 1);
  }
  const result = new Map<string, Connection[]>();
  for (const [id, row] of out) result.set(id, [...row.values()].sort((a, b) => b.strength - a.strength));
  return result;
}

/** Split a comment into text, #tag and [[link]] parts for display. */
export function commentParts(text: string): { kind: "text" | "tag" | "link"; text: string; value: string }[] {
  const parts: { kind: "text" | "tag" | "link"; text: string; value: string }[] = [];
  const re = /\[\[([^[\]\n]{1,120})\]\]|(^|\s)#([\p{L}\p{N}_-]{1,40})/gu;
  let last = 0;
  for (const match of text.matchAll(re)) {
    const at = match.index ?? 0;
    if (match[1] !== undefined) {
      if (at > last) parts.push({ kind: "text", text: text.slice(last, at), value: "" });
      parts.push({ kind: "link", text: match[0], value: match[1].trim() });
      last = at + match[0].length;
    } else {
      const lead = match[2] || "";
      const start = at + lead.length;
      if (start > last) parts.push({ kind: "text", text: text.slice(last, start), value: "" });
      parts.push({ kind: "tag", text: `#${match[3]}`, value: match[3].toLowerCase() });
      last = start + 1 + match[3].length;
    }
  }
  if (last < text.length) parts.push({ kind: "text", text: text.slice(last), value: "" });
  return parts;
}
