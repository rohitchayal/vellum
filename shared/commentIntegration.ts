import { isOneField, type VaultItem } from "./vault";
import { appendNoteText } from "./noteInk";

export type CommentIntegration = {
  /** Recordings whose transcript is now editable text in the comment. Originals remain on the item. */
  voices?: string[];
  /** Earlier page handwriting whose text is now editable text in the comment. */
  ink?: string[];
};
export type TimedComment = { text: string; at?: number };

const norm = (s: string) => s.replace(/\s+/g, " ").trim();
const plain = (s: string) => s.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, name: string, label?: string) => label || name);
const voiceKey = (item: VaultItem) => item.voice ? item.voice.audio || String(item.voice.at) : "";
const inkKey = (item: VaultItem) => item.ink ? (item.ink.createdAt || 0) + ":" + (item.ink.text || "").trim() : "";

export function voiceInComment(item: { voice?: { audio: string; at: number }; commentIntegration?: CommentIntegration } | null | undefined): boolean {
  if (!item?.voice) return false;
  return Boolean(item.commentIntegration?.voices?.includes(item.voice.audio || String(item.voice.at)));
}

export function inkInComment(item: VaultItem | null | undefined): boolean {
  return Boolean(item?.ink?.text?.trim() && item.commentIntegration?.ink?.includes(inkKey(item)));
}

export function canIntegrateComment(item: VaultItem): boolean {
  return !item.deleted && !item.purged && item.bookId !== "inbox" && item.kind !== "voice";
}

function findLines(lines: string[], text: string, start = 0, used?: Set<number>): { start: number; end: number } | null {
  const target = norm(text);
  if (!target) return null;
  for (let i = start; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    let candidate = "";
    for (let j = i; j < lines.length; j++) {
      candidate = norm(candidate + " " + lines[j]);
      if (candidate === target || plain(candidate) === plain(target)) {
        let free = true;
        for (let k = i; k <= j; k++) if (used?.has(k)) free = false;
        if (free) return { start: i, end: j };
      }
      if (candidate.length > target.length + 200 || (!target.startsWith(candidate) && !plain(target).startsWith(plain(candidate)))) break;
    }
  }
  return null;
}

