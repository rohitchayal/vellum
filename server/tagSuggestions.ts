import { createHash } from "node:crypto";
import type { Store } from "./store";
import type { VectorStore } from "./meaning";
import { apiKey, nameTagCluster } from "./gemini";
import { embedDocuments } from "./meaning";
import { librarySources, sourceTagIndex, type LibraryBook, type TagSource } from "../shared/sourceTags";
import { tagsOf } from "../shared/vault";
import { tagFeedback, timeKey, type FeedbackTimes } from "../shared/tagFeedback";
import { findSplit, neverSplit, splitMembers, type SplitCandidate, type SplitRecord } from "../shared/tagSplits";
import { linksOf } from "../shared/links";
import { documentText, meaningBody, quantize } from "../shared/meaning";
import { ideaText, bookExcess } from "../shared/ideaText";
import { diffFields, materialize, type Change, type Fields, type Kind } from "../shared/sync";
import { pageId, pageKey, allPages, type PageRecord } from "../shared/tagPages";
import {
  centroid, cleanTag, clusterPage, confirmedTags, decodeVector, dot, establishedTags,
  analyzeTags, canReceiveSuggestions, isForbiddenSuggestion, liveItem, EXISTING_TAG_MIN, MAX_SUGGESTIONS, TAG_COHERENCE_MIN,
  makeCluster, pendingTags, planSuggestions, sameTag,
  type SuggestionItem, type SuggestedTag,
} from "../shared/tagSuggestions";

export type ClusterNameRequest = { notes: string[]; noteIds?: string[]; existing: { tag: string; examples: string[] }[]; sources?: TagSource[]; splitFrom?: string; splitSiblings?: string[]; reviewTag?: string };
export type ClusterName = { name: string | null; existing?: string | null; alternative?: string | null; fits?: number[] | null };
export type ClusterNamer = (input: ClusterNameRequest) => Promise<ClusterName>;

const DELAY_MS = 4000;
const PER_RUN = 10;
const DAILY_LIMIT = 40;

