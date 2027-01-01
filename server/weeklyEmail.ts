import type { Hono } from "hono";
import { appendNoteText } from "../shared/noteInk";
import { trackComment } from "../shared/commentIntegration";
import { parseAddress, parseAllowlist, senderAllowed } from "../shared/mail";
import { diffFields, materialize } from "../shared/sync";
import { INBOX_ID, isOneField, type VaultItem } from "../shared/vault";
import {
  looksLikePlotSummary, parseReply, renderConfirmation, renderHelp, renderWeeklyEmail, WEEKLY_SUBJECT,
  type ConfirmResult, type EmailNote, type WeeklyEmailData,
} from "../shared/weeklyEmail";
import { apiKey as geminiKey } from "./gemini";
import { htmlToText, type Mail } from "./mail";
import type { Store } from "./store";

/**
 * Weekly recap email. Once a week (Sunday 09:00 Europe/Paris by default) the notes of the past seven days that carry
 * the reader's own opinion, question or idea are emailed, numbered, in the approved mockup's design. A reply to that
 * email adds comments ("1: …") or moves notes to Recently deleted ("delete 2"). Nothing is ever hard-deleted.
 *
 * Off unless VELLUM_WEEKLY_EMAIL=1. Sending uses the existing AgentMail inbox (VELLUM_AGENTMAIL_API_KEY); replies
 * arrive through the existing signed AgentMail webhook (see server/mail.ts).
 */

const DAY = 86_400_000;
const WEEK = 7 * DAY;

export type WeeklyConfig = {
  enabled: boolean;
  to: string[];
  replyFrom: string[];
  inbox: string;
  apiKey: string;
  day: number;
  hour: number;
  minute: number;
  tz: string;
  name: string;
  revisit: boolean;
  ai: boolean;
};

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

export function weeklyConfig(env = process.env): WeeklyConfig {
  const dayRaw = (env.VELLUM_WEEKLY_EMAIL_DAY || "sun").trim().toLowerCase().slice(0, 3);
  const dayIndex = /^\d$/.test(dayRaw) ? Number(dayRaw) : DAYS.indexOf(dayRaw);
  const time = /^(\d{1,2}):(\d{2})$/.exec((env.VELLUM_WEEKLY_EMAIL_TIME || "09:00").trim());
  const to = parseAllowlist(env.VELLUM_WEEKLY_EMAIL_TO);
  const from = parseAllowlist(env.VELLUM_WEEKLY_EMAIL_FROM);
  const addresses = parseAllowlist(env.VELLUM_MAIL_ADDRESS);
  return {
    enabled: env.VELLUM_WEEKLY_EMAIL === "1",
    to,
    replyFrom: from.length ? from : to,
    inbox: (env.VELLUM_WEEKLY_EMAIL_INBOX || addresses[0] || "").trim(),
    apiKey: (env.VELLUM_AGENTMAIL_API_KEY || "").trim(),
    day: dayIndex >= 0 && dayIndex <= 6 ? dayIndex : 0,
    hour: time ? Math.min(23, Number(time[1])) : 9,
    minute: time ? Math.min(59, Number(time[2])) : 0,
    tz: (env.VELLUM_WEEKLY_EMAIL_TZ || "Europe/Paris").trim(),
    name: (env.VELLUM_WEEKLY_EMAIL_NAME || "Rohit").trim(),
    revisit: env.VELLUM_WEEKLY_EMAIL_REVISIT !== "0",
    ai: env.VELLUM_WEEKLY_EMAIL_AI !== "0",
  };
}

// ---------------------------------------------------------------- time in a zone

type Parts = { y: number; m: number; d: number; hh: number; mm: number; wd: number };
function zoned(ms: number, tz: string): Parts {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "short" }).formatToParts(new Date(ms));
  const get = (t: string) => parts.find((p) => p.type === t)?.value || "";
  return { y: Number(get("year")), m: Number(get("month")), d: Number(get("day")), hh: Number(get("hour")), mm: Number(get("minute")), wd: DAYS.indexOf(get("weekday").toLowerCase()) };
}