/** Reconstruct when each existing line was written, as far as the stored handwriting and sync time allow. */
export function commentTimeline(item: VaultItem): TimedComment[] {
  const lines = (item.note || "").split("\n");
  const out: TimedComment[] = lines.map((text) => ({ text }));
  const used = new Set<number>();

  if (item.commentTimeline?.length) {
    // The tracked timeline describes the same lines. Use it only when it still matches.
    const tracked = item.commentTimeline;
    if (tracked.length === lines.length && tracked.every((line, i) => line.text === lines[i])) {
      tracked.forEach((line, i) => { if (line.at !== undefined) { out[i].at = line.at; used.add(i); } });
      return out;
    }
  }

  const sources: { text: string; at: number; found?: { start: number; end: number } }[] = [];
  if (item.ink?.text?.trim()) sources.push({ text: item.ink.text, at: item.ink.createdAt });
  for (const b of [...(item.noteInk || [])].sort((a, b) => a.createdAt - b.createdAt)) {
    if (b.transcribed && b.text?.trim()) sources.push({ text: b.text, at: b.createdAt });
  }

  let cursor = 0;
  for (const source of sources) {
    const found = findLines(lines, source.text, cursor, used) || findLines(lines, source.text, 0, used);
    if (found) {
      source.found = found;
      for (let i = found.start; i <= found.end; i++) { out[i].at = source.at; used.add(i); }
      cursor = Math.max(cursor, found.end + 1);
    }
  }

  // Readers often correct recognised handwriting. Between matching entries, map unmatched
  // handwriting to the lines that replaced it.
  const anchors = sources.map((s, i) => ({ s, i })).filter(({ s }) => s.found);
  const ordered = anchors.every((a, i) => i === 0 || a.s.found!.start > anchors[i - 1].s.found!.end);
  if (ordered) {
    const boundaries = [
      { source: -1, lineStart: -1, lineEnd: -1 },
      ...anchors.map(({ s, i }) => ({ source: i, lineStart: s.found!.start, lineEnd: s.found!.end })),
      { source: sources.length, lineStart: lines.length, lineEnd: lines.length },
    ];
    for (let b = 0; b + 1 < boundaries.length; b++) {
      const left = boundaries[b], right = boundaries[b + 1];
      const missing = sources.slice(left.source + 1, right.source);
      if (!missing.length) continue;
      const free: number[] = [];
      for (let i = left.lineEnd + 1; i < right.lineStart; i++) if (lines[i].trim() && !used.has(i)) free.push(i);
      if (!free.length) continue;
      const inferred: number[] = missing.flatMap((s) => s.text.trim().split("\n").map(() => s.at));
      let chosen: number[] = [];
      if (free.length === inferred.length) chosen = free;
      else if (free.length > inferred.length && anchors.length) {
        // Extra lines at the beginning are earlier writing; extra lines at the end are later.
        if (b === 0) chosen = free.slice(free.length - inferred.length);
        else chosen = free.slice(0, inferred.length);
      }
      chosen.forEach((line, i) => { out[line].at = inferred[i]; used.add(line); });
    }
  }

  // Previously recorded voice transcripts are anchors too.
  for (const audio of item.commentIntegration?.voices || []) {
    const saved = item.commentIntegration?.voices?.length ? item.voice : undefined;
    if (saved && (saved.audio || String(saved.at)) === audio && saved.transcript.trim()) {
      const found = findLines(lines, saved.transcript, 0, used);
      if (found) for (let i = found.start; i <= found.end; i++) { out[i].at = saved.at; used.add(i); }
    }
  }

  return out;
}

function contains(comment: string, text: string): boolean {
  const lines = comment.split("\n");
  return Boolean(findLines(lines, text));
}

function insert(item: VaultItem, text: string, at: number, noteAt?: number): VaultItem {
  const comment = item.note || "";
  if (!comment.trim()) return { ...item, note: text, commentTimeline: text.split("\n").map((line) => ({ text: line, at })) };
  if (contains(comment, text)) return item;
  const lines = commentTimeline(item);
  const known = lines.some((line) => Boolean(line.text.trim()) && line.at !== undefined);
  // Without per-line history, an unknown line following a later entry was itself written later.
  let index = -1;
  let previous: number | undefined;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.text.trim()) continue;
    let time = line.at;
    if (time === undefined) {
      if (noteAt !== undefined && noteAt <= at) time = noteAt;
      else if (previous !== undefined && previous > at) time = previous;
      else if (!known && noteAt !== undefined) time = noteAt;
    }
    if (time !== undefined && time > at) { index = i; break; }
    if (time !== undefined) previous = time;
  }
  if (index < 0) {
    const kept = [...lines];
    while (kept.length && !kept[kept.length - 1].text.trim()) kept.pop();
    index = kept.length;
    lines.splice(index, lines.length - index);
  }
  // Keep trailing empty lines at the end of the textarea out of the middle.
  if (index > 0 && index < lines.length) {
    while (index > 0 && !lines[index - 1].text.trim()) index--;
  }
  lines.splice(index, 0, ...text.split("\n").map((line) => ({ text: line, at })));
  return { ...item, note: lines.map((l) => l.text).join("\n"), commentTimeline: lines };
}

/** Match whole words so a short transcription isn't mistaken for part of a different word. */
function containsInkText(comment: string, text: string): boolean {
  const c = norm(comment), t = norm(text);
  if (!t) return true;
  const word = (ch: string | undefined) => Boolean(ch && /[\p{L}\p{N}_]/u.test(ch));
  for (let i = c.indexOf(t); i >= 0; i = c.indexOf(t, i + 1)) {
    if ((!word(t[0]) || !word(c[i - 1])) && (!word(t[t.length - 1]) || !word(c[i + t.length]))) return true;
  }
  return contains(comment, text);
}

