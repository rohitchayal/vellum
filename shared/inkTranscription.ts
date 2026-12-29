import type { Ink } from "./ink";

export type InkTranscriptionState = "pending" | "done" | "failed";
/** Conversion status of page or margin handwriting. Kept separately so the stored ink never changes. */
export type MarginTranscription = {
  ink: string;
  state: InkTranscriptionState;
  clusters: { sig: string; state: InkTranscriptionState }[];
};

export function inkFingerprint(ink: Pick<Ink, "strokes">): string {
  const text = ink.strokes.join(",");
  let a = 2166136261, b = 5381;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 16777619);
    b = Math.imul(b, 33) ^ c;
  }
  return ink.strokes.length + ":" + (a >>> 0).toString(36) + ":" + (b >>> 0).toString(36);
}

export function combineTranscription(states: InkTranscriptionState[]): InkTranscriptionState {
  if (states.includes("failed")) return "failed";
  if (!states.length || states.includes("pending")) return "pending";
  return "done";
}

export function makeMarginTranscription(ink: Ink, clusters: MarginTranscription["clusters"]): MarginTranscription {
  return { ink: inkFingerprint(ink), state: combineTranscription(clusters.map((c) => c.state)), clusters };
}

export function localMarginTranscription(
  item: { id: string; ink?: Ink },
  converted: { marks?: Record<string, string>; ocr?: Record<string, string> } | undefined,
  queued: { highlightId: string; clusterSig: string }[],
): MarginTranscription | undefined {
  if (!item.ink) return undefined;
  const pending = queued.filter((j) => j.highlightId === item.id);
  const mark = converted?.marks?.[item.id];
  let keys: string[] = [];
  if (mark?.startsWith("m:")) keys = mark.slice(2).split(",").filter(Boolean);
  else if (mark) {
    const at = mark.lastIndexOf("|h:");
    if (at >= 0) keys = mark.slice(at + 3).split(",").filter(Boolean);
  }
  if (!keys.length) {
    if (pending.length) return makeMarginTranscription(item.ink, pending.map((j) => ({ sig: j.clusterSig, state: "pending" })));
    return undefined;
  }
  const done = new Set<string>(), failed = new Set<string>();
  const split = (sig: string) => sig.split(/[|,]/).filter(Boolean);
  for (const [sig, text] of Object.entries(converted?.ocr || {})) {
    for (const key of split(sig)) (text.trim() ? done : failed).add(key);
  }
  const waiting = new Set(pending.flatMap((j) => split(j.clusterSig)));
  let state: InkTranscriptionState;
  if (pending.length) state = "pending";
  else if (keys.every((k) => done.has(k) && !waiting.has(k))) state = "done";
  else if (keys.some((k) => failed.has(k) && !done.has(k))) state = "failed";
  else state = "pending";
  const sig = [...keys].sort().join("|");
  return makeMarginTranscription(item.ink, [{ sig, state }]);
}

type Item = { id: string; ink?: Ink; note?: string; source?: string; marginTranscription?: MarginTranscription };

/** Whether existing page handwriting is already represented by typed text. */
export function legacyInkConverted(item: Item, local?: MarginTranscription): boolean {
  const ink = item.ink;
  if (!ink) return false;
  if (ink.text?.trim()) return true;
  const saved = item.marginTranscription;
  if (saved && saved.ink === inkFingerprint(ink)) return saved.state === "done";
  if (local && local.ink === inkFingerprint(ink)) return local.state === "done";
  // Older margin notes synced to another device only carry the resulting comment.
  // Handwriting with no known conversion stays visible outside the iPhone.
  if (!saved && (item.source === "margin" || item.id.startsWith("mhl-"))) {
    const comment = (item.note || "").replace(/(^|\s)#[^\s]+/g, "$1").trim();
    return Boolean(comment);
  }
  return false;
}
