import { pageKey, type PageRecord } from "./tagPages";
import { isForbiddenSuggestion } from "./tagPolicy";
import { confirmedTags, dot, liveItem, pendingTags, STATUS_TAGS, TAG_COHERENCE_MIN, type SuggestionItem } from "./tagSuggestions";

export const SPLIT_LARGE_SIZE = 10;
export const SPLIT_MIXED_SIZE = 6;
export const SPLIT_MIXED_COHERENCE = 0.45;
export const SPLIT_GROUP_MIN = 3;

export type SplitCandidate = { tag: string; groups: string[][]; size: number; coherence: number };
export type SplitRecord = {
  status: "naming" | "done" | "declined";
  groups: string[][];
  answers: ({ name: string | null; existing?: string | null; alternative?: string | null } | null)[];
  children: string[];
  failures?: number;
};

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function splitMembers(items: SuggestionItem[], pages: PageRecord[]): Map<string, string[]> {
  const out = new Map<string, Set<string>>();
  const hidden = new Map(pages.filter((p) => !p.deleted).map((p) => [p.key, new Set(p.hidden || [])]));
  for (const item of items) {
    if (!liveItem(item)) continue;
    const confirmed = [...confirmedTags(item)].filter((tag) => !hidden.get(tag)?.has(item.id));
    for (const tag of new Set([...confirmed, ...pendingTags(item).map((s) => pageKey(s.tag))])) {
      if (!out.has(tag)) out.set(tag, new Set());
      out.get(tag)!.add(item.id);
    }
  }
  return new Map([...out].map(([tag, ids]) => [tag, [...ids].sort(cmp)]));
}

export function neverSplit(tag: string, records: Record<string, SplitRecord>, isSource?: (tag: string) => boolean): boolean {
  return isForbiddenSuggestion(tag) || STATUS_TAGS.has(tag) || Boolean(isSource?.(tag)) || Boolean(records[tag]) ||
    Object.values(records).some((r) => r.children.includes(tag));
}

