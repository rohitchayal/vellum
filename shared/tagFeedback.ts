import { pageKey, type PageRecord } from "./tagPages";
import { isForbiddenSuggestion } from "./tagPolicy";
import { confirmedTags, dot, liveItem, type SuggestionItem } from "./tagSuggestions";

export type FeedbackTimes = Map<string, number>;
export const timeKey = (id: string, kind: "note" | "page", tag = "") => JSON.stringify([id, kind, tag]);

type Evidence = { id: string; vector: Float32Array; time: number };
export type TagFeedback = {
  /** Increase in the similarity required for this note and tag. */
  penalty(itemId: string, tag: string): number;
  negativeCount: number;
};

/**
 * Negative evidence is a reader decision on a live note that no longer carries the tag.
 * Automatic withdrawals only remove suggestions and do not write reader decisions.
 */
export function tagFeedback(input: {
  items: SuggestionItem[];
  pages: PageRecord[];
  vectors: Map<string, Float32Array>;
  isSource?: (tag: string) => boolean;
  feedbackTimes?: FeedbackTimes;
  baseline?: number | null;
}): TagFeedback {
  const negative = new Map<string, Map<string, Evidence>>();
  const positive = new Map<string, Map<string, Evidence>>();
  const items = new Map(input.items.filter(liveItem).map((i) => [i.id, i]));
  const confirmed = new Map([...items].map(([id, item]) => [id, confirmedTags(item)]));
  const pages = input.pages.filter((p) => !p.deleted);
  const ignored = (tag: string) => !tag || isForbiddenSuggestion(tag) || Boolean(input.isSource?.(tag));
  const put = (map: Map<string, Map<string, Evidence>>, tag: string, id: string, time: number) => {
    const vector = input.vectors.get(id);
    if (!vector) return;
    let entries = map.get(tag);
    if (!entries) map.set(tag, entries = new Map());
    const old = entries.get(id);
    if (!old || time > old.time) entries.set(id, { id, vector, time });
  };
  const time = (key: string) => input.feedbackTimes?.get(key) || 0;

  for (const item of items.values()) {
    const own = confirmed.get(item.id)!;
    for (const raw of Array.isArray(item.handledTagSuggestions) ? item.handledTagSuggestions : []) {
      if (typeof raw !== "string") continue;
      const tag = pageKey(raw);
      if (ignored(tag) || own.has(tag)) continue;
      put(negative, tag, item.id, time(timeKey(item.id, "note", tag)));
    }
  }
  for (const page of pages) {
    if (ignored(page.key)) continue;
    for (const id of page.dismissed || []) {
      if (!items.has(id) || confirmed.get(id)!.has(page.key)) continue;
      put(negative, page.key, id, time(timeKey(page.id, "page", page.key)));
    }
  }

  for (const [tag] of negative) {
    const hidden = new Set(pages.filter((p) => p.key === tag).flatMap((p) => p.hidden || []));
    for (const item of items.values()) {
      if (confirmed.get(item.id)!.has(tag) && !hidden.has(item.id)) {
        const t = time(timeKey(item.id, "note", "positive:" + tag));
        put(positive, tag, item.id, t);
      }
    }
  }

  const base = input.baseline ?? 0.65;
  const localityCache = new Map<string, number>();
  const cache = new Map<string, number>();

  return {
    negativeCount: [...negative.values()].reduce((sum, entries) => sum + entries.size, 0),
    penalty(itemId: string, rawTag: string): number {
      const tag = pageKey(rawTag);
      const negatives = negative.get(tag);
      const vector = input.vectors.get(itemId);
      if (!negatives?.size || !vector || ignored(tag)) return 0;
      const key = JSON.stringify([itemId, tag]);
      const saved = cache.get(key);
      if (saved !== undefined) return saved;

      const local = (other: Evidence): number => {
        if (other.vector.length !== vector.length) return 0;
        const id = itemId + "\n" + other.id;
        let value = localityCache.get(id);
        if (value === undefined) {
          const relative = (dot(vector, other.vector) - base) / Math.max(1e-9, 1 - base);
          // Only strongly similar notes are affected; the effect fades to zero outside that neighbourhood.
          const x = Math.max(0, Math.min(1, (relative - 0.25) / 0.5));
          value = x * x * (3 - 2 * x);
          localityCache.set(id, value);
        }
        return value;
      };

      const remaining = [...negatives.values()].map((e) => ({ weight: local(e), time: e.time })).filter((e) => e.weight > 0);
      const confirmations = [...(positive.get(tag)?.values() || [])]
        .map((e) => ({ weight: local(e), time: e.time }))
        .filter((e) => e.weight > 0)
        .sort((a, b) => a.time - b.time);
      for (const confirmation of confirmations) {
        let support = confirmation.weight;
        for (const removal of remaining.sort((a, b) => a.time - b.time)) {
          if (support <= 0) break;
          if (input.feedbackTimes && !(confirmation.time > removal.time)) continue;
          const reduced = Math.min(support, removal.weight);
          removal.weight -= reduced;
          support -= reduced;
        }
      }
      const total = remaining.reduce((sum, e) => sum + e.weight, 0);
      const penalty = Math.min(0.15, 0.035 * total);
      cache.set(key, penalty);
      return penalty;
    },
  };
}
