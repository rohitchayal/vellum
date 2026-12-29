/**
 * Automatic hashtag suggestions. Confirmed tags stay in the person's own writing; suggestions and
 * decisions live in separate synced fields until the person confirms a suggestion.
 */
import { normalize, fromBase64, quantize, toBase64 } from "./meaning";
import { pageKey, pageId, newPage, type PageRecord } from "./tagPages";
import { isOneField, tagsOf, writing } from "./vault";
import { linksOf } from "./links";

export type SuggestedTag = { tag: string; score: number };
export type TagCluster = { id: string; centroid: string; members: string[] };

export type SuggestionItem = {
  id: string;
  bookId?: string;
  kind?: string;
  image?: unknown;
  text?: string;
  note?: string;
  excerpt?: string;
  ink?: { text?: string };
  voice?: { transcript?: string };
  aiClips?: { note?: string }[];
  tags?: string[];
  deleted?: boolean;
  purged?: boolean;
  createdAt?: number;
  updatedAt?: number;
  suggestedTags?: SuggestedTag[];
  /** User-owned: suggestions already confirmed or removed, and tags explicitly unlinked. Never written by the worker. */
  handledTagSuggestions?: string[];
};

/** Status and working tags do not describe a topic, so a highlight carrying only these still counts as untagged. */
export const STATUS_TAGS: ReadonlySet<string> = new Set(["todo", "to-do", "done", "question"]);

/** Whether a highlight has no topic tag yet and can therefore receive suggestions. */
export function isUntagged(item: SuggestionItem): boolean {
  return ![...confirmedTags(item)].some((tag) => !STATUS_TAGS.has(tag));
}

/** Decisions about topic suggestions; manually linking or unlinking a status tag does not count. */
export function hasTopicDecisions(item: SuggestionItem): boolean {
  return Boolean(item.handledTagSuggestions?.some((tag) => !STATUS_TAGS.has(pageKey(tag))));
}

export const MAX_SUGGESTIONS = 2;
export const EXISTING_TAG_MIN = 0.71;
export const SECOND_TAG_MIN = 0.75;
export const CLUSTER_MIN = 0.78;
export const CLUSTER_SIZE = 3;

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
export const liveItem = (item: { deleted?: boolean; purged?: boolean }) => !item.deleted && !item.purged;

export function confirmedTags(item: SuggestionItem): Set<string> {
  const texts = writing(item as Parameters<typeof writing>[0]);
  const out = new Set<string>();
  for (const name of [...tagsOf(...texts), ...linksOf(...texts), ...(Array.isArray(item.tags) ? item.tags : [])]) {
    if (typeof name === "string" && pageKey(name)) out.add(pageKey(name));
  }
  return out;
}