/** Move only the older handwriting transcription into the card's comment, once. */
export function integrateLegacyInk<T extends VaultItem>(item: T, noteAt?: number): T | null {
  if (item.deleted || item.purged || !item.ink?.text?.trim() || inkInComment(item)) return null;
  if (canIntegrateComment(item)) {
    const voice = item.voice;
    const next = integrateComment({ ...item, voice: undefined }, noteAt);
    if (!next) return null;
    if (voice !== undefined) return { ...next, voice };
    const out = { ...next };
    delete out.voice;
    return out as T;
  }
  const text = item.ink.text.trim();
  const one = isOneField(item);
  const comment = (one ? item.text : item.note) || "";
  const merged = containsInkText(comment, text) ? comment : appendNoteText(comment, text);
  return {
    ...item,
    ...(one ? { text: merged } : { note: merged }),
    commentIntegration: { ...(item.commentIntegration || {}), ink: [...(item.commentIntegration?.ink || []), inkKey(item)] },
  };
}

/** Copy separately stored transcripts into the comment once. Audio and handwriting are never changed. */
export function integrateComment<T extends VaultItem>(item: T, noteAt?: number): T | null {
  if (!canIntegrateComment(item)) return null;
  const additions: { kind: "voice" | "ink"; key: string; text: string; at: number }[] = [];
  const voice = item.voice;
  if (voice?.transcript?.trim() && !voiceInComment(item)) {
    additions.push({ kind: "voice", key: voiceKey(item), text: voice.transcript.trim(), at: voice.at || item.createdAt });
  }
  if (item.ink?.text?.trim() && !inkInComment(item)) {
    additions.push({ kind: "ink", key: inkKey(item), text: item.ink.text.trim(), at: item.ink.createdAt || item.createdAt });
  }
  if (!additions.length) return null;
  additions.sort((a, b) => a.at - b.at);
  let next: VaultItem = item;
  const marker: CommentIntegration = {
    ...(item.commentIntegration || {}),
  };
  for (const add of additions) {
    if (add.kind === "ink") marker.ink = [...(marker.ink || []), add.key];
    else marker.voices = [...(marker.voices || []), add.key];

    const comment = next.note || "";
    const duplicate = add.kind === "ink"
      ? containsInkText(comment, add.text)
      : contains(comment, add.text);
    if (!duplicate) {
      if (comment.trim()) {
        // Freeze the inferred times before inserting.
        const timeline = commentTimeline(next);
        next = { ...next, commentTimeline: timeline };
      }
      next = insert(next, add.text, add.at, noteAt);
    }
    next = { ...next, commentIntegration: { ...marker } };
  }
  return next as T;
}

/** Keep line times while a recording or other separately stored transcript may still arrive. */
export function trackComment(before: VaultItem | undefined, after: VaultItem, now: number): VaultItem {
  if (!canIntegrateComment(after)) return after;
  if (!before) {
    if (after.voice && !after.voice.transcript?.trim() && after.note) {
      return { ...after, commentTimeline: after.note.split("\n").map((text) => ({ text, at: now })) };
    }
    return after;
  }
  const pendingVoice = Boolean(after.voice && !voiceInComment(after));
  if (!pendingVoice && !before.commentTimeline?.length) return after;
  if ((before.note || "") === (after.note || "")) {
    // A recording started: remember the comment that already existed before it.
    if (pendingVoice && !before.voice && after.note) {
      return { ...after, commentTimeline: commentTimeline(after).map((line) => ({
        text: line.text,
        at: line.at ?? Math.min(now - 1, (after.voice!.at || now) - 1),
      })) };
    }
    return after;
  }
  // Integration itself supplies the timeline for its result.
  if (after.commentTimeline && after.commentTimeline !== before.commentTimeline) return after;
  const old = commentTimeline(before);
  const lines = (after.note || "").split("\n");
  const result: TimedComment[] = lines.map((text) => ({ text }));
  let p = 0;
  while (p < old.length && p < lines.length && old[p].text === lines[p]) { result[p].at = old[p].at; p++; }
  let s = 0;
  while (s < old.length - p && s < lines.length - p && old[old.length - 1 - s].text === lines[lines.length - 1 - s]) {
    result[lines.length - 1 - s].at = old[old.length - 1 - s].at;
    s++;
  }
  for (let i = p; i < lines.length - s; i++) {
    const line = lines[i];
    // Appending words to the end of an existing line keeps the time that line began.
    const previous = old[i];
    if (i < old.length - s && previous?.text.trim() && line.startsWith(previous.text) && previous.at !== undefined) result[i].at = previous.at;
    else if (line.trim()) result[i].at = now;
  }
  return { ...after, commentTimeline: result };
}