/** Find two or three clearly separated, internally coherent groups. Outliers stay with the original tag. */
export function findSplit(tag: string, memberIds: string[], vectors: Map<string, Float32Array>, baseline: number | null): SplitCandidate | null {
  if (memberIds.length < SPLIT_MIXED_SIZE || baseline === null || baseline >= 1) return null;
  if (memberIds.some((id) => !vectors.has(id))) return null;
  const ids = [...memberIds].sort(cmp);
  const n = ids.length;
  const rel = (s: number) => (s - baseline) / (1 - baseline);
  const sim = Array.from({ length: n }, () => new Float32Array(n));
  let total = 0;
  for (let i = 0; i < n; i++) {
    sim[i][i] = 1;
    for (let j = i + 1; j < n; j++) {
      const a = vectors.get(ids[i])!, b = vectors.get(ids[j])!;
      if (a.length !== b.length) return null;
      sim[i][j] = sim[j][i] = dot(a, b);
      total += sim[i][j];
    }
  }
  const coherence = rel(total / (n * (n - 1) / 2));
  const triggered = n >= SPLIT_LARGE_SIZE
    ? coherence < 0.7
    : coherence < SPLIT_MIXED_COHERENCE;
  if (!triggered) return null;

  const average = (a: number[], b: number[], internal = false): number => {
    let sum = 0, count = 0;
    if (internal) {
      for (let i = 0; i < a.length; i++) for (let j = i + 1; j < a.length; j++) { sum += sim[a[i]][a[j]]; count++; }
    } else {
      for (const i of a) for (const j of b) { sum += sim[i][j]; count++; }
    }
    return count ? sum / count : 0;
  };

  // Start from well-spread members; deterministic for any input order.
  const starts: number[] = [];
  const startCount = Math.min(n, 8);
  const first = Array.from({ length: n }, (_, i) => i).reduce((best, i) => {
    let a = 0, b = 0;
    for (let j = 0; j < n; j++) { a += sim[i][j]; b += sim[best][j]; }
    return a > b ? i : best;
  }, 0);
  starts.push(first);
  while (starts.length < startCount) {
    let next = -1, distance = -Infinity;
    for (let i = 0; i < n; i++) {
      if (starts.includes(i)) continue;
      const d = 1 - Math.max(...starts.map((s) => sim[i][s]));
      if (d > distance) { distance = d; next = i; }
    }
    starts.push(next);
  }

  let best: { groups: number[][]; score: number } | null = null;
  const seen = new Set<string>();
  for (const k of [2, 3]) {
    for (const start of starts) {
      const seeds = [start];
      while (seeds.length < k) {
        let next = -1, distance = -Infinity;
        for (let i = 0; i < n; i++) {
          if (seeds.includes(i)) continue;
          const d = seeds.reduce((sum, s) => sum + 1 - sim[i][s], 0) / seeds.length;
          if (d > distance) { distance = d; next = i; }
        }
        seeds.push(next);
      }
      let labels = Array.from({ length: n }, (_, i) => {
        let chosen = 0;
        for (let c = 1; c < k; c++) if (sim[i][seeds[c]] > sim[i][seeds[chosen]]) chosen = c;
        return chosen;
      });
      for (let iteration = 0; iteration < 12; iteration++) {
        const groups = Array.from({ length: k }, (_, c) => labels.flatMap((l, i) => l === c ? [i] : []));
        if (groups.some((g) => !g.length)) break;
        const next = labels.map((_, i) => {
          let chosen = labels[i], value = -Infinity;
          for (let c = 0; c < k; c++) {
            const others = groups[c].length - (labels[i] === c ? 1 : 0);
            let sum = 0;
            for (const j of groups[c]) if (j !== i) sum += sim[i][j];
            const v = others ? sum / others : -Infinity;
            if (v > value + 1e-7) { value = v; chosen = c; }
          }
          return chosen;
        });
        if (next.every((v, i) => v === labels[i])) break;
        labels = next;
      }

      let groups = Array.from({ length: k }, (_, c) => labels.flatMap((l, i) => l === c ? [i] : [])).filter((g) => g.length > 1);
      // Leave notes that do not clearly belong on the original tag.
      for (let pass = 0; pass < 3 && groups.length >= 2; pass++) {
        const remove = new Set<number>();
        groups.forEach((g, c) => {
          for (const i of g) {
            const own = g.length > 1 ? average([i], g.filter((j) => j !== i)) : -1;
            const other = Math.max(...groups.filter((_, j) => j !== c).map((h) => average([i], h)));
            if (rel(own) < TAG_COHERENCE_MIN || own - other < 0.03 * (1 - baseline)) remove.add(i);
          }
        });
        if (!remove.size) break;
        groups = groups.map((g) => g.filter((i) => !remove.has(i))).filter((g) => g.length > 1);
      }
      groups = groups.filter((g) => g.length >= SPLIT_GROUP_MIN);
      groups = groups.filter((g) => {
        const within = rel(average(g, g, true));
        return within >= TAG_COHERENCE_MIN && within >= coherence + 0.08;
      });
      if (groups.length < 2) continue;
      const covered = groups.reduce((sum, g) => sum + g.length, 0);
      if (covered < Math.ceil(n * 0.7)) continue;

      let separated = true;
      for (let a = 0; a < groups.length; a++) for (let b = a + 1; b < groups.length; b++) {
        const cross = rel(average(groups[a], groups[b]));
        const wa = rel(average(groups[a], groups[a], true));
        const wb = rel(average(groups[b], groups[b], true));
        if (Math.min(wa, wb) - cross < 0.15) separated = false;
      }
      if (!separated) continue;

      groups.sort((a, b) => b.length - a.length || cmp(ids[a[0]], ids[b[0]]));
      const signature = groups.map((g) => g.join(",")).join("|");
      if (seen.has(signature)) continue;
      seen.add(signature);

      let silhouette = 0;
      groups.forEach((g, c) => {
        for (const i of g) {
          const a = 1 - average([i], g.filter((j) => j !== i));
          const b = Math.min(...groups.filter((_, j) => j !== c).map((h) => 1 - average([i], h)));
          silhouette += (b - a) / Math.max(a, b, 1e-9);
        }
      });
      silhouette /= covered;
      if (silhouette < 0.2) continue;
      const score = silhouette * covered / n;
      if (!best || score > best.score + 1e-7) best = { groups, score };
    }
  }
  return best ? { tag, groups: best.groups.map((g) => g.map((i) => ids[i]).sort(cmp)), size: n, coherence } : null;
}