/** Pending suggestions still worth showing. A confirmed or rejected tag never shows as a suggestion. */
export function pendingTags(item: SuggestionItem): SuggestedTag[] {
  if (!liveItem(item) || !Array.isArray(item.suggestedTags)) return [];
  const confirmed = confirmedTags(item);
  const handled = new Set((item.handledTagSuggestions || []).map(pageKey));
  const seen = new Set<string>();
  const out: SuggestedTag[] = [];
  for (const row of item.suggestedTags) {
    if (!row || typeof row.tag !== "string") continue;
    const key = pageKey(row.tag);
    if (!key || confirmed.has(key) || handled.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push({ ...row, tag: key });
  }
  return out.slice(0, MAX_SUGGESTIONS);
}

/** A new tag as the comment parser reads it. */
export function cleanTag(value: string): string {
  const key = pageKey(value);
  return /^[\p{L}\p{N}_-]{1,40}$/u.test(key) ? key : "";
}

export function confirmSuggestion<T extends SuggestionItem>(item: T, original: string): Partial<T> | null {
  const to = pageKey(original);
  if (!to || !liveItem(item) || !pendingTags(item).some((row) => row.tag === to)) return null;
  const patch: Record<string, unknown> = {
    suggestedTags: pendingTags(item).filter((row) => row.tag !== to),
    handledTagSuggestions: [...new Set([...(item.handledTagSuggestions || []), to])],
  };
  if (!confirmedTags(item).has(to)) {
    const field = isOneField(item) ? "text" : "note";
    const before = item[field] || "";
    // Append only: preserve every character of the person's comment, including its trailing whitespace.
    patch[field] = before ? before + (before.endsWith("\n") ? "" : "\n") + "#" + to : "#" + to;
  }
  if (!(patch.suggestedTags as SuggestedTag[]).length) patch.suggestedTags = undefined;
  return patch as Partial<T>;
}

export function removeSuggestion<T extends SuggestionItem>(item: T, original: string): Partial<T> {
  const key = pageKey(original);
  const rest = pendingTags(item).filter((row) => row.tag !== key);
  return {
    suggestedTags: rest.length ? rest : undefined,
    handledTagSuggestions: [...new Set([...(item.handledTagSuggestions || []), key])],
  } as Partial<T>;
}

/** Confirmed pages: any live note carrying the tag, page writing, or a page the person created. */
export function establishedTags(items: SuggestionItem[], pages: PageRecord[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const item of items) {
    if (!liveItem(item)) continue;
    for (const key of confirmedTags(item)) if (!out.has(key)) out.set(key, key);
  }
  for (const page of pages) {
    if (page.deleted || !page.key) continue;
    if (page.suggestedTag) continue;
    const name = page.name || page.key;
    // A suggested page becomes established when a note is confirmed; page writing also establishes it.
    if (!out.has(page.key) || !page.suggestedTag) out.set(page.key, name);
  }
  return out;
}

export function isSuggestedPage(key: string, items: SuggestionItem[], pages: PageRecord[]): boolean {
  const page = pages.find((row) => !row.deleted && row.key === key);
  if (!page?.suggestedTag) return false;
  return !establishedTags(items, pages).has(key);
}

export function dot(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length) return 0;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

export function centroid(vectors: ArrayLike<number>[]): Float32Array {
  if (!vectors.length) return new Float32Array();
  const out = new Float32Array(vectors[0].length);
  for (const v of vectors) for (let i = 0; i < out.length; i++) out[i] += v[i] || 0;
  return normalize(out);
}

export function decodeVector(blob: Uint8Array): Float32Array {
  if (blob.byteLength < 5) return new Float32Array();
  const scale = new DataView(blob.buffer, blob.byteOffset, blob.byteLength).getFloat32(0, true);
  const bytes = new Int8Array(blob.buffer, blob.byteOffset + 4, blob.byteLength - 4);
  return normalize(Array.from(bytes, (value) => value * scale));
}

const rounded = (n: number) => Math.round(n * 10000) / 10000;

type Prototype = { key: string; members: Float32Array[]; memberIds: string[]; center: Float32Array; existing: boolean };

function similarity(v: Float32Array, p: Prototype): number {
  const center = dot(v, p.center);
  if (!p.members.length) return center;
  let first = -1, second = -1;
  for (const m of p.members) {
    const s = dot(v, m);
    if (s > first) { second = first; first = s; }
    else if (s > second) second = s;
  }
  const top = p.members.length > 1 ? (first + second) / 2 : first;
  return 0.6 * center + 0.4 * top;
}

export type SuggestionPlan = {
  assignments: Map<string, SuggestedTag[]>;
  clusters: string[][];
};

/** Pure and deterministic: same notes, pages and vectors give the same suggestions. */
export function planSuggestions(input: {
  items: SuggestionItem[];
  pages: PageRecord[];
  vectors: Map<string, Float32Array>;
  hidden?: Map<string, Set<string>>;
}): SuggestionPlan {
  const items = input.items.filter(liveItem).sort((a, b) => cmp(a.id, b.id));
  const pages = input.pages.filter((p) => !p.deleted).sort((a, b) => cmp(a.key, b.key));
  const pageByKey = new Map(pages.map((p) => [p.key, p]));
  const vectors = new Map<string, Float32Array>();
  for (const item of items) {
    const v = input.vectors.get(item.id);
    if (v?.length) vectors.set(item.id, v);
  }

  const established = establishedTags(items, pages);
  const members = new Map<string, Float32Array[]>();
  const memberIds = new Map<string, string[]>();
  for (const item of items) {
    const v = vectors.get(item.id);
    if (!v) continue;
    for (const key of confirmedTags(item)) {
      if (STATUS_TAGS.has(key)) continue;
      if (input.hidden?.get(key)?.has(item.id)) continue;
      const list = members.get(key) || [];
      list.push(v);
      members.set(key, list);
      memberIds.set(key, [...(memberIds.get(key) || []), item.id]);
    }
  }

  const prototypes: Prototype[] = [];
  for (const key of [...members.keys()].sort(cmp)) {
    const list = members.get(key)!;
    prototypes.push({ key, members: list, memberIds: memberIds.get(key) || [], center: centroid(list), existing: true });
  }
  // Stored clusters keep their original name and can collect later highlights without another AI call.
  for (const page of pages) {
    if (STATUS_TAGS.has(page.key)) continue;
    for (const cluster of page.tagClusters || []) {
      const center = decodeVector(fromBase64(cluster.centroid));
      if (center.length) prototypes.push({ key: page.key, members: [], memberIds: cluster.members, center, existing: established.has(page.key) });
    }
  }

  const assignments = new Map<string, SuggestedTag[]>();
  const unmatched: SuggestionItem[] = [];
  for (const item of items) {
    const v = vectors.get(item.id);
    if (!v || !isUntagged(item)) continue;
    // Once attached, suggestions stay put. Confirming or removing them never causes a stream of replacements.
    if (pendingTags(item).length || hasTopicDecisions(item) || item.suggestedTags?.length) continue;

    const best = new Map<string, { score: number; existing: boolean }>();
    for (const p of prototypes) {
      const score = similarity(v, p);
      const was = best.get(p.key);
      if (!was || score > was.score) best.set(p.key, { score, existing: p.existing || Boolean(was?.existing) });
    }
    let rejectedClose = false;
    const ranked = [...best.entries()].filter(([key, row]) => {
      const page = pageByKey.get(key);
      const blocked = Boolean(page?.dismissed?.includes(item.id) || item.handledTagSuggestions?.includes(key));
      if (blocked && row.score >= EXISTING_TAG_MIN) rejectedClose = true;
      return !blocked && row.score >= EXISTING_TAG_MIN;
    }).sort((a, b) => rounded(b[1].score) - rounded(a[1].score) || Number(b[1].existing) - Number(a[1].existing) || cmp(a[0], b[0]));

    // Reuse established tags before unconfirmed clusters when both fit almost equally well.
    const existing = ranked.filter(([, row]) => row.existing);
    if (existing.length && ranked.length && existing[0][1].score >= ranked[0][1].score - 0.03 && existing[0][0] !== ranked[0][0]) {
      const preferred = existing[0];
      ranked.splice(ranked.indexOf(preferred), 1);
      ranked.unshift(preferred);
    }
    if (ranked.length) {
      const chosen = [ranked[0]];
      const evidence = (key: string) => prototypes.filter((p) => p.key === key && p.existing).flatMap((p) => p.memberIds).sort(cmp).join("|");
      const firstEvidence = evidence(ranked[0][0]);
      // A second tag needs its own evidence, not exactly the same highlights carrying two tags.
      const second = ranked.slice(1).find(([key]) => !firstEvidence || evidence(key) !== firstEvidence);
      if (second && second[1].score >= SECOND_TAG_MIN && second[1].score >= ranked[0][1].score - 0.03) chosen.push(second);
      assignments.set(item.id, chosen.slice(0, MAX_SUGGESTIONS).map(([tag, row]) => ({ tag, score: rounded(row.score) })));
    } else if (!rejectedClose) {
      unmatched.push(item);
    }
  }

  // Leader clustering in a fixed order. Every member must also fit the cluster's seed to avoid drifting chains.
  const groups: { ids: string[]; sum: Float32Array; seed: Float32Array; center: Float32Array }[] = [];
  for (const item of unmatched) {
    const v = vectors.get(item.id)!;
    let index = -1, best = -1;
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      const s = Math.min(dot(v, g.center), dot(v, g.seed));
      if (s >= CLUSTER_MIN && s > best) { index = i; best = s; }
    }
    if (index < 0) {
      groups.push({ ids: [item.id], sum: Float32Array.from(v), seed: v, center: Float32Array.from(v) });
    } else {
      const g = groups[index];
      g.ids.push(item.id);
      for (let j = 0; j < v.length; j++) g.sum[j] += v[j];
      g.center = normalize(g.sum);
    }
  }
  const clusters = groups.filter((g) => g.ids.length >= CLUSTER_SIZE).map((g) => g.ids)
    .sort((a, b) => b.length - a.length || cmp(a[0], b[0]));
  return { assignments, clusters };
}