/** Keep a recording's transcript when its audio is removed from the Vault. */
export function integrateDeletedVoice<T extends VaultItem>(item: T, transcript: string, audio: string, at: number): T {
  const text = transcript.trim();
  if (!text) return item;
  const marker = voiceKey(item) || audio;
  if (item.commentIntegration?.voices?.includes(marker)) return item;
  const commentIntegration = {
    ...(item.commentIntegration || {}),
    voices: [...(item.commentIntegration?.voices || []), marker],
  };
  if (canIntegrateComment(item)) {
    const next = containsInkText(item.note || "", text) ? item : insert(item, text, at || item.createdAt);
    return { ...next, commentIntegration } as T;
  }
  const one = isOneField(item) || item.kind === "voice";
  const current = (one ? item.text : item.note) || "";
  const merged = containsInkText(current, text) ? current : appendNoteText(current, text);
  return { ...item, ...(one ? { text: merged } : { note: merged }), commentIntegration };
}

/** Preserve transcripts already integrated into a card when an older copy of that card is saved. */
export function preserveIntegratedComments<T extends VaultItem>(before: T, incoming: T, row: T): T {
  if (!before.commentIntegration) return row;
  const out = { ...row };
  const seen = incoming.commentIntegration;
  const legacyField = (item: VaultItem): "text" | "note" => isOneField(item) ? "text" : "note";
  const voiceField = (item: VaultItem): "text" | "note" => isOneField(item) || item.kind === "voice" ? "text" : "note";
  const preserve = (field: "text" | "note", text: string | undefined, at: number) => {
    const clean = (text || "").trim();
    if (!clean) return;
    const current = out[field] || "";
    if (containsInkText(current, clean)) return;
    if (field === "note" && canIntegrateComment(before)) {
      Object.assign(out, insert(out, clean, at));
    } else out[field] = appendNoteText(current, clean);
  };

  if (before.ink?.text?.trim() && inkInComment(before) && !seen?.ink?.includes(inkKey(before))) {
    preserve(legacyField(before), before.ink.text, before.ink.createdAt || before.createdAt);
  }
  if (before.voice?.transcript.trim() && voiceInComment(before) && !seen?.voices?.includes(voiceKey(before))) {
    preserve(voiceField(before), before.voice.transcript, before.voice.at || before.createdAt);
  }
  const known = new Set((incoming.inkDeleted?.removals || []).map((r) => r.id));
  for (const removal of before.inkDeleted?.removals || []) {
    if (!removal.movedText) continue;
    const key = removal.voice || "";
    if (removal.voice) {
      if (seen?.voices?.includes(key) || known.has(removal.id)) continue;
      preserve(voiceField(before), removal.movedText, before.createdAt);
    } else if (removal.legacy) {
      if (known.has(removal.id)) continue;
      preserve(legacyField(before), removal.movedText, before.createdAt);
    }
  }
  return out;
}
