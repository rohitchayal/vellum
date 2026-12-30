import { createHash } from "node:crypto";
import type { Store } from "./store";
import type { VectorStore } from "./meaning";
import { apiKey, nameTagCluster } from "./gemini";
import { librarySources, sourceTagIndex, type LibraryBook, type TagSource } from "../shared/sourceTags";
import { tagsOf } from "../shared/vault";
import { linksOf } from "../shared/links";
import { documentText, meaningBody } from "../shared/meaning";
import { diffFields, materialize, type Change, type Fields, type Kind } from "../shared/sync";
import { pageId, pageKey, allPages, type PageRecord } from "../shared/tagPages";
import {
  centroid, cleanTag, clusterPage, confirmedTags, decodeVector, dot, establishedTags,
  analyzeTags, canReceiveSuggestions, isForbiddenSuggestion,
  makeCluster, pendingTags, planSuggestions, sameTag,
  type SuggestionItem, type SuggestedTag,
} from "../shared/tagSuggestions";

export type ClusterNameRequest = { notes: string[]; existing: { tag: string; examples: string[] }[]; sources?: TagSource[] };
export type ClusterName = { name: string | null; existing?: string | null; alternative?: string | null };
export type ClusterNamer = (input: ClusterNameRequest) => Promise<ClusterName>;

const DELAY_MS = 4000;
const PER_RUN = 10;
const DAILY_LIMIT = 40;

type Snapshot = { items: SuggestionItem[]; pages: PageRecord[]; vectors: Map<string, Float32Array>; sources: TagSource[]; isSource: (tag: string) => boolean };

/**
 * One server worker proposes hashtags for every device. Matching only reads stored vectors.
 * Gemini names each new cluster once, and that name is saved with the cluster in the synced store.
 */
export class TagSuggestionWorker {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private stopped = false;
  private failures = 0;

  constructor(
    private readonly store: Store,
    private readonly vectors: VectorStore,
    private readonly namer: ClusterNamer | null = null,
    private readonly useDefaultNamer = false,
    private readonly vectorSpec?: string,
  ) {}