/** Cheap equivalence check beside the AI's semantic synonym check: case, separators, plurals and "&" variants. */
function equivalence(name: string): string {
  return pageKey(name).split("-").filter(Boolean).map((word) => {
    if (word.length > 4 && word.endsWith("ies")) return word.slice(0, -3) + "y";
    if (word.length > 4 && /(ches|shes|sses|xes)$/.test(word)) return word.slice(0, -2);
    if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
    return word;
  }).sort(cmp).join("-");
}

export function sameTag(a: string, b: string): boolean {
  const x = pageKey(a), y = pageKey(b);
  return Boolean(x && y && (x === y || x.replace(/[-_]/g, "") === y.replace(/[-_]/g, "") || equivalence(a) === equivalence(b)));
}

export function makeCluster(id: string, members: string[], vectors: Map<string, Float32Array>): TagCluster {
  return { id, members: [...members].sort(cmp), centroid: toBase64(quantize(centroid(members.map((m) => vectors.get(m)!)))) };
}

export function clusterPage(pages: PageRecord[], key: string, cluster: TagCluster, now: number): PageRecord {
  const current = pages.find((p) => p.key === key && !p.deleted);
  const old = pages.find((p) => p.id === pageId(key));
  const base = current || { ...newPage(key, now), ...(old ? { deleted: undefined } : {}) };
  return { ...base, tagClusters: [...(base.tagClusters || []).filter((c) => c.id !== cluster.id), cluster], updatedAt: now };
}