/** The UTC instant of a wall-clock time in tz. */
export function zonedTime(y: number, m: number, d: number, hh: number, mm: number, tz: string): number {
  let guess = Date.UTC(y, m - 1, d, hh, mm);
  for (let i = 0; i < 3; i++) {
    const p = zoned(guess, tz);
    const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm);
    const diff = Date.UTC(y, m - 1, d, hh, mm) - asUtc;
    if (!diff) break;
    guess += diff;
  }
  return guess;
}

/** The most recent scheduled send time at or before now, and its key (the local date). */
export function lastScheduled(now: number, cfg: Pick<WeeklyConfig, "day" | "hour" | "minute" | "tz">): { at: number; key: string } {
  const p = zoned(now, cfg.tz);
  for (let back = 0; back < 8; back++) {
    const date = new Date(Date.UTC(p.y, p.m - 1, p.d - back));
    const y = date.getUTCFullYear(), m = date.getUTCMonth() + 1, d = date.getUTCDate();
    if (date.getUTCDay() !== cfg.day) continue;
    const at = zonedTime(y, m, d, cfg.hour, cfg.minute, cfg.tz);
    if (at <= now) return { at, key: y + "-" + String(m).padStart(2, "0") + "-" + String(d).padStart(2, "0") };
  }
  throw new Error("no scheduled time");
}

function dayLabel(ms: number, tz: string, withMonth = true, withYear = false): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: tz, day: "numeric", ...(withMonth ? { month: "short" } : {}), ...(withYear ? { year: "numeric" } : {}) }).format(new Date(ms));
}

export function rangeLabel(from: number, to: number, tz: string): string {
  const a = zoned(from, tz), b = zoned(to, tz);
  const long = (ms: number, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, ...o }).format(new Date(ms));
  if (a.y === b.y && a.m === b.m) return a.d + "–" + long(to, { day: "numeric", month: "long", year: "numeric" });
  if (a.y === b.y) return long(from, { day: "numeric", month: "long" }) + " – " + long(to, { day: "numeric", month: "long", year: "numeric" });
  return long(from, { day: "numeric", month: "long", year: "numeric" }) + " – " + long(to, { day: "numeric", month: "long", year: "numeric" });
  if (a.y === b.y) return dayLabel(from, tz) + " – " + dayLabel(to, tz, true, true);
  return dayLabel(from, tz, true, true) + " – " + dayLabel(to, tz, true, true);
}

// ---------------------------------------------------------------- reading the Vault

type Book = { id: string; title?: string; author?: string; kind?: string };

function records<T>(store: Store, kind: string): T[] {
  const rows = store.db.prepare("SELECT id, f FROM records WHERE kind = ?").all(kind) as { id: string; f: string }[];
  return rows.map((r) => materialize<T>(r.id, JSON.parse(r.f)));
}

export type Candidate = { item: VaultItem; comment: string; book: string; author: string; chapter: string; createdAt: number };

/** What the reader wrote on a note (typed, handwriting or voice already in the comment, or a one-field Inbox note). */
export function ownComment(item: VaultItem): string {
  if (isOneField(item)) return (item.text || "").trim();
  const parts = [(item.note || "").trim()];
  if (item.ink?.text?.trim() && !item.commentIntegration?.ink?.length) parts.push(item.ink.text.trim());
  if (item.voice?.transcript?.trim() && !item.commentIntegration?.voices?.length) parts.push(item.voice.transcript.trim());
  for (const b of item.noteInk || []) if (b.transcribed && b.text?.trim() && !(item.note || "").includes(b.text.trim())) parts.push(b.text.trim());
  return parts.filter(Boolean).join("\n");
}

