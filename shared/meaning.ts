/**
 * Search by meaning: what gets embedded, how a vector travels, and which matches count.
 * Shared by the server (which makes the vectors) and the browser (which ranks them locally).
 */
import { INBOX_ID } from "./vault";

/** Gemini's current embedding model (stable since April 2026). Override with VELLUM_EMBED_MODEL on the server. */
export const EMBED_MODEL = "gemini-embedding-2";
/** 768 of its flexible 128-3072 dimensions: Google's recommended size, normalised by the API. */
export const EMBED_DIMS = 768;

type Writing = {
  bookId?: string;
  text?: string;
  note?: string;
  excerpt?: string;
  title?: string;
  ink?: { text?: string };
  voice?: { transcript?: string };
  image?: unknown;
  deleted?: boolean;
  purged?: boolean;
};

/** What a note says, in the reader's words: the passage or body, the comment, handwriting text, a voice transcript. */
export function meaningBody(item: Writing): string {
  const parts = [item.text, item.note, item.excerpt, item.ink?.text, item.voice?.transcript]
    .map((part) => (typeof part === "string" ? part.replace(/\s+/g, " ").trim() : ""))
    .filter(Boolean);
  const seen = new Set<string>();
  const unique = parts.filter((part) => (seen.has(part) ? false : (seen.add(part), true)));
  return unique.join("\n\n").slice(0, 6000);
}

/** The document form Google documents for retrieval: `title: … | text: …`. Empty when the note has no words. */
export function documentText(item: Writing, sourceTitle = ""): string {
  if (item.deleted || item.purged) return "";
  const body = meaningBody(item);
  if (!body) return "";
  const title = item.bookId === INBOX_ID ? "" : sourceTitle.replace(/\s+/g, " ").trim().slice(0, 160);
  return `title: ${title || "none"} | text: ${body}`;
}

/** The query form: `task: search result | query: …`. */
export function queryText(query: string): string {
  return `task: search result | query: ${normalizeQuery(query)}`;
}

export function normalizeQuery(query: string): string {
  return query.replace(/\s+/g, " ").trim().slice(0, 200);
}

/** A query worth a network call: some letters, not a quoted source name, not a lone letter or two. */
export function worthEmbedding(query: string): boolean {
  const q = normalizeQuery(query);
  if (q.length < 3 || /^["“]/.test(q)) return false;
  return /\p{L}{3,}/u.test(q);
}

// ---- vectors on the wire and on disk: 4-byte float scale, then one signed byte per dimension ----

export function normalize(values: ArrayLike<number>): Float32Array {
  const out = new Float32Array(values.length);
  let sum = 0;
  for (let i = 0; i < values.length; i++) sum += values[i] * values[i];
  const norm = Math.sqrt(sum) || 1;
  for (let i = 0; i < values.length; i++) out[i] = values[i] / norm;
  return out;
}

export function quantize(values: ArrayLike<number>): Uint8Array {
  const unit = normalize(values);
  let peak = 0;
  for (let i = 0; i < unit.length; i++) peak = Math.max(peak, Math.abs(unit[i]));
  const scale = peak / 127 || 1;
  const out = new Uint8Array(4 + unit.length);
  new DataView(out.buffer).setFloat32(0, scale, true);
  const bytes = new Int8Array(out.buffer, 4, unit.length);
  for (let i = 0; i < unit.length; i++) bytes[i] = Math.round(unit[i] / scale);
  return out;
}

export function toBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

export function fromBase64(text: string): Uint8Array {
  if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(text, "base64"));
  const raw = atob(text);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** A float32 vector, base64, little-endian (the query vector, sent unquantised). */
export function floatsToBase64(values: Float32Array): string {
  return toBase64(new Uint8Array(values.buffer, values.byteOffset, values.byteLength));
}
export function floatsFromBase64(text: string): Float32Array {
  const bytes = fromBase64(text);
  return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

// ---- ranking ----

/** An in-memory matrix of quantised vectors: ids, one int8 row each, one scale each. */
export class VectorMatrix {
  readonly ids: string[] = [];
  private rows: Int8Array;
  private scales: Float32Array;
  readonly dims: number;

  constructor(dims: number, blobs: { id: string; blob: Uint8Array }[]) {
    this.dims = dims;
    this.rows = new Int8Array(blobs.length * dims);
    this.scales = new Float32Array(blobs.length);
    let at = 0;
    for (const { id, blob } of blobs) {
      if (blob.byteLength !== 4 + dims) continue;
      this.scales[at] = new DataView(blob.buffer, blob.byteOffset, 4).getFloat32(0, true);
      this.rows.set(new Int8Array(blob.buffer, blob.byteOffset + 4, dims), at * dims);
      this.ids.push(id);
      at++;
    }
  }

  get size(): number {
    return this.ids.length;
  }

  /** Cosine similarity of the (unit) query with every stored vector that `allow` accepts. */
  scores(query: Float32Array, allow?: (id: string) => boolean): { id: string; score: number }[] {
    const d = this.dims;
    const out: { id: string; score: number }[] = [];
    for (let i = 0; i < this.ids.length; i++) {
      if (allow && !allow(this.ids[i])) continue;
      let sum = 0;
      const base = i * d;
      for (let j = 0; j < d; j++) sum += query[j] * this.rows[base + j];
      out.push({ id: this.ids[i], score: sum * this.scales[i] });
    }
    return out;
  }
}

/** Unrelated notes sit around 0.55-0.62 with this model and good matches at 0.70-0.85, so the bar is
 *  relative to the pack: well above the median, never under the floor, and close to the best match. */
export const MEANING_FLOOR = 0.65;
export const MEANING_ABOVE_MEDIAN = 0.1;
export const MEANING_BEST_WITHIN = 0.15;
export const MEANING_MAX = 12;

export function pickMeaning(scores: { id: string; score: number }[], max = MEANING_MAX): { id: string; score: number }[] {
  if (!scores.length) return [];
  const sorted = [...scores].sort((a, b) => b.score - a.score);
  const median = sorted[Math.floor(sorted.length / 2)].score;
  const bar = Math.max(MEANING_FLOOR, median + MEANING_ABOVE_MEDIAN, sorted[0].score - MEANING_BEST_WITHIN);
  return sorted.filter((row) => row.score >= bar).slice(0, max);
}
