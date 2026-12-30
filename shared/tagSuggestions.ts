/**
 * Automatic hashtag suggestions. Confirmed tags stay in the person's own writing; suggestions and
 * decisions live in separate synced fields until the person confirms a suggestion.
 */
import { normalize, fromBase64, quantize, toBase64 } from "./meaning";
import { pageKey, pageId, newPage, type PageRecord } from "./tagPages";
import { isOneField, tagsOf, writing } from "./vault";
import { linksOf } from "./links";
import { isCatchAllTag, isForbiddenSuggestion, isManualTag } from "./tagPolicy";
import { tagFeedback, type FeedbackTimes } from "./tagFeedback";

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
  sourceTitle?: string;
  sourceAuthor?: string;
  sourceKind?: string;
  work?: string;
  suggestedTags?: SuggestedTag[];
  /** User-owned: suggestions already confirmed or removed, and tags explicitly unlinked. Never written by the worker. */
  handledTagSuggestions?: string[];
};

/** Status and working tags do not describe a topic, so a highlight carrying only these still counts as untagged. */
export const STATUS_TAGS: ReadonlySet<string> = new Set(["todo", "to-do", "done", "question"]);

/** Whether a highlight has no topic tag yet and can therefore receive suggestions. */
export function isUntagged(item: SuggestionItem): boolean {
  return ![...confirmedTags(item)].some((tag) => !isManualTag(tag));
}

/** Decisions about topic suggestions; manually linking or unlinking a status tag does not count. */
export function hasTopicDecisions(item: SuggestionItem): boolean {
  return Boolean(item.handledTagSuggestions?.some((tag) => !isForbiddenSuggestion(tag)));
}

export { isCatchAllTag, isForbiddenSuggestion, isManualTag };