export function candidates(store: Store): Candidate[] {
  const books = new Map(records<Book & { deleted?: boolean }>(store, "book").map((b) => [b.id, b]));
  const out: Candidate[] = [];
  for (const item of records<VaultItem>(store, "highlight")) {
    if (item.deleted || item.purged || item.mergedInto) continue;
    if (item.kind === "link" || item.kind === "image" || item.kind === "file") {
      if (!(item.note || "").trim()) continue;
    }
    const comment = ownComment(item);
    if (!comment) continue;
    const book = books.get(item.bookId);
    if (book?.deleted) continue;
    const inbox = item.bookId === INBOX_ID;
    out.push({
      item,
      comment,
      book: item.sourceTitle || (inbox ? item.work || item.siteName || "Inbox" : book?.title || "Untitled"),
      author: item.sourceAuthor || (inbox ? "" : book?.author || ""),
      chapter: item.chapterTitle || "",
      createdAt: item.createdAt || 0,
    });
  }
  return out.sort((a, b) => a.createdAt - b.createdAt);
}

// ---------------------------------------------------------------- the filter

export type Classifier = (notes: { id: string; comment: string; passage: string }[]) => Promise<Record<string, "own" | "summary"> | null>;

/** One batched Gemini call for the week. Null when there is no key or the call fails, so the heuristic decides. */
export const geminiClassifier: Classifier = async (notes) => {
  const key = geminiKey();
  if (!key || !notes.length) return null;
  const prompt = "These are notes a reader wrote on passages while reading. For each, decide:\n" +
    '- "summary": the note only explains or retells what is happening in the book, with no opinion, reaction, question or idea of the reader.\n' +
    '- "own": the note has the reader\'s own opinion, reaction, question, connection or idea (even if it also explains the passage).\n' +
    'Answer with JSON only: {"<id>": "own" | "summary", ...}.\n\n' +
    notes.map((n) => JSON.stringify({ id: n.id, passage: n.passage.slice(0, 600), note: n.comment.slice(0, 1200) })).join("\n");
  try {
    const model = (process.env.VELLUM_WEEKLY_EMAIL_MODEL || "gemini-3.5-flash-lite").trim();
    const origin = (process.env.VELLUM_GEMINI_ORIGIN || "https://generativelanguage.googleapis.com").replace(/\/$/, "");
    const res = await fetch(origin + "/v1beta/models/" + encodeURIComponent(model) + ":generateContent", {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: { responseMimeType: "application/json", temperature: 0 } }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    const text = json.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "";
    const parsed = JSON.parse(text.replace(/^\s*\`\`\`(?:json)?| \`\`\`\s*$/g, "")) as Record<string, unknown>;
    const out: Record<string, "own" | "summary"> = {};
    for (const [id, v] of Object.entries(parsed)) if (v === "own" || v === "summary") out[id] = v;
    return out;
  } catch {
    return null;
  }
};

export async function eligible(list: Candidate[], classify: Classifier | null): Promise<{ kept: Candidate[]; left: Candidate[]; how: "ai" | "heuristic" }> {
  const verdicts = classify ? await classify(list.map((c) => ({ id: c.item.id, comment: c.comment, passage: c.item.text || "" }))).catch(() => null) : null;
  const kept: Candidate[] = [], left: Candidate[] = [];
  for (const c of list) {
    const v = verdicts?.[c.item.id];
    const summary = v ? v === "summary" : looksLikePlotSummary(c.comment);
    (summary ? left : kept).push(c);
  }
  return { kept, left, how: verdicts ? "ai" : "heuristic" };
}

// ---------------------------------------------------------------- building one email

const isChapterNote = (item: VaultItem) => /-ch-\d+$/.test(item.id) || /^\s*chapter\s+[\divxlc]+\s*$/i.test(item.text || "");

function chapterLabel(c: Candidate): string {
  const ch = c.chapter.trim();
  if (!ch) return "";
  if (c.book === "Stoner" && /^[IVXLC]+$/.test(ch)) return "Chapter " + ch;
  return ch.split(";")[0].trim();
}

function clip(text: string, max = 420): { text: string; cut: boolean } {
  const t = text.replace(/[ \t]+/g, " ").trim();
  if (t.length <= max || /\n\s*\n/.test(t)) return { text: t, cut: false };
  return { text: t.slice(0, max).replace(/\s+\S*$/, "") + "…", cut: true };
}

function shortAuthor(a: string): string {
  return a === a.toUpperCase() && a.length > 3 ? a.toLowerCase().replace(/\b\w/g, (x) => x.toUpperCase()) : a;
}

export function toEmailNote(c: Candidate, n: number, tz: string, revisit = false): EmailNote {
  const item = c.item;
  const chapterNote = isChapterNote(item);
  const q = clip(item.text || "");
  const comments: EmailNote["comments"] = [];
  const note = (item.note || "").trim();
  const question = /\?\s*$/.test(note.split("\n")[0] || "") || (note.split("\n")[0] || "").includes("?");
  if (isOneField(item)) comments.push({ label: "Your note", text: (item.text || "").trim() });
  else if (note) comments.push({ label: chapterNote ? "Your chapter note" : question && !chapterNote ? "Your question" : "Your comment", text: note });
  if (!isOneField(item)) {
    const extra = ownComment(item).replace(note, "").trim();
    if (extra) comments.push({ label: "Your comment", text: extra });
  }
  const follow = item.thread?.length ? item.thread[item.thread.length - 1].q : undefined;
  const answer = item.thread?.length ? item.thread[item.thread.length - 1].a : item.answer?.text;
  const excerpt = answer ? clip(answer.replace(/\s+/g, " "), 260).text : undefined;
  const prefix = (item.prefix || "").trimEnd();
  const suffix = (item.suffix || "").trimStart();
  return {
    n,
    id: item.id,
    title: c.book,
    meta: [shortAuthor(c.author), chapterLabel(c)].filter(Boolean).join(" · "),
    date: dayLabel(c.createdAt, tz),
    quote: chapterNote ? "" : q.text,
    quoteBefore: Boolean(prefix && !/[.!?”"']$/.test(prefix)),
    quoteAfter: q.cut || Boolean(suffix && !/^[.!?”"',]/.test(suffix)),
    chapterNote,
    comments,
    followUp: follow,
    aiExcerpt: excerpt ? (excerpt.length > 260 ? excerpt : excerpt) : undefined,
    revisit,
  };
}

export type Built = { data: WeeklyEmailData; numbered: { n: number; id: string; revisit?: boolean }[]; leftOut: string[]; how: string };

export async function buildWeekly(store: Store, from: number, to: number, cfg: WeeklyConfig, classify: Classifier | null = cfg.ai ? geminiClassifier : null): Promise<Built | null> {
  ensureWeeklyTables(store);
  const all = candidates(store);
  const week = all.filter((c) => c.createdAt >= from && c.createdAt < to);
  const { kept, left, how } = await eligible(week, classify);
  if (!kept.length) return null;
  let n = 0;
  const notes = kept.map((c) => toEmailNote(c, ++n, cfg.tz));
  let revisit: EmailNote | null = null;
  if (cfg.revisit) {
    const featured = new Set((store.db.prepare("SELECT notes FROM weekly_emails WHERE status = 'sent'").all() as { notes: string }[]).flatMap((r) => (JSON.parse(r.notes) as { id: string; revisit?: boolean }[]).filter((x) => x.revisit).map((x) => x.id)));
    const older = all.filter((c) => c.createdAt < from && c.createdAt >= from - 60 * DAY && !featured.has(c.item.id));
    const ok = (await eligible(older, classify)).kept;
    const pick = ok.length ? ok[Math.floor(ok.length / 2)] : null;
    if (pick) revisit = toEmailNote(pick, ++n, cfg.tz, true);
  }
  const books = new Map<string, number>();
  for (const c of kept) books.set(c.book, (books.get(c.book) || 0) + 1);
  const top = [...books.entries()].sort((a, b) => b[1] - a[1])[0];
  const data: WeeklyEmailData = {
    name: cfg.name,
    range: rangeLabel(from, to, cfg.tz),
    intro: "Hi " + cfg.name + ", here are your opinions, reactions and questions from this week for one more read. Everything stays in your Vault unless you reply to delete it.",
    notes,
    revisit,
    stats: { notes: kept.length, books: books.size, topCount: top[1], topLabel: books.size === 1 ? "notes" : "from " + top[0] },
    preheader: kept.length + (kept.length === 1 ? " thought" : " thoughts") + " from this week" + (revisit ? ", and one older thought worth revisiting." : "."),
  };
  const numbered = [...notes, ...(revisit ? [revisit] : [])].map((x) => ({ n: x.n, id: x.id, ...(x.revisit ? { revisit: true } : {}) }));
  return { data, numbered, leftOut: left.map((c) => c.item.id), how };
}

// ---------------------------------------------------------------- storage

export function ensureWeeklyTables(store: Store) {
  store.db.exec(
    "CREATE TABLE IF NOT EXISTS weekly_emails (week TEXT PRIMARY KEY, status TEXT NOT NULL, at INTEGER NOT NULL, from_ms INTEGER NOT NULL, to_ms INTEGER NOT NULL, notes TEXT NOT NULL DEFAULT '[]', message_id TEXT, thread_id TEXT, inbox TEXT, detail TEXT) WITHOUT ROWID;" +
    "CREATE TABLE IF NOT EXISTS weekly_replies (key TEXT PRIMARY KEY, at INTEGER NOT NULL, week TEXT, outcome TEXT NOT NULL) WITHOUT ROWID;" +
    "CREATE TABLE IF NOT EXISTS weekly_messages (message_id TEXT PRIMARY KEY, week TEXT NOT NULL) WITHOUT ROWID;",
  );
}

type SentRow = { week: string; status: string; notes: string; message_id: string | null; thread_id: string | null; inbox: string | null };

// ---------------------------------------------------------------- sending

export type Outgoing = { to: string[]; subject: string; html: string; text: string; idempotencyKey: string; replyToMessageId?: string; inbox: string };
export type Sender = (mail: Outgoing) => Promise<{ messageId: string; threadId: string }>;

export const agentMailSender = (apiKey: string): Sender => async (mail) => {
  const base = "https://api.agentmail.to/v0/inboxes/" + encodeURIComponent(mail.inbox) + "/messages/";
  const url = mail.replyToMessageId ? base + encodeURIComponent(mail.replyToMessageId) + "/reply" : base + "send";
  const res = await fetch(url, {
    method: "POST",
    headers: { authorization: "Bearer " + apiKey, "content-type": "application/json", "idempotency-key": mail.idempotencyKey },
    body: JSON.stringify({ to: mail.to, subject: mail.subject, html: mail.html, text: mail.text }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error("AgentMail answered " + res.status);
  const json = (await res.json()) as { message_id?: string; thread_id?: string };
  return { messageId: String(json.message_id || ""), threadId: String(json.thread_id || "") };
};

export type WeeklyDeps = { send?: Sender; classify?: Classifier | null; now?: () => number; log?: (line: string) => void };

/**
 * Sends the recap for the week that ends at \`slot\`, unless that week was already sent or skipped.
 * The week row is claimed before sending, so a restart or a second tick cannot send it twice.
 */
export async function sendWeekly(store: Store, slot: { at: number; key: string }, cfg: WeeklyConfig, deps: WeeklyDeps = {}): Promise<"sent" | "skipped" | "already" | "failed" | "not-configured"> {
  ensureWeeklyTables(store);
  const log = deps.log || ((line: string) => console.log(line));
  const existing = store.db.prepare("SELECT status FROM weekly_emails WHERE week = ?").get(slot.key) as { status: string } | undefined;
  if (existing && existing.status !== "failed" && existing.status !== "sending") return "already";
  const send = deps.send || (cfg.apiKey && cfg.inbox && cfg.to.length ? agentMailSender(cfg.apiKey) : null);
  if (!send) return "not-configured";
  const from = slot.at - WEEK;
  const built = await buildWeekly(store, from, slot.at, cfg, deps.classify === undefined ? (cfg.ai ? geminiClassifier : null) : deps.classify);
  const now = deps.now ? deps.now() : Date.now();
  if (!built) {
    store.db.prepare("INSERT INTO weekly_emails (week, status, at, from_ms, to_ms, notes, detail) VALUES (?, 'skipped', ?, ?, ?, '[]', 'no eligible notes') ON CONFLICT (week) DO UPDATE SET status = 'skipped'").run(slot.key, now, from, slot.at);
    log("weekly email: " + slot.key + " skipped, no eligible notes");
    return "skipped";
  }
  // Claim (or re-claim a failed attempt). Only one caller wins a fresh week.
  if (!existing) {
    const claimed = store.db.prepare("INSERT OR IGNORE INTO weekly_emails (week, status, at, from_ms, to_ms, notes) VALUES (?, 'sending', ?, ?, ?, ?)").run(slot.key, now, from, slot.at, JSON.stringify(built.numbered)).changes;
    if (!claimed) return "already";
  } else {
    const claimed = store.db.prepare("UPDATE weekly_emails SET status = 'sending', notes = ? WHERE week = ? AND status IN ('failed', 'sending')").run(JSON.stringify(built.numbered), slot.key).changes;
    if (!claimed) return "already";
  }
  const mail = renderWeeklyEmail(built.data);
  try {
    // The idempotency key makes a retry after a crash return the first send instead of sending again.
    const result = await send({ to: cfg.to, subject: mail.subject, html: mail.html, text: mail.text, idempotencyKey: "vellum-weekly-" + slot.key, inbox: cfg.inbox });
    store.db.prepare("UPDATE weekly_emails SET status = 'sent', message_id = ?, thread_id = ?, inbox = ?, detail = ? WHERE week = ?").run(result.messageId, result.threadId, cfg.inbox, built.how + ", left out " + built.leftOut.length, slot.key);
    if (result.messageId) store.db.prepare("INSERT OR IGNORE INTO weekly_messages (message_id, week) VALUES (?, ?)").run(result.messageId, slot.key);
    log("weekly email: " + slot.key + " sent, " + built.numbered.length + " notes");
    return "sent";
  } catch (error) {
    store.db.prepare("UPDATE weekly_emails SET status = 'failed', detail = ? WHERE week = ?").run(error instanceof Error ? error.message : "send failed", slot.key);
    log("weekly email: " + slot.key + " failed, will retry");
    return "failed";
  }
}

/** Checks every few minutes whether this week's recap is due. */
export function startWeeklyScheduler(store: Store, deps: WeeklyDeps = {}): () => void {
  ensureWeeklyTables(store);
  let running = false;
  const tick = async () => {
    if (running) return;
    const cfg = weeklyConfig();
    if (!cfg.enabled) return;
    running = true;
    try {
      const now = deps.now ? deps.now() : Date.now();
      await sendWeekly(store, lastScheduled(now, cfg), cfg, deps);
    } catch (error) {
      console.log("weekly email: tick failed", error instanceof Error ? error.message : "");
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), 5 * 60_000);
  timer.unref?.();
  setTimeout(() => void tick(), 20_000).unref?.();
  return () => clearInterval(timer);
}

// ---------------------------------------------------------------- replies

export type ReplyOutcome = { handled: boolean; outcome: string };

type AgentMailIds = { messageId: string; inReplyTo: string[]; threadId: string; inbox: string };

function idsOf(event: Record<string, any>): AgentMailIds {
  const m = event.message || {};
  const refs = [m.in_reply_to, ...(Array.isArray(m.references) ? m.references : []), m.headers?.["in-reply-to"], m.headers?.["In-Reply-To"], m.headers?.references, m.headers?.References]
    .flatMap((v) => (typeof v === "string" ? v.split(/\s+/) : []))
    .map((s) => s.trim())
    .filter(Boolean);
  return { messageId: String(m.message_id || ""), inReplyTo: refs, threadId: String(m.thread_id || ""), inbox: String(m.inbox_id || "") };
}

function findWeek(store: Store, ids: AgentMailIds, subject: string): { row: SentRow | null; looksWeekly: boolean } {
  const byMsg = store.db.prepare("SELECT week FROM weekly_messages WHERE message_id = ?");
  for (const ref of ids.inReplyTo) {
    const hit = byMsg.get(ref) as { week: string } | undefined;
    if (hit) return { row: store.db.prepare("SELECT * FROM weekly_emails WHERE week = ?").get(hit.week) as SentRow, looksWeekly: true };
  }
  if (ids.threadId) {
    const hit = store.db.prepare("SELECT * FROM weekly_emails WHERE thread_id = ? AND status = 'sent'").get(ids.threadId) as SentRow | undefined;
    if (hit) return { row: hit, looksWeekly: true };
  }
  const looksWeekly = /^\s*(re|aw|sv)\s*:/i.test(subject) && subject.toLowerCase().includes(WEEKLY_SUBJECT.toLowerCase());
  return { row: null, looksWeekly };
}

function snippetOf(item: VaultItem | undefined): string {
  const t = (item?.text || item?.note || "").replace(/\s+/g, " ").trim();
  return t.length > 60 ? t.slice(0, 60).replace(/\s+\S*$/, "") + "…" : t;
}

/** Applies a reply to the numbered notes of the email it answers. */
export async function handleWeeklyReply(store: Store, event: Record<string, any>, mail: Mail, deps: WeeklyDeps = {}): Promise<ReplyOutcome> {
  ensureWeeklyTables(store);
  const cfg = weeklyConfig();
  const subject = mail.subject || "";
  const ids = idsOf(event);
  const found = findWeek(store, ids, subject);
  if (!found.row && !found.looksWeekly) return { handled: false, outcome: "not-weekly" };
  // Only Rohit's own address. Anyone else is ignored without an answer.
  if (!senderAllowed(mail.from, cfg.replyFrom)) return { handled: true, outcome: "wrong-sender" };
  const key = mail.key;
  const seen = store.db.prepare("INSERT OR IGNORE INTO weekly_replies (key, at, week, outcome) VALUES (?, ?, ?, 'processing')").run(key, Date.now(), found.row?.week || null).changes;
  if (!seen) return { handled: true, outcome: "duplicate" };

  const send = deps.send || (cfg.apiKey ? agentMailSender(cfg.apiKey) : null);
  const reply = async (content: { subject: string; html: string; text: string }, tag: string) => {
    if (!send || !ids.messageId) return;
    const to = parseAddress(mail.from)?.email;
    if (!to) return;
    try {
      const sent = await send({ to: [to], subject: content.subject, html: content.html, text: content.text, idempotencyKey: "vellum-weekly-reply-" + key.replace(/[^A-Za-z0-9._~-]/g, "-").slice(0, 200), replyToMessageId: ids.messageId, inbox: ids.inbox || cfg.inbox });
      if (sent.messageId && found.row) store.db.prepare("INSERT OR IGNORE INTO weekly_messages (message_id, week) VALUES (?, ?)").run(sent.messageId, found.row.week);
    } catch {
      console.log("weekly email: confirmation " + tag + " could not be sent");
    }
  };
  const finish = (outcome: string) => {
    store.db.prepare("UPDATE weekly_replies SET outcome = ? WHERE key = ?").run(outcome, key);
    return { handled: true, outcome };
  };

  if (!found.row) {
    await reply(renderHelp("unmatched", 0, cfg.name), "unmatched");
    return finish("unmatched");
  }
  const numbered = JSON.parse(found.row.notes) as { n: number; id: string }[];
  const text = mail.text?.trim() ? mail.text : htmlToText(mail.html || "");
  const parsed = parseReply(text, numbered.length);
  if (!parsed.ok) {
    await reply(renderHelp(parsed.reason, numbered.length, cfg.name), "help");
    return finish("unparsed:" + parsed.reason);
  }

  const get = store.db.prepare("SELECT f FROM records WHERE kind = 'highlight' AND id = ?");
  const load = (id: string) => {
    const r = get.get(id) as { f: string } | undefined;
    return r ? materialize<VaultItem>(id, JSON.parse(r.f)) : undefined;
  };
  const results: ConfirmResult[] = [];
  const now = Date.now();
  // Deletes first, then comments, in the order written.
  const ordered = [...parsed.commands.filter((c) => c.kind === "delete"), ...parsed.commands.filter((c) => c.kind === "comment")];
  for (const cmd of ordered) {
    const target = numbered.find((x) => x.n === cmd.n)!;
    const item = load(target.id);
    const title = item?.sourceTitle || "";
    if (!item || item.purged) {
      results.push({ n: cmd.n, kind: "unchanged", title, snippet: "", detail: "This note is no longer in your Vault." });
      continue;
    }
    if (cmd.kind === "delete") {
      if (item.deleted) {
        results.push({ n: cmd.n, kind: "unchanged", title, snippet: snippetOf(item), detail: "Already in Recently deleted." });
        continue;
      }
      const next = { ...item, deleted: true, deletedAt: now };
      store.apply([{ kind: "highlight", id: item.id, f: diffFields(item as never, next as never, now) }], now);
      results.push({ n: cmd.n, kind: "delete", title, snippet: snippetOf(item) });
    } else {
      if (item.deleted) {
        results.push({ n: cmd.n, kind: "unchanged", title, snippet: snippetOf(item), detail: "This note is in Recently deleted, so the comment was not added." });
        continue;
      }
      let next: VaultItem;
      if (isOneField(item)) next = { ...item, text: appendNoteText(item.text, cmd.text), updatedAt: now };
      else {
        const before = item;
        const appended = { ...item, note: appendNoteText(item.note, cmd.text), updatedAt: now };
        next = trackComment(before, appended, now);
      }
      store.apply([{ kind: "highlight", id: item.id, f: diffFields(item as never, next as never, now) }], now);
      const had = Boolean((isOneField(item) ? "" : item.note || "").trim() || item.answer?.text);
      results.push({ n: cmd.n, kind: "comment", title, snippet: snippetOf(item), text: cmd.text, detail: had ? "Your earlier note" + (item.answer?.text ? " and the AI answer are" : " is") + " still there." : "Added to this note." });
    }
  }
  await reply(renderConfirmation(results, cfg.name), "confirm");
  return finish("applied");
}

/** Status for the logged-in owner: whether the weekly email is on and what is missing. Never shows secrets. */
export function mountWeekly(app: Hono, store: Store | null) {
  if (!store) return;
  app.get("/api/weekly-email/status", (c) => {
    const cfg = weeklyConfig();
    ensureWeeklyTables(store);
    const last = store.db.prepare("SELECT week, status, at FROM weekly_emails ORDER BY at DESC LIMIT 1").get() as { week: string; status: string; at: number } | undefined;
    const missing = [cfg.to.length ? "" : "VELLUM_WEEKLY_EMAIL_TO", cfg.apiKey ? "" : "VELLUM_AGENTMAIL_API_KEY", cfg.inbox ? "" : "VELLUM_MAIL_ADDRESS"].filter(Boolean);
    return c.json({ enabled: cfg.enabled, missing, schedule: { day: DAYS[cfg.day], time: String(cfg.hour).padStart(2, "0") + ":" + String(cfg.minute).padStart(2, "0"), tz: cfg.tz }, last: last || null }, 200, { "cache-control": "no-store" });
  });
}