  poke(delay = DELAY_MS) {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = null; void this.run(); }, delay);
    this.timer.unref?.();
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private snapshot(): Snapshot {
    const rows = this.store.db.prepare("SELECT kind, id, f FROM records WHERE kind IN ('highlight', 'page', 'book')").all() as { kind: Kind; id: string; f: string }[];
    const items: SuggestionItem[] = [];
    const pages: PageRecord[] = [];
    const books = new Map<string, string>();
    const library: LibraryBook[] = [];
    for (const row of rows) {
      const value = materialize<Record<string, unknown>>(row.id, JSON.parse(row.f) as Fields);
      if (row.kind === "highlight") items.push(value as SuggestionItem);
      else if (row.kind === "page") pages.push(value as PageRecord);
      else {
        books.set(row.id, String(value.title || ""));
        library.push(value as LibraryBook);
      }
    }
    const byId = new Map(items.map((item) => [item.id, item]));
    const vectors = new Map<string, Float32Array>();
    const stored = this.vectors.db.prepare("SELECT id, h, v FROM vec").all() as { id: string; h: string; v: Uint8Array }[];
    for (const row of stored) {
      const item = byId.get(row.id);
      if (!item || item.deleted || item.purged) continue;
      if (this.vectorSpec) {
        const title = books.get(String(item.bookId || "")) || String((item as SuggestionItem & { sourceTitle?: string }).sourceTitle || "");
        const text = documentText(item, title);
        if (!text) continue;
        const hash = createHash("sha256").update(this.vectorSpec + ":" + text).digest("hex").slice(0, 24);
        // Wait for the current text's embedding rather than attaching a lasting suggestion from an old one.
        if (hash !== row.h) continue;
      }
      const v = decodeVector(new Uint8Array(row.v));
      if (v.length) vectors.set(row.id, v);
    }
    const sources = librarySources(library, items);
    return { items, pages, vectors, sources, isSource: sourceTagIndex(sources) };
  }

  private plan(state: Snapshot) {
    const hidden = new Map(state.pages.filter((p) => !p.deleted).map((p) => [p.key, new Set(p.hidden || [])]));
    return planSuggestions({ ...state, hidden });
  }

  private change(kind: Kind, id: string, before: object | undefined, after: object): Change {
    const f = diffFields(before as Record<string, unknown> | undefined, after as Record<string, unknown>, Date.now());
    // Win over any earlier write to the same field, including one from a device whose clock ran slightly ahead.
    const row = this.store.db.prepare("SELECT f FROM records WHERE kind = ? AND id = ?").get(kind, id) as { f: string } | undefined;
    const current = row ? JSON.parse(row.f) as Fields : {};
    for (const name of Object.keys(f)) {
      const prev = current[name];
      if (prev && prev[1] >= f[name][1]) f[name][1] = prev[1] + 1;
    }
    return { kind, id, f };
  }

  private analyze(state: Snapshot) {
    const hidden = new Map(state.pages.filter((p) => !p.deleted).map((p) => [p.key, new Set(p.hidden || [])]));
    return analyzeTags({ ...state, hidden });
  }

  private eligible(item: SuggestionItem | undefined): item is SuggestionItem {
    return Boolean(item && canReceiveSuggestions(item));
  }

  private assign(now: Snapshot, assignments: Map<string, SuggestedTag[]>): Change[] {
    const changes: Change[] = [];
    const byId = new Map(now.items.map((item) => [item.id, item]));
    const analysis = this.analyze(now);
    for (const [id, suggestions] of assignments) {
      const item = byId.get(id);
      if (!this.eligible(item)) continue;
      const handled = new Set((item.handledTagSuggestions || []).map(pageKey));
      const allowed = suggestions.filter((s) => !isForbiddenSuggestion(s.tag) && !analysis.blocked.has(s.tag) &&
        !handled.has(pageKey(s.tag)) && !now.pages.some((p) => !p.deleted && p.key === s.tag && p.dismissed?.includes(id)));
      if (!allowed.length) continue;
      // Only the suggestion field: comments, text and the reader's edit time are never written here.
      changes.push(this.change("highlight", id, { id, suggestedTags: item.suggestedTags }, { id, suggestedTags: allowed }));
    }
    return changes;
  }

  private budget(): boolean {
    const day = new Date().toISOString().slice(0, 10);
    const used = this.vectors.meta("tag-naming-day") === day ? Number(this.vectors.meta("tag-naming-count") || 0) : 0;
    if (used >= DAILY_LIMIT) return false;
    this.vectors.setMeta("tag-naming-day", day);
    this.vectors.setMeta("tag-naming-count", String(used + 1));
    return true;
  }

  private declined(): string[][] {
    try { return JSON.parse(this.vectors.meta("tag-declined-clusters") || "[]") as string[][]; }
    catch { return []; }
  }

  private retryFailed() {
    this.failures++;
    this.poke(Math.min(60 * 60_000, 60_000 * 2 ** Math.min(this.failures - 1, 6)));
  }

  run(): Promise<void> {
    if (this.running) { this.again = true; return this.running; }
    this.running = this.execute().catch((error) => {
      console.warn("[tags] suggestion run failed: " + (error instanceof Error ? error.message.slice(0, 120) : "error"));
      this.retryFailed();
    }).finally(() => {
      this.running = null;
      if (this.again && !this.stopped) {
        this.again = false;
        // Keep a retry timer if one was set after a failure.
        if (!this.timer) this.poke();
      }
    });
    return this.running;
  }

  private async execute() {
    let state = this.snapshot();
    // Withdraw pending suggestions that are no longer allowed. This is not a reader decision,
    // so the highlight can receive a more specific topic. Confirmed tags are never changed.
    const analysis = this.analyze(state);
    const withdrawn: Change[] = [];
    for (const item of state.items) {
      if (item.deleted || item.purged || !Array.isArray(item.suggestedTags) || !item.suggestedTags.length) continue;
      const kept = item.suggestedTags.filter((s) => {
        if (!s || typeof s.tag !== "string") return true;
        const key = pageKey(s.tag);
        return !isForbiddenSuggestion(key) && !state.isSource(key) && analysis.tags.get(key)?.state !== "broad";
      });
      if (kept.length !== item.suggestedTags.length) {
        withdrawn.push(this.change("highlight", item.id, { id: item.id, suggestedTags: item.suggestedTags },
          { id: item.id, suggestedTags: kept.length ? kept : undefined }));
      }
    }
    for (const page of state.pages) {
      if (page.deleted || !page.suggestedTag || !state.isSource(page.key)) continue;
      const key = page.key;
      const carried = state.items.some((item) => !item.purged && confirmedTags(item).has(key));
      const content = (page.body || []).some((entry) => entry.t !== "b" || Boolean(entry.text.trim()));
      const linked = state.pages.some((other) => !other.deleted && other.id !== page.id &&
        (other.body || []).some((entry) => entry.t === "b" &&
          [...tagsOf(entry.text), ...linksOf(entry.text)]
            .some((name) => pageKey(name) === key)));
      // Keep anything the reader created, tagged, wrote on, or linked to.
      if (carried || content || linked || page.hidden?.length || page.dismissed?.length) continue;
      withdrawn.push(this.change("page", page.id, { id: page.id, deleted: page.deleted }, { id: page.id, deleted: true }));
    }
    if (withdrawn.length) {
      this.store.apply(withdrawn);
      state = this.snapshot();
    }
    if (!state.vectors.size) return;

    const plan = this.plan(state);
    const initial = this.assign(state, plan.assignments);
    if (initial.length) this.store.apply(initial);

    const namer = this.namer || (this.useDefaultNamer && apiKey() ? nameTagCluster : null);
    if (!namer) return;
    let named = 0;
    let more = false;
    let failed = false;

    for (const cluster of plan.clusters) {
      if (this.stopped) break;
      const declined = this.declined().some((old) => cluster.filter((id) => old.includes(id)).length >= Math.min(cluster.length, old.length));
      if (declined) continue;
      if (named >= PER_RUN) { more = true; break; }

      state = this.snapshot();
      const stillUnmatched = new Set(this.plan(state).clusters.flat());
      const members = cluster.filter((id) => stillUnmatched.has(id) && this.eligible(state.items.find((i) => i.id === id)));
      if (members.length < 3) continue;

      const request = this.request(state, members);
      if (!this.budget()) {
        console.warn("[tags] daily limit for naming new hashtags reached");
        this.poke(60 * 60_000);
        return;
      }
      named++;
      let answer: ClusterName;
      try {
        answer = await namer(request);
      } catch (error) {
        failed = true;
        console.warn("[tags] naming failed: " + (error instanceof Error ? error.message.slice(0, 120) : "error"));
        break;
      }

      // The reader may have edited, deleted, tagged or renamed things while Gemini answered.
      state = this.snapshot();
      const fresh = new Set(this.plan(state).clusters.flat());
      const usable = members.filter((id) => fresh.has(id) && this.eligible(state.items.find((i) => i.id === id)));
      const id = createHash("sha256").update(members.join("\n")).digest("hex").slice(0, 24);

      if (!answer.name && !answer.existing) {
        this.vectors.setMeta("tag-declined-clusters", JSON.stringify([...this.declined(), members].slice(-500)));
        continue;
      }

      const known = this.knownTags(state);
      const current = this.analyze(state);
      const unavailable = (tag: string) => isForbiddenSuggestion(tag) || current.blocked.has(tag) || state.isSource(tag);
      const resolveExisting = (name: string) => {
        const wanted = pageKey(name);
        return [...known.keys()].find((k) => k === wanted) || [...known.keys()].find((k) => sameTag(k, wanted)) || "";
      };
      const resolveName = (name: string) => {
        const proposed = cleanTag(name);
        if (!proposed) return "";
        // Prefer the exact existing tag, so a blocked tag cannot be redirected to a singular or plural alias.
        return known.has(proposed) ? proposed : [...known.keys()].sort().find((k) => sameTag(k, proposed)) || "";
      };

      const decline = () => {
        this.vectors.setMeta("tag-declined-clusters", JSON.stringify([...this.declined(), members].slice(-500)));
      };
      // Reserved or catch-all primary answers are discarded.
      if ([answer.existing, answer.name].some((name) => Boolean(name && isForbiddenSuggestion(pageKey(name))))) {
        decline();
        continue;
      }

      let existingMatch = answer.existing ? resolveExisting(answer.existing) : "";
      if (!existingMatch && answer.name) existingMatch = resolveName(answer.name);
      let reused = Boolean(existingMatch);
      let chosen = existingMatch || (answer.name ? cleanTag(answer.name) : "");

      const namesSource = (name: string | null | undefined): boolean => {
        if (!name) return false;
        if (state.isSource(name)) return true;
        const resolved = resolveExisting(name);
        return Boolean(resolved && state.isSource(resolved));
      };
      if (namesSource(answer.existing) || namesSource(answer.name) || (chosen && state.isSource(chosen))) {
        // The same AI response supplies an alternative, so a rejected source name needs no second call.
        const alternatives: { tag: string; existing: boolean }[] = [];
        const addAlternative = (name: string | null | undefined) => {
          if (!name || namesSource(name) || isForbiddenSuggestion(pageKey(name))) return;
          const proposed = cleanTag(name);
          if (!proposed) return;
          const match = resolveName(name);
          const tag = match || proposed;
          if (unavailable(tag) || isForbiddenSuggestion(pageKey(tag))) return;
          alternatives.push({ tag, existing: Boolean(match) });
        };
        addAlternative(answer.existing);
        addAlternative(answer.name);
        addAlternative(answer.alternative);
        const fallback = alternatives[0];
        if (!fallback) {
          decline();
          continue;
        }
        chosen = fallback.tag;
        reused = fallback.existing;
      }

      if (chosen && (unavailable(chosen) || isForbiddenSuggestion(pageKey(chosen)))) {
        decline();
        continue;
      }
      // The members still remaining after the AI call must describe one specific subject.
      if (usable.length < 3) continue;
      if (!chosen) {
        failed = true;
        console.warn("[tags] Gemini returned no usable hashtag");
        break;
      }

      const vectorMembers = members.filter((m) => state.vectors.has(m));
      if (!vectorMembers.length) continue;
      const stored = makeCluster(id, vectorMembers, state.vectors);
      let page = clusterPage(state.pages, chosen, stored, Date.now());
      const existingPage = state.pages.find((p) => p.id === pageId(chosen));
      if (!reused) page = { ...page, suggestedTag: true };
      const changes: Change[] = [this.change("page", page.id, existingPage, page)];

      const center = centroid(vectorMembers.map((m) => state.vectors.get(m)!));
      const assignments = new Map<string, SuggestedTag[]>();
      for (const m of usable) {
        if (page.dismissed?.includes(m)) continue;
        assignments.set(m, [{ tag: chosen, score: Math.round(dot(state.vectors.get(m)!, center) * 10000) / 10000 }]);
      }
      changes.push(...this.assign(state, assignments));
      // The permanent name and its suggestions are committed together.
      this.store.apply(changes);
    }

    if (failed) this.retryFailed();
    else {
      this.failures = 0;
      if (more) this.poke(2000);
    }
  }

  private knownTags(state: Snapshot): Map<string, string> {
    const out = establishedTags(state.items, state.pages);
    for (const p of state.pages) if (!p.deleted && p.key) out.set(p.key, p.name || p.key);
    for (const p of allPages(state.items as Parameters<typeof allPages>[0], state.pages)) out.set(p.key, p.name);
    for (const item of state.items) for (const s of pendingTags(item)) if (!out.has(s.tag)) out.set(s.tag, s.tag);
    return out;
  }

  private request(state: Snapshot, members: string[]): ClusterNameRequest {
    const byId = new Map(state.items.map((i) => [i.id, i]));
    const center = centroid(members.map((id) => state.vectors.get(id)!));
    const known = this.knownTags(state);
    const analysis = this.analyze(state);
    const existing = [...known.keys()].sort().filter((tag) => !isForbiddenSuggestion(tag) && !analysis.blocked.has(tag) && !state.isSource(tag)).map((tag) => {
      let best = 0;
      let example = "";
      for (const i of state.items) {
        const v = state.vectors.get(i.id);
        if (!v || i.deleted || i.purged || !confirmedTags(i).has(tag)) continue;
        const score = dot(v, center);
        if (score > best) { best = score; example = meaningBody(i).slice(0, 180); }
      }
      return { tag, score: best, example };
    });
    // Include every existing name, but examples only for the closest tags to keep the request small.
    const close = new Set([...existing].sort((a, b) => b.score - a.score || (a.tag < b.tag ? -1 : 1)).slice(0, 20).map((e) => e.tag));
    return {
      notes: members.slice(0, 8).map((id) => meaningBody(byId.get(id)!).slice(0, 600)),
      existing: existing.map((e) => ({ tag: e.tag, examples: close.has(e.tag) && e.example ? [e.example] : [] })),
      sources: state.sources,
    };
  }
}