/** Whether a highlight can receive a suggestion, ignoring old suggestions the AI is no longer allowed to show. */
export function canReceiveSuggestions(item: SuggestionItem): boolean {
  if (!liveItem(item) || !isUntagged(item) || hasTopicDecisions(item)) return false;
  if (pendingTags(item).length) return false;
  return !(item.suggestedTags || []).some((row) => !row || typeof row.tag !== "string" || !isForbiddenSuggestion(row.tag));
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
    if (!key || isForbiddenSuggestion(key) || confirmed.has(key) || handled.has(key) || seen.has(key)) continue;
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
  if (isForbiddenSuggestion(key)) return false;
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

/** The share of the distance between the vault's average similarity and identical meaning. */
export const TAG_COHERENCE_MIN = 0.29;
/** A single note cannot show agreement, so a suggestion based on one note must be a closer match. */
export const SINGLE_NOTE_TAG_MIN = 0.75;

export type TagCoherence = {
  tag: string;
  /** Live notes carrying the tag. */
  notes: number;
  /** Those notes with a current embedding. */
  embedded: number;
  /** Average similarity between different notes carrying the tag; null with fewer than two embeddings. */
  within: number | null;
  /** Average similarity between all different embedded notes in the vault. */
  baseline: number | null;
  /** (within - baseline) / (1 - baseline). Near 0 means the tag's notes are no more alike than arbitrary notes. */
  coherence: number | null;
  state: "single" | "coherent" | "broad" | "unknown";
};

/** Mean pairwise cosine similarity in linear time. */
function meanPairs(vectors: Float32Array[]): number | null {
  if (vectors.length < 2) return null;
  const dims = vectors[0].length;
  const sum = new Float64Array(dims);
  let diagonal = 0;
  for (const v of vectors) {
    let norm = 0;
    for (let d = 0; d < dims; d++) norm += (v[d] || 0) * (v[d] || 0);
    const scale = norm > 0 ? 1 / Math.sqrt(norm) : 0;
    for (let d = 0; d < dims; d++) sum[d] += (v[d] || 0) * scale;
    if (norm > 0) diagonal += 1;
  }
  let squares = 0;
  for (let d = 0; d < dims; d++) squares += sum[d] * sum[d];
  return (squares - diagonal) / (vectors.length * (vectors.length - 1));
}

function relativeCoherence(within: number, baseline: number): number {
  return (within - baseline) / (1 - baseline);
}

export type TagAnalysisInput = {
  items: SuggestionItem[];
  pages: PageRecord[];
  vectors: Map<string, Float32Array>;
  hidden?: Map<string, Set<string>>;
  isSource?: (tag: string) => boolean;
  splitParents?: Set<string>;
  feedbackTimes?: FeedbackTimes;
  /** When set, similarities are corrected for notes that share a book. */
  ideaBooks?: Map<string, string>;
  ideaExcess?: Map<string, number>;
};

export type TagAnalysis = {
  baseline: number | null;
  tags: Map<string, TagCoherence>;
  /** Tags the AI must not suggest now: personal working tags, catch-all names, and broad or unverified tags. */
  blocked: Set<string>;
};

/** Measures every tag against the current vault. Recomputed on each run, so a tag that broadens stops being suggested. */
export function analyzeTags(input: TagAnalysisInput): TagAnalysis {
  const items = input.items.filter(liveItem);
  const liveIds = new Set(items.map((i) => i.id));
  const pages = input.pages.filter((p) => !p.deleted);
  const vectors = new Map<string, Float32Array>();
  for (const item of items) {
    const v = input.vectors.get(item.id);
    if (v?.length) vectors.set(item.id, v);
  }
  const first = vectors.values().next().value as Float32Array | undefined;
  const same = (v: Float32Array) => !first || v.length === first.length;
  const baseline = meanPairs([...vectors.values()].filter(same));

  const tagged = new Map<string, string[]>();
  for (const item of items) {
    for (const key of confirmedTags(item)) {
      if (input.hidden?.get(key)?.has(item.id)) continue;
      const list = tagged.get(key) || [];
      list.push(item.id);
      tagged.set(key, list);
    }
  }

  const measure = (tag: string, ids: string[]): TagCoherence => {
    const values = ids.flatMap((id) => {
      const v = vectors.get(id);
      return v && same(v) ? [v] : [];
    });
    const within = meanPairs(values);
    let coherence: number | null = null;
    let state: TagCoherence["state"];
    if (ids.length === 1 && values.length === 1) state = "single";
    else if (within === null) state = "unknown";
    else if (baseline === null || 1 - baseline < 1e-6) {
      // Every embedded note in the vault is the same: there is no contrast to measure against.
      state = "coherent";
    } else {
      coherence = relativeCoherence(within, baseline);
      state = coherence >= TAG_COHERENCE_MIN ? "coherent" : "broad";
    }
    // A partially embedded tag may look coherent because some notes are missing. Wait for them.
    if (state !== "broad" && values.length < ids.length) state = "unknown";
    return { tag, notes: ids.length, embedded: values.length, within, baseline, coherence, state };
  };

  const tags = new Map<string, TagCoherence>();
  for (const [key, ids] of tagged) tags.set(key, measure(key, ids));

  // AI-created tags have no confirmed notes until the reader accepts one; judge the cluster that created them.
  for (const page of pages) {
    if (tags.has(page.key) || !page.tagClusters?.length) continue;
    const ids = [...new Set(page.tagClusters.flatMap((c) => c.members))].filter((id) => liveIds.has(id));
    if (ids.length) tags.set(page.key, measure(page.key, ids));
  }

  const blocked = new Set<string>();
  for (const [key, row] of tags) {
    if (isForbiddenSuggestion(key) || input.isSource?.(key) || row.state === "broad" || row.state === "unknown") blocked.add(key);
  }
  for (const page of pages) if (isForbiddenSuggestion(page.key) || input.isSource?.(page.key)) blocked.add(page.key);
  if (input.isSource) {
    for (const item of items) for (const s of item.suggestedTags || []) {
      if (s && typeof s.tag === "string" && input.isSource(s.tag)) blocked.add(pageKey(s.tag));
    }
  }
  for (const tag of input.splitParents || []) blocked.add(tag);
  return { baseline, tags, blocked };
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
export function planSuggestions(input: TagAnalysisInput): SuggestionPlan {
  const items = input.items.filter(liveItem).sort((a, b) => cmp(a.id, b.id));
  const pages = input.pages.filter((p) => !p.deleted).sort((a, b) => cmp(a.key, b.key));
  const pageByKey = new Map(pages.map((p) => [p.key, p]));
  const vectors = new Map<string, Float32Array>();
  for (const item of items) {
    const v = input.vectors.get(item.id);
    if (v?.length) vectors.set(item.id, v);
  }
  const ideaBooks = input.ideaBooks;
  const ideaExcess = input.ideaExcess;
  const pair = (a: string, b: string) => {
    const va = vectors.get(a), vb = vectors.get(b);
    if (!va || !vb) return 0;
    let score = dot(va, vb);
    if (ideaBooks) {
      const book = ideaBooks.get(a);
      if (book && book === ideaBooks.get(b) && book !== "inbox") score -= ideaExcess?.get(book) || 0;
    }
    return score;
  };
  const clusterMin = ideaBooks ? 0.68 : CLUSTER_MIN;
  const existingMin = ideaBooks ? 0.64 : EXISTING_TAG_MIN;

  const established = establishedTags(items, pages);
  const analysis = analyzeTags({ ...input, items, pages });
  const forbidden = (key: string) => isForbiddenSuggestion(key) || analysis.blocked.has(key) || Boolean(input.isSource?.(key)) || Boolean(input.splitParents?.has(key));
  const members = new Map<string, Float32Array[]>();
  const memberIds = new Map<string, string[]>();
  for (const item of items) {
    const v = vectors.get(item.id);
    if (!v) continue;
    for (const key of confirmedTags(item)) {
      if (forbidden(key)) continue;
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
    if (forbidden(page.key)) continue;
    for (const cluster of page.tagClusters || []) {
      // A stored cluster must not bring back a broad group under a more specific tag.
      const clusterVectors = cluster.members.flatMap((id) => {
        const v = vectors.get(id);
        return v ? [v] : [];
      });
      const within = meanPairs(clusterVectors);
      const base = analysis.baseline;
      if (within !== null && base !== null && 1 - base >= 1e-6 && relativeCoherence(within, base) < TAG_COHERENCE_MIN) continue;
      const center = decodeVector(fromBase64(cluster.centroid));
      if (center.length) prototypes.push({ key: page.key, members: [], memberIds: cluster.members, center, existing: established.has(page.key) });
    }
  }

  const feedback = tagFeedback({ ...input, items, pages, vectors, baseline: analysis.baseline });
  const assignments = new Map<string, SuggestedTag[]>();
  const unmatched: SuggestionItem[] = [];
  for (const item of items) {
    const v = vectors.get(item.id);
    if (!v || !isUntagged(item)) continue;
    // Once attached, suggestions stay put. Confirming or removing them never causes a stream of replacements.
    if (!canReceiveSuggestions(item)) continue;

    const best = new Map<string, { score: number; existing: boolean }>();
    for (const p of prototypes) {
      let score = similarity(v, p);
      if (ideaBooks && p.memberIds.length) {
        const scores = p.memberIds.filter((id) => vectors.has(id)).map((id) => pair(item.id, id)).sort((a, b) => b - a);
        if (scores.length) {
          const top = scores.length > 1 ? (scores[0] + scores[1]) / 2 : scores[0];
          const center = scores.reduce((a, b) => a + b, 0) / scores.length;
          score = 0.6 * center + 0.4 * top;
        }
        const books = new Set(p.memberIds.map((id) => ideaBooks.get(id)).filter((b) => b && b !== "inbox"));
        const mine = ideaBooks.get(item.id);
        if (books.size === 1 && mine && books.has(mine)) score -= 0.02;
      }
      if (analysis.tags.get(p.key)?.state === "single" && score < SINGLE_NOTE_TAG_MIN) continue;
      const was = best.get(p.key);
      if (!was || score > was.score) best.set(p.key, { score, existing: p.existing || Boolean(was?.existing) });
    }
    let rejectedClose = false;
    const ranked = [...best.entries()].filter(([key, row]) => {
      const page = pageByKey.get(key);
      const blocked = Boolean(page?.dismissed?.includes(item.id) || item.handledTagSuggestions?.includes(key));
      if (blocked && row.score >= existingMin) rejectedClose = true;
      if (!blocked && row.score >= existingMin) {
        const penalty = feedback.penalty(item.id, key);
        const minimum = analysis.tags.get(key)?.state === "single" ? SINGLE_NOTE_TAG_MIN : existingMin;
        if (penalty > 0 && row.score < minimum + penalty) {
          rejectedClose = true;
          return false;
        }
      }
      return !blocked && row.score >= existingMin;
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

  // A coherent tag must not spread through loose suggestions. Strongest matches go first;
  // a new suggestion is kept only while the tag's notes and its pending suggestions still share a subject.
  type Group = { ids: Set<string>; sum: Float64Array; squares: number };
  const groupsByTag = new Map<string, Group>();
  const unit = (v: Float32Array) => normalize(v);
  const addToGroup = (g: Group, id: string) => {
    const v = unit(vectors.get(id)!);
    g.ids.add(id);
    for (let d = 0; d < v.length; d++) {
      g.squares += 2 * g.sum[d] * v[d] + v[d] * v[d];
      g.sum[d] += v[d];
    }
  };
  const groupFor = (tag: string): Group => {
    let g = groupsByTag.get(tag);
    if (g) return g;
    const dims = vectors.values().next().value?.length || 0;
    g = { ids: new Set(), sum: new Float64Array(dims), squares: 0 };
    let seed = memberIds.get(tag) || [];
    if (!seed.length) seed = pages.filter((p) => p.key === tag).flatMap((p) => (p.tagClusters || []).flatMap((c) => c.members));
    for (const id of seed) if (vectors.get(id)?.length === dims && !g.ids.has(id)) addToGroup(g, id);
    for (const item of items) {
      if (vectors.get(item.id)?.length === dims && !g.ids.has(item.id) && pendingTags(item).some((s) => s.tag === tag)) addToGroup(g, item.id);
    }
    groupsByTag.set(tag, g);
    return g;
  };
  const candidates = [...assignments].flatMap(([id, rows]) => rows.map((row) => ({ id, ...row })))
    .sort((a, b) => b.score - a.score || cmp(a.id, b.id) || cmp(a.tag, b.tag));
  const rejectedAssignments = new Set<string>();
  const base = analysis.baseline;
  for (const c of candidates) {
    if (base === null || 1 - base < 1e-6) continue;
    const g = groupFor(c.tag);
    const v = unit(vectors.get(c.id)!);
    if (g.ids.has(c.id) || !g.ids.size || v.length !== g.sum.length) continue;
    let cross = 0;
    for (let d = 0; d < v.length; d++) cross += g.sum[d] * v[d];
    const n = g.ids.size + 1;
    const within = (g.squares + 2 * cross + dot(v, v) - n) / (n * (n - 1));
    if (relativeCoherence(within, base) >= TAG_COHERENCE_MIN) addToGroup(g, c.id);
    else rejectedAssignments.add(c.id + "|" + c.tag);
  }
  if (rejectedAssignments.size) {
    const unmatchedIds = new Set(unmatched.map((i) => i.id));
    for (const item of items) {
      const rows = assignments.get(item.id);
      if (!rows) continue;
      const kept = rows.filter((row) => !rejectedAssignments.has(item.id + "|" + row.tag));
      if (kept.length) assignments.set(item.id, kept);
      else {
        assignments.delete(item.id);
        if (!unmatchedIds.has(item.id)) unmatched.push(item);
      }
    }
    unmatched.sort((a, b) => cmp(a.id, b.id));
  }

  // Leader clustering in a fixed order. Every member must also fit the cluster's seed to avoid drifting chains.
  const groups: { ids: string[]; sum: Float32Array; seed: Float32Array; center: Float32Array }[] = [];
  for (const item of unmatched) {
    const v = vectors.get(item.id)!;
    let index = -1, best = -1;
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      const centerScore = ideaBooks
        ? g.ids.reduce((sum, id) => sum + pair(item.id, id), 0) / g.ids.length
        : dot(v, g.center);
      const seedId = ideaBooks ? g.ids[0] : "";
      const seedScore = ideaBooks ? pair(item.id, seedId) : dot(v, g.seed);
      const s = Math.min(centerScore, seedScore);
      let need = clusterMin;
      if (ideaBooks) {
        const books = new Set([...g.ids, item.id].map((id) => ideaBooks.get(id)).filter((b) => b && b !== "inbox"));
        if (books.size === 1 && g.ids.every((id) => ideaBooks.get(id) === ideaBooks.get(item.id))) need += 0.02;
      }
      if (s >= need && s > best) { index = i; best = s; }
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
  const clusters = groups.filter((g) => {
    if (g.ids.length < CLUSTER_SIZE) return false;
    const within = meanPairs(g.ids.map((id) => vectors.get(id)!));
    const base = analysis.baseline;
    return within === null || base === null || 1 - base < 1e-6 || relativeCoherence(within, base) >= TAG_COHERENCE_MIN;
  }).map((g) => g.ids)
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