type Snapshot = { items: SuggestionItem[]; pages: PageRecord[]; vectors: Map<string, Float32Array>; sources: TagSource[]; isSource: (tag: string) => boolean; splitParents: Set<string>; feedbackTimes: FeedbackTimes; ideaBooks?: Map<string, string>; ideaExcess?: Map<string, number>; ideaReady?: boolean; ideaVectors?: Map<string, Float32Array> };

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


  private ideaHash(text: string) {
    return createHash("sha256").update("idea-v1:" + text).digest("hex").slice(0, 24);
  }

  private ideaSource(item: SuggestionItem, books: Map<string, string>, authors: Map<string, string>) {
    const bookId = String(item.bookId || "");
    return { title: books.get(bookId) || String(item.sourceTitle || ""), author: authors.get(bookId) || String(item.sourceAuthor || "") };
  }

  private ideaComplete(items: SuggestionItem[], books: Map<string, string>, authors: Map<string, string>) {
    const stored = this.vectors.ideaRows();
    if (!stored.size) return false;
    for (const item of items) {
      if (item.deleted || item.purged) continue;
      const text = ideaText(item, this.ideaSource(item, books, authors));
      if (!text) continue;
      const row = stored.get(item.id);
      if (!row || row.h !== this.ideaHash(text)) return false;
    }
    return true;
  }

  /** One-time, resumable: embed the idea text of notes that do not have a current idea vector. Search vectors are not touched. */
  async fillIdeaVectors(): Promise<number> {
    const key = apiKey();
    if (!key) return 0;
    const state = this.snapshot();
    const books = new Map<string, string>();
    const authors = new Map<string, string>();
    for (const row of this.store.db.prepare("SELECT id, f FROM records WHERE kind = 'book'").all() as { id: string; f: string }[]) {
      const value = materialize<LibraryBook & { author?: string }>(row.id, JSON.parse(row.f) as Fields);
      books.set(row.id, String(value.title || ""));
      authors.set(row.id, String(value.author || ""));
    }
    const stored = this.vectors.ideaRows();
    const missing: { id: string; text: string; h: string }[] = [];
    for (const item of state.items) {
      if (item.deleted || item.purged) continue;
      const text = ideaText(item, this.ideaSource(item, books, authors));
      if (!text) continue;
      const h = this.ideaHash(text);
      const row = stored.get(item.id);
      if (!row || row.h !== h) missing.push({ id: item.id, text, h });
    }
    let calls = 0;
    for (let i = 0; i < missing.length; i += 32) {
      const slice = missing.slice(i, i + 32);
      const result = await embedDocuments(slice.map((row) => row.text), key);
      calls++;
      if ("error" in result) break;
      this.vectors.putIdea(slice.map((row, n) => ({ id: row.id, h: row.h, v: quantize(result.vectors[n]) })));
    }
    return calls;
  }


  private fitMap(): Record<string, string[]> {
    try { return JSON.parse(this.vectors.meta("tag-idea-fits") || "{}") as Record<string, string[]>; }
    catch { return {}; }
  }

  private rememberFits(tag: string, ids: string[]) {
    const map = this.fitMap();
    map[pageKey(tag)] = [...new Set([...(map[pageKey(tag)] || []), ...ids])];
    this.vectors.setMeta("tag-idea-fits", JSON.stringify(map));
  }

  private withdrawnPairs(): Set<string> {
    try { return new Set(JSON.parse(this.vectors.meta("tag-idea-withdrawn") || "[]") as string[]); }
    catch { return new Set(); }
  }


  private fitsExisting(state: Snapshot, id: string, tag: string): boolean {
    const vectors = state.ideaVectors || state.vectors;
    const fitted = (this.fitMap()[tag] || []).filter((member) => member !== id && vectors.has(member));
    const v = vectors.get(id);
    if (!v || !fitted.length) return false;
    const scores = fitted.map((member) => dot(v, vectors.get(member)!)).sort((a, b) => b - a);
    const top = scores.length > 1 ? (scores[0] + scores[1]) / 2 : scores[0];
    const books = new Set(fitted.map((member) => state.ideaBooks?.get(member)).filter((book) => book && book !== "inbox"));
    const mine = state.ideaBooks?.get(id);
    const need = books.size === 1 && mine && books.has(mine) ? 0.70 : 0.66;
    return top >= need;
  }

  private reviewedTags(): Set<string> {
    try { return new Set(JSON.parse(this.vectors.meta("tag-idea-reviewed") || "[]") as string[]); }
    catch { return new Set(); }
  }

  private async reviewPendingFits(namer: ClusterNamer, state: Snapshot) {
    const reviewed = this.reviewedTags();
    const byTag = new Map<string, string[]>();
    for (const item of state.items) {
      if (!liveItem(item)) continue;
      for (const suggestion of pendingTags(item)) {
        const list = byTag.get(suggestion.tag) || [];
        list.push(item.id);
        byTag.set(suggestion.tag, list);
      }
    }
    for (const [tag, ids] of [...byTag].sort((a, b) => a[0] < b[0] ? -1 : 1)) {
      if (reviewed.has(tag)) continue;
      if (!this.budget()) return;
      const byId = new Map(state.items.map((item) => [item.id, item]));
      const shown = ids.slice(0, 12);
      const request: ClusterNameRequest = {
        reviewTag: tag,
        notes: shown.map((id, index) => {
          const item = byId.get(id)!;
          const comment = [item.note, item.ink?.text, item.voice?.transcript].filter((part) => typeof part === "string" && part.trim()).join(" ").slice(0, 400);
          const quote = String(item.text || item.excerpt || "").slice(0, 400);
          return index + ". comment: " + (comment || "(none)") + " | passage: " + quote;
        }),
        noteIds: shown,
        existing: [{ tag, examples: [] }],
        sources: state.sources,
      };
      let answer: ClusterName;
      try { answer = await namer(request); }
      catch { return; }
      const fitIds = Array.isArray(answer.fits)
        ? answer.fits.map((index) => shown[index]).filter((id): id is string => Boolean(id))
        : [];
      const map = this.fitMap();
      map[tag] = fitIds;
      this.vectors.setMeta("tag-idea-fits", JSON.stringify(map));
      reviewed.add(tag);
      this.vectors.setMeta("tag-idea-reviewed", JSON.stringify([...reviewed]));
    }
  }


  private titleOnly(item: SuggestionItem, books: Map<string, string>): boolean {
    const comment = [item.note, item.ink?.text, item.voice?.transcript].filter((part) => typeof part === "string").join(" ").replace(/(^|\s)#[\p{L}\p{N}_-]+/gu, " ").trim();
    if (comment.replace(/[^\p{L}\p{N}]+/gu, "").length >= 3) return false;
    const text = String(item.text || "").replace(/\s+/g, " ").trim().toLowerCase();
    if (!text || text.length > 120) return false;
    const titles = [...books.values(), ...[...books.keys()].map(() => "")];
    for (const title of books.values()) {
      const t = String(title || "").replace(/\s+/g, " ").trim().toLowerCase();
      if (t && (text === t || t.startsWith(text) || text.startsWith(t))) return true;
    }
    return false;
  }

  private snapshot(): Snapshot {
    const rows = this.store.db.prepare("SELECT kind, id, f FROM records WHERE kind IN ('highlight', 'page', 'book')").all() as { kind: Kind; id: string; f: string }[];
    const items: SuggestionItem[] = [];
    const pages: PageRecord[] = [];
    const books = new Map<string, string>();
    const library: LibraryBook[] = [];
    const feedbackTimes: FeedbackTimes = new Map();
    for (const row of rows) {
      const fields = JSON.parse(row.f) as Fields;
      const value = materialize<Record<string, unknown>>(row.id, fields);
      if (row.kind === "highlight") {
        items.push(value as SuggestionItem);
        const item = value as SuggestionItem;
        const handledTime = fields.handledTagSuggestions?.[1] || 0;
        const handled = new Set((Array.isArray(item.handledTagSuggestions) ? item.handledTagSuggestions : [])
          .filter((t) => typeof t === "string").map(pageKey));
        for (const tag of handled) feedbackTimes.set(timeKey(row.id, "note", tag), handledTime);
        const writtenTime = Math.max(0, ...["note", "text", "tags", "ink", "voice", "aiClips"].map((k) => fields[k]?.[1] || 0));
        for (const tag of confirmedTags(item)) {
          feedbackTimes.set(timeKey(row.id, "note", "positive:" + tag), handled.has(tag) && handledTime ? handledTime : writtenTime);
        }
      }
      else if (row.kind === "page") {
        const page = value as PageRecord;
        pages.push(page);
        feedbackTimes.set(timeKey(row.id, "page", page.key), fields.dismissed?.[1] || 0);
      }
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
    const ideaBooks = new Map<string, string>();
    const authors = new Map<string, string>();
    for (const book of library) {
      authors.set(book.id, String((book as LibraryBook & { author?: string }).author || ""));
    }
    for (const item of items) if (!item.deleted && !item.purged) ideaBooks.set(item.id, String(item.bookId || ""));
    const ideaReady = this.ideaComplete(items, books, authors);
    const ideaVectors = new Map<string, Float32Array>();
    if (ideaReady) {
      const storedIdea = this.vectors.ideaRows();
      for (const item of items) {
        if (item.deleted || item.purged) continue;
        const title = books.get(String(item.bookId || "")) || String(item.sourceTitle || "");
        const text = ideaText(item, { title, author: authors.get(String(item.bookId || "")) || item.sourceAuthor || "" });
        if (!text) continue;
        const row = storedIdea.get(item.id);
        if (!row) continue;
        const hash = createHash("sha256").update("idea-v1:" + text).digest("hex").slice(0, 24);
        if (row.h !== hash) continue;
        const v = decodeVector(row.v);
        if (v.length && !this.titleOnly(item, books)) ideaVectors.set(item.id, v);
      }
    }
    const ideaExcess = ideaReady ? bookExcess(ideaVectors, ideaBooks) : undefined;

    const sources = librarySources(library, items);
    const splitParents = new Set(Object.entries(this.splits()).filter(([, r]) => r.status === "done").map(([tag]) => tag));
    return { items, pages, vectors, sources, isSource: sourceTagIndex(sources), splitParents, feedbackTimes, ideaBooks: ideaReady ? ideaBooks : undefined, ideaExcess, ideaReady, ideaVectors: ideaReady ? ideaVectors : undefined };
  }

  private plan(state: Snapshot) {
    const hidden = new Map(state.pages.filter((p) => !p.deleted).map((p) => [p.key, new Set(p.hidden || [])]));
    return planSuggestions({ ...state, vectors: state.ideaVectors || state.vectors, hidden, ideaBooks: state.ideaBooks, ideaExcess: state.ideaExcess });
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
    const feedback = tagFeedback({ ...now, baseline: analysis.baseline });
    for (const [id, suggestions] of assignments) {
      const item = byId.get(id);
      if (!this.eligible(item)) continue;
      const handled = new Set((item.handledTagSuggestions || []).map(pageKey));
      const blockedPairs = this.withdrawnPairs();
      const fitMap = this.fitMap();
      const allowed = suggestions.filter((s) => !blockedPairs.has(id + "|" + pageKey(s.tag)) &&
        (!now.ideaReady || !fitMap[pageKey(s.tag)] || fitMap[pageKey(s.tag)].includes(id) || this.fitsExisting(now, id, pageKey(s.tag))) &&
        !isForbiddenSuggestion(s.tag) && !analysis.blocked.has(s.tag) &&
        !handled.has(pageKey(s.tag)) && !now.pages.some((p) => !p.deleted && p.key === s.tag && p.dismissed?.includes(id)) &&
        !(feedback.penalty(id, s.tag) > 0 && s.score < EXISTING_TAG_MIN + feedback.penalty(id, s.tag)));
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

  private splits(): Record<string, SplitRecord> {
    try { return Object.assign(Object.create(null), JSON.parse(this.vectors.meta("tag-splits") || "{}")); }
    catch { return Object.create(null); }
  }

  private saveSplits(records: Record<string, SplitRecord>) {
    this.vectors.setMeta("tag-splits", JSON.stringify(records));
  }

  private splitCandidates(state: Snapshot): SplitCandidate[] {
    const records = this.splits();
    const analysis = this.analyze(state);
    const members = splitMembers(state.items, state.pages);
    const out: SplitCandidate[] = [];
    for (const [tag, record] of Object.entries(records)) {
      if (record.status === "naming") {
        if (isForbiddenSuggestion(tag) || state.isSource(tag)) continue;
        out.push({ tag, groups: record.groups, size: record.groups.flat().length, coherence: 0 });
      }
    }
    for (const [tag, ids] of [...members].sort((a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
      if (neverSplit(tag, records, state.isSource)) continue;
      const found = findSplit(tag, ids, state.vectors, analysis.baseline);
      if (found) out.push(found);
    }
    return out;
  }

  /** Choose a narrower name from one response and its alternative. */
  private splitName(state: Snapshot, parent: string, answer: ClusterName | null, group: string[], chosen: string[]): string {
    if (!answer) return "";
    if ([answer.name, answer.existing].some((name) => Boolean(name && isForbiddenSuggestion(pageKey(name))))) return "";
    const known = this.knownTags(state);
    const analysis = this.analyze(state);
    const members = splitMembers(state.items, state.pages);
    const records = this.splits();
    const resolve = (name: string) => {
      const key = cleanTag(name);
      if (!key) return "";
      return known.has(key) ? key : [...known.keys()].sort().find((k) => sameTag(k, key)) || key;
    };
    const valid = (name: string | null | undefined): string => {
      if (!name || state.isSource(name) || isForbiddenSuggestion(pageKey(name))) return "";
      const tag = resolve(name);
      if (!tag || state.isSource(tag) || isForbiddenSuggestion(tag) || analysis.blocked.has(tag)) return "";
      if ([parent, ...chosen, ...state.splitParents].some((other) => sameTag(tag, other))) return "";
      // A name previously used by another split stays separate and stable.
      if (Object.values(records).some((r) => r.children.some((child) => sameTag(child, tag)))) return "";
      const deleted = state.pages.find((p) => p.deleted && p.id === pageId(tag));
      if (deleted && !state.pages.some((p) => !p.deleted && p.key === tag)) return "";
      if (known.has(tag)) {
        const existing = (members.get(tag) || []).filter((id) => state.vectors.has(id));
        const own = group.filter((id) => state.vectors.has(id));
        if (!existing.length || !own.length || analysis.baseline === null || analysis.baseline >= 1) return "";
        let sum = 0;
        for (const a of own) for (const b of existing) sum += dot(state.vectors.get(a)!, state.vectors.get(b)!);
        const fit = (sum / (own.length * existing.length) - analysis.baseline) / (1 - analysis.baseline);
        if (fit < TAG_COHERENCE_MIN) return "";
      }
      return tag;
    };
    const existing = answer.existing ? cleanTag(answer.existing) : "";
    const preferredExisting = existing && (known.has(existing) || [...known.keys()].some((k) => sameTag(k, existing)))
      ? answer.existing : null;
    const primary = preferredExisting || answer.name;
    const first = valid(primary);
    if (first) return first;
    for (const other of [answer.existing, answer.name, answer.alternative]) {
      const tag = valid(other);
      if (tag) return tag;
    }
    return "";
  }

  private async splitTags(namer: ClusterNamer, candidates: SplitCandidate[]): Promise<{ named: number; failed: boolean; held: Set<string> }> {
    let named = 0;
    let failed = false;
    const held = new Set<string>();
    for (const candidate of candidates) {
      if (this.stopped) break;
      const parent = candidate.tag;
      let records = this.splits();
      let record = records[parent];
      let state = this.snapshot();
      if (!record) {
        const needed = candidate.groups.length;
        const day = new Date().toISOString().slice(0, 10);
        const used = this.vectors.meta("tag-naming-day") === day ? Number(this.vectors.meta("tag-naming-count") || 0) : 0;
        if (used + needed > DAILY_LIMIT || named + needed > PER_RUN) {
          held.add(parent);
          if (used + needed > DAILY_LIMIT) this.poke(60 * 60_000);
          else this.poke(2000);
          continue;
        }
        record = { status: "naming", groups: candidate.groups, answers: candidate.groups.map(() => null), children: [] };
        records[parent] = record;
        this.saveSplits(records);
      }

      let interrupted = false;
      for (let index = 0; index < record.groups.length; index++) {
        if (record.answers[index]) continue;
        if (this.stopped) { interrupted = true; break; }
        state = this.snapshot();
        const current = new Set(splitMembers(state.items, state.pages).get(parent) || []);
        const group = record.groups[index].filter((id) => current.has(id) && state.vectors.has(id));
        if (group.length < 2) {
          record.answers[index] = { name: null };
          records[parent] = record;
          this.saveSplits(records);
          continue;
        }
        const request = this.request(state, group);
        request.existing = request.existing.filter((e) => !sameTag(e.tag, parent));
        request.splitFrom = parent;
        const siblings: string[] = [];
        record.answers.forEach((answer, i) => {
          if (answer) {
            const name = this.splitName(state, parent, answer, record.groups[i], siblings);
            if (name) siblings.push(name);
          }
        });
        request.splitSiblings = siblings;
        if (!this.budget()) {
          interrupted = true;
          this.poke(60 * 60_000);
          break;
        }
        named++;
        try {
          record.answers[index] = await namer(request);
        } catch (error) {
          failed = true;
          interrupted = true;
          record.failures = (record.failures || 0) + 1;
          console.warn("[tags] split naming failed: " + (error instanceof Error ? error.message.slice(0, 120) : "error"));
          if (record.failures >= 3) {
            record.status = "declined";
            interrupted = false;
          }
          records[parent] = record;
          this.saveSplits(records);
          break;
        }
        records[parent] = record;
        this.saveSplits(records);
      }
      if (interrupted) {
        held.add(parent);
        if (failed) {
          // Keep other broad candidates until the retry rather than discarding their members.
          for (const other of candidates) if (other.tag !== parent) {
            const r = this.splits()[other.tag];
            if (!r || r.status === "naming") held.add(other.tag);
          }
          break;
        }
        continue;
      }
      if (record.status === "declined") continue;

      state = this.snapshot();
      if (isForbiddenSuggestion(parent) || state.isSource(parent)) {
        record.status = "declined";
        records[parent] = record;
        this.saveSplits(records);
        continue;
      }
      const chosen: string[] = [];
      const groups: { tag: string; ids: string[] }[] = [];
      record.answers.forEach((answer, i) => {
        const tag = this.splitName(state, parent, answer, record.groups[i], chosen);
        if (tag) {
          chosen.push(tag);
          groups.push({ tag, ids: record.groups[i] });
        }
      });
      if (groups.length < 2) {
        record.status = "declined";
        records[parent] = record;
        this.saveSplits(records);
        continue;
      }

      const known = this.knownTags(state);
      const current = new Set(splitMembers(state.items, state.pages).get(parent) || []);
      const byId = new Map(state.items.map((item) => [item.id, item]));
      const parentPage = state.pages.find((p) => !p.deleted && p.key === parent);
      const feedback = tagFeedback({ ...state, baseline: this.analyze(state).baseline });
      const rejected = (item: SuggestionItem, tag: string) =>
        (item.handledTagSuggestions || []).some((t) => pageKey(t) === tag) ||
        state.pages.some((p) => !p.deleted && p.key === tag && (p.dismissed?.includes(item.id) || p.hidden?.includes(item.id)));
      const changes: Change[] = [];
      const applied: string[] = [];
      const changedItems = new Map<string, SuggestionItem>();

      for (const group of groups) {
        const ids = group.ids.filter((id) => current.has(id) && state.vectors.has(id));
        if (ids.length < 2) continue;
        const center = centroid(ids.map((id) => state.vectors.get(id)!));
        const clusterId = createHash("sha256").update("split:" + parent + ":" + ids.join("\n")).digest("hex").slice(0, 24);
        const existingPage = state.pages.find((p) => p.id === pageId(group.tag));
        let page = clusterPage(state.pages, group.tag, makeCluster(clusterId, ids, state.vectors), Date.now());
        if (!known.has(group.tag)) page = { ...page, suggestedTag: true };
        let count = 0;
        for (const id of ids) {
          const item = byId.get(id);
          if (!item || !liveItem(item)) continue;
          const confirmed = confirmedTags(item);
          const pending = pendingTags(item);
          if (rejected(item, group.tag) || confirmed.has(group.tag)) continue;
          if (parentPage?.dismissed?.includes(id)) continue;
          if (!confirmed.has(parent) && !pending.some((s) => s.tag === parent)) continue;
          // A previous split already refined this note; leave that decision stable.
          if (pending.some((s) => Object.values(records).some((r) => r.status === "done" && r.children.includes(s.tag)))) continue;
          const rest = pending.filter((s) => s.tag !== parent);
          if (rest.length >= MAX_SUGGESTIONS) continue;
          const score = Math.round(dot(state.vectors.get(id)!, center) * 10000) / 10000;
          const penalty = feedback.penalty(id, group.tag);
          if (penalty > 0 && score < EXISTING_TAG_MIN + penalty) continue;
          const next = [{ tag: group.tag, score }, ...rest];
          changes.push(this.change("highlight", id, { id, suggestedTags: item.suggestedTags }, { id, suggestedTags: next }));
          changedItems.set(id, { ...item, suggestedTags: next });
          count++;
        }
        if (count) {
          applied.push(group.tag);
          changes.push(this.change("page", page.id, existingPage, page));
        }
      }

      records = this.splits();
      if (applied.length < 2) {
        records[parent] = { ...record, status: "declined" };
        this.saveSplits(records);
        continue;
      }

      // Retire an empty parent page only if it was never used by the reader.
      if (parentPage?.suggestedTag) {
        const remaining = state.items.map((item) => changedItems.get(item.id) || item);
        const carried = remaining.some((item) => !item.purged && (confirmedTags(item).has(parent) || pendingTags(item).some((s) => s.tag === parent)));
        const content = (parentPage.body || []).some((entry) => entry.t !== "b" || Boolean(entry.text.trim()));
        const linked = state.pages.some((other) => !other.deleted && other.id !== parentPage.id &&
          (other.body || []).some((entry) => entry.t === "b" &&
            [...tagsOf(entry.text), ...linksOf(entry.text)].some((name) => pageKey(name) === parent)));
        if (!carried && !content && !linked && !parentPage.hidden?.length && !parentPage.dismissed?.length) {
          changes.push(this.change("page", parentPage.id, { id: parentPage.id, deleted: parentPage.deleted }, { id: parentPage.id, deleted: true }));
        }
      }
      this.store.apply(changes);
      records[parent] = { ...record, status: "done", children: applied };
      this.saveSplits(records);
    }
    if (this.stopped) for (const candidate of candidates) {
      const r = this.splits()[candidate.tag];
      if (!r || r.status === "naming") held.add(candidate.tag);
    }
    return { named, failed, held };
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
    await this.fillIdeaVectors();
    let state = this.snapshot();
    // Withdraw pending suggestions that are no longer allowed. This is not a reader decision,
    // so the highlight can receive a more specific topic. Confirmed tags are never changed.
    const analysis = this.analyze(state);
    const initialNamer = this.namer || (this.useDefaultNamer && apiKey() ? nameTagCluster : null);
    const candidates = initialNamer && state.vectors.size ? this.splitCandidates(state) : [];
    const pendingSplits = new Set(candidates.map((c) => c.tag));
    if (state.ideaReady && initialNamer) await this.reviewPendingFits(initialNamer, state);
    state = this.snapshot();
    const withdrawn: Change[] = [];
    const withdrawnPairs = this.withdrawnPairs();
    const fits = this.fitMap();
    for (const item of state.items) {
      if (item.deleted || item.purged || !Array.isArray(item.suggestedTags) || !item.suggestedTags.length) continue;
      const kept = item.suggestedTags.filter((s) => {
        if (!s || typeof s.tag !== "string") return true;
        const key = pageKey(s.tag);
        const titleBooks = new Map<string, string>();
        for (const source of state.sources) titleBooks.set(source.title || "", source.title || "");
        const ideaOk = (!state.ideaReady || !fits[key] || fits[key].includes(item.id)) && !(state.ideaReady && this.titleOnly(item, new Map([...state.sources].map((source, i) => [String(i), source.title || ""]))));
        if (!ideaOk) withdrawnPairs.add(item.id + "|" + key);
        return ideaOk && !isForbiddenSuggestion(key) && !state.isSource(key) &&
          (analysis.tags.get(key)?.state !== "broad" || pendingSplits.has(key));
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
      this.vectors.setMeta("tag-idea-withdrawn", JSON.stringify([...withdrawnPairs].slice(-2000)));
      this.store.apply(withdrawn);
      state = this.snapshot();
    }
    if (!state.vectors.size) return;

    const splitResult = initialNamer && pendingSplits.size
      ? await this.splitTags(initialNamer, candidates)
      : { named: 0, failed: false, held: new Set<string>() };
    if (pendingSplits.size) {
      state = this.snapshot();
      const after = this.analyze(state);
      const cleanup: Change[] = [];
      for (const item of state.items) {
        if (!liveItem(item) || !Array.isArray(item.suggestedTags)) continue;
        const kept = item.suggestedTags.filter((s) => {
          if (!s || typeof s.tag !== "string") return true;
          const key = pageKey(s.tag);
          return !pendingSplits.has(key) || splitResult.held.has(key) || after.tags.get(key)?.state !== "broad";
        });
        if (kept.length !== item.suggestedTags.length) {
          cleanup.push(this.change("highlight", item.id, { id: item.id, suggestedTags: item.suggestedTags },
            { id: item.id, suggestedTags: kept.length ? kept : undefined }));
        }
      }
      if (cleanup.length) {
        this.store.apply(cleanup);
        state = this.snapshot();
      }
    }

    const plan = this.plan(state);
    const initial = this.assign(state, plan.assignments);
    if (initial.length) this.store.apply(initial);

    const namer = this.namer || (this.useDefaultNamer && apiKey() ? nameTagCluster : null);
    if (!namer) return;
    let named = splitResult.named;
    let more = false;
    let failed = splitResult.failed;

    for (const cluster of plan.clusters) {
      if (splitResult.failed) break;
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
        const retired = (tag: string) => [...state.splitParents].some((parent) => sameTag(parent, tag));
        if (state.isSource(name) || retired(name)) return true;
        const resolved = resolveExisting(name);
        return Boolean(resolved && (state.isSource(resolved) || retired(resolved)));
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
      const namingFeedback = tagFeedback({ ...state, baseline: current.baseline });
      const namingCenter = centroid(vectorMembers.map((m) => state.vectors.get(m)!));
      const discouraged = usable.filter((m) => {
        const penalty = namingFeedback.penalty(m, chosen);
        return penalty > 0 && dot(state.vectors.get(m)!, namingCenter) < EXISTING_TAG_MIN + penalty;
      });
      if (discouraged.length) {
        // Remember this naming attempt so rejected members do not cause repeated AI calls.
        this.vectors.setMeta("tag-declined-clusters", JSON.stringify([...this.declined(), discouraged].slice(-500)));
        const rejectedIds = new Set(discouraged);
        for (let i = usable.length - 1; i >= 0; i--) if (rejectedIds.has(usable[i])) usable.splice(i, 1);
        if (!usable.length) {
          decline();
          continue;
        }
      }

      const stored = makeCluster(id, vectorMembers, state.vectors);
      let page = clusterPage(state.pages, chosen, stored, Date.now());
      const existingPage = state.pages.find((p) => p.id === pageId(chosen));
      if (!reused) page = { ...page, suggestedTag: true };
      const changes: Change[] = [this.change("page", page.id, existingPage, page)];

      const center = centroid(vectorMembers.map((m) => state.vectors.get(m)!));
      const assignments = new Map<string, SuggestedTag[]>();
      let fitted = usable;
      if (state.ideaReady) {
        const shown = members.slice(0, 8);
        const fitIds = new Set((answer.fits || []).map((index) => shown[index]).filter((id): id is string => Boolean(id)));
        fitted = usable.filter((m) => fitIds.has(m));
        if (!Array.isArray(answer.fits) || fitted.length < 2) {
          decline();
          continue;
        }
        this.rememberFits(chosen, fitted);
      }
      for (const m of fitted) {
        if (page.dismissed?.includes(m)) continue;
        if (!state.vectors.has(m)) continue;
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
      notes: members.slice(0, 8).map((id, index) => {
        const item = byId.get(id)!;
        const comment = [item.note, item.ink?.text, item.voice?.transcript].filter((part) => typeof part === "string" && part.trim()).join(" ").slice(0, 400);
        const quote = String(item.text || item.excerpt || "").slice(0, 400);
        return index + ". comment: " + (comment || "(none)") + " | passage: " + quote;
      }),
      noteIds: members.slice(0, 8),
      existing: existing.map((e) => ({ tag: e.tag, examples: close.has(e.tag) && e.example ? [e.example] : [] })),
      sources: state.sources,
    };
  }
}
