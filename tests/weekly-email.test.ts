import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { looksLikePlotSummary, parseReply, renderWeeklyEmail } from "../shared/weeklyEmail";
import { buildWeekly, handleWeeklyReply, lastScheduled, sendWeekly, weeklyConfig, type Outgoing } from "../server/weeklyEmail";
import { Store } from "../server/store";
import type { Mail } from "../server/mail";

const dirs: string[] = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

function fresh() {
  const dir = mkdtempSync(join(tmpdir(), "vellum-weekly-"));
  dirs.push(dir);
  return new Store(dir);
}
function put(store: Store, id: string, fields: Record<string, unknown>, kind = "highlight") {
  const f: Record<string, [unknown, number]> = {};
  for (const [k, v] of Object.entries(fields)) f[k] = [v, 1];
  store.apply([{ kind: kind as never, id, f }]);
}
const item = (store: Store, id: string) => {
  const r = store.db.prepare("SELECT f FROM records WHERE kind = 'highlight' AND id = ?").get(id) as { f: string };
  return Object.fromEntries(Object.entries(JSON.parse(r.f) as Record<string, [unknown, number]>).map(([k, [v]]) => [k, v])) as Record<string, any>;
};

const QUOTED = "\n\nOn Sun, 3 Jan 2027 at 09:00, Vellum <weekly@example.com> wrote:\n> 1: quoted comment\n> delete 3\n> Each note has a number.";

describe("weekly reply parser", () => {
  it("reads a comment with a single colon", () => {
    expect(parseReply("1: this reminds me of how competition works", 7)).toEqual({ ok: true, commands: [{ kind: "comment", n: 1, text: "this reminds me of how competition works" }] });
    expect(parseReply("2 : spaced colon", 7)).toMatchObject({ ok: true, commands: [{ kind: "comment", n: 2, text: "spaced colon" }] });
  });
  it("reads delete", () => {
    expect(parseReply("delete 2", 7)).toEqual({ ok: true, commands: [{ kind: "delete", n: 2 }] });
    expect(parseReply("Delete 2.", 7)).toEqual({ ok: true, commands: [{ kind: "delete", n: 2 }] });
  });
  it("reads several commands, and continuation lines of a comment", () => {
    expect(parseReply("delete 2\n\n1: first thought\nsecond line\n3: another", 7)).toEqual({
      ok: true,
      commands: [{ kind: "delete", n: 2 }, { kind: "comment", n: 1, text: "first thought\nsecond line" }, { kind: "comment", n: 3, text: "another" }],
    });
  });
  it("ignores the quoted previous email and the signature", () => {
    expect(parseReply("1: mine" + QUOTED, 7)).toEqual({ ok: true, commands: [{ kind: "comment", n: 1, text: "mine" }] });
    expect(parseReply("delete 2\n> delete 5\n\nSent from my iPhone", 7)).toEqual({ ok: true, commands: [{ kind: "delete", n: 2 }] });
    expect(parseReply("3: hi\nOn Sun, 3 Jan 2027 at 09:00, Vellum\n<weekly@example.com> wrote:\n> delete 1", 7)).toEqual({ ok: true, commands: [{ kind: "comment", n: 3, text: "hi" }] });
  });
  it("rejects junk, empty replies and a comment with no text", () => {
    expect(parseReply("thanks, nice email", 7)).toMatchObject({ ok: false, reason: "unreadable" });
    expect(parseReply("hello\n1: x", 7)).toMatchObject({ ok: false, reason: "unreadable" });
    expect(parseReply("keep 1", 7)).toMatchObject({ ok: false });
    expect(parseReply("" + QUOTED, 7)).toMatchObject({ ok: false, reason: "empty" });
    expect(parseReply("1:", 7)).toMatchObject({ ok: false, reason: "empty-comment" });
    expect(parseReply("1: x\ndelete 1", 7)).toMatchObject({ ok: false, reason: "comment-and-delete" });
  });
  it("rejects numbers out of range", () => {
    expect(parseReply("8: x", 7)).toMatchObject({ ok: false, reason: "out-of-range" });
    expect(parseReply("delete 0", 7)).toMatchObject({ ok: false, reason: "out-of-range" });
  });
});

describe("plot-summary filter fallback", () => {
  const week: [string, boolean][] = [
    ["This is crazy what he is feeling here, But you feel angry at him for asking but bigger question is why is the lady even doing something like this and why is he not trying to understand what's wrong with her?", false],
    ["what is the reason behind the reason", false],
    ["how did know that it will go to buyers? Because of the competition?", false],
    ["This guys life has been a study of what not to do. Even when his circumstances has been good as a teacher, his life has been sad.", false],
    ["-> Until now this has indeed been important to him but he never fights what would I do? he has no one on this side.", true],
    ["-> lying to self is so much easier when you have weak introspection or maybe because it makes lying to self easier we don't learn introspection.", false],
    ["how much of your life is actually yours to live? or it's just confined to a societal norms?", false],
    ["What's crazy here is that they both know what is the correct action, but they if they will take that correct action. But at the same time, I wonder what if they are able to endure it?", false],
  ];
  it("leaves out only the plot retelling, as in the approved mockup (7 of 8)", () => {
    expect(week.map(([text]) => looksLikePlotSummary(text))).toEqual(week.map(([, summary]) => summary));
  });
});

const cfgEnv = () => {
  process.env.VELLUM_WEEKLY_EMAIL = "1";
  process.env.VELLUM_WEEKLY_EMAIL_TO = "owner@example.com";
  process.env.VELLUM_MAIL_ADDRESS = "weekly-inbox@example.com";
  delete process.env.VELLUM_AGENTMAIL_API_KEY;
};
const clearEnv = () => {
  for (const k of ["VELLUM_WEEKLY_EMAIL", "VELLUM_WEEKLY_EMAIL_TO", "VELLUM_MAIL_ADDRESS", "VELLUM_WEEKLY_EMAIL_FROM"]) delete process.env[k];
};

// Sunday 3 Jan 2027, 09:00 Paris = 08:00 UTC
const SLOT = { at: Date.UTC(2027, 0, 3, 8), key: "2027-01-03" };
const DAY = 86_400_000;

function seedWeek(store: Store) {
  put(store, "book1", { title: "A Sample Book", author: "A. Writer" }, "book");
  const base = SLOT.at - 3 * DAY;
  put(store, "n1", { bookId: "book1", text: "A passage worth stopping for.", note: "I wonder why this matters so much to me.", createdAt: base, chapterTitle: "One" });
  put(store, "n2", { bookId: "book1", text: "Another passage.", note: "Reminds me of a conversation.", createdAt: base + 1000 });
  put(store, "n3", { bookId: "book1", text: "A third passage.", note: "-> Until now this has indeed been important to him but he never fights what would I do? he has no one on this side.", createdAt: base + 2000 });
  put(store, "old", { bookId: "book1", text: "Saved a while ago.", note: "My own thought on this one.", createdAt: SLOT.at - 20 * DAY });
}

describe("weekly schedule", () => {
  it("finds the last Sunday 09:00 Paris time", () => {
    const cfg = { day: 0, hour: 9, minute: 0, tz: "Europe/Paris" };
    expect(lastScheduled(Date.UTC(2027, 0, 1, 2), cfg)).toEqual(SLOT_PREV);
    expect(lastScheduled(SLOT.at, cfg)).toEqual(SLOT);
    expect(lastScheduled(SLOT.at - 1, cfg)).toEqual(SLOT_PREV);
  });
});
const SLOT_PREV = { at: Date.UTC(2026, 11, 27, 8), key: "2026-12-27" };

describe("weekly sending", () => {
  afterEach(clearEnv);
  it("sends once per week, also after a restart, and stores the numbered notes", async () => {
    cfgEnv();
    const store = fresh();
    seedWeek(store);
    const sent: Outgoing[] = [];
    const send = async (m: Outgoing) => { sent.push(m); return { messageId: "<weekly-1@example.com>", threadId: "thread-1" }; };
    const cfg = weeklyConfig();
    expect(await sendWeekly(store, SLOT, cfg, { send, classify: null })).toBe("sent");
    expect(await sendWeekly(store, SLOT, cfg, { send, classify: null })).toBe("already");
    // A restart: same database, new process state.
    const again = new Store(store.root);
    expect(await sendWeekly(again, SLOT, cfg, { send, classify: null })).toBe("already");
    again.close();
    expect(sent).toHaveLength(1);
    const row = store.db.prepare("SELECT notes, status FROM weekly_emails WHERE week = ?").get(SLOT.key) as { notes: string; status: string };
    expect(row.status).toBe("sent");
    const numbered = JSON.parse(row.notes) as { n: number; id: string }[];
    expect(numbered.map((x) => x.id)).toEqual(["n1", "n2", "old"]);
    expect(sent[0].html).toContain("this reminds me of");
    expect(sent[0].html).not.toContain("he never fights");
  });
  it("skips the week when there are no eligible notes, and does not send later", async () => {
    cfgEnv();
    const store = fresh();
    const sent: Outgoing[] = [];
    const send = async (m: Outgoing) => { sent.push(m); return { messageId: "m", threadId: "t" }; };
    expect(await sendWeekly(store, SLOT, weeklyConfig(), { send, classify: null })).toBe("skipped");
    seedWeek(store);
    expect(await sendWeekly(store, SLOT, weeklyConfig(), { send, classify: null })).toBe("already");
    expect(sent).toHaveLength(0);
  });
  it("retries a failed send without duplicating the week", async () => {
    cfgEnv();
    const store = fresh();
    seedWeek(store);
    let calls = 0;
    const send = async () => { calls++; if (calls === 1) throw new Error("down"); return { messageId: "m2", threadId: "t2" }; };
    expect(await sendWeekly(store, SLOT, weeklyConfig(), { send, classify: null })).toBe("failed");
    expect(await sendWeekly(store, SLOT, weeklyConfig(), { send, classify: null })).toBe("sent");
    expect(await sendWeekly(store, SLOT, weeklyConfig(), { send, classify: null })).toBe("already");
  });
  it("uses the AI verdict when given, and falls back to the heuristic when AI is unavailable", async () => {
    cfgEnv();
    const store = fresh();
    seedWeek(store);
    const all = async () => null;
    const built = await buildWeekly(store, SLOT.at - 7 * DAY, SLOT.at, weeklyConfig(), all);
    expect(built?.how).toBe("heuristic");
    expect(built?.leftOut).toEqual(["n3"]);
    const ai = async () => ({ n1: "summary" as const, n2: "own" as const, n3: "own" as const });
    const built2 = await buildWeekly(store, SLOT.at - 7 * DAY, SLOT.at, weeklyConfig(), ai);
    expect(built2?.how).toBe("ai");
    expect(built2?.numbered.map((x) => x.id)).toContain("n3");
    expect(built2?.numbered.map((x) => x.id)).not.toContain("n1");
  });
});

describe("weekly replies", () => {
  afterEach(clearEnv);
  const mail = (text: string, from = "Owner <owner@example.com>", key = "agentmail:" + Math.random()): Mail => ({ key, from, to: ["weekly-inbox@example.com"], subject: "Re: The thoughts you stopped for", text, html: "", headers: {}, attachments: [] });
  async function sentStore() {
    cfgEnv();
    const store = fresh();
    seedWeek(store);
    await sendWeekly(store, SLOT, weeklyConfig(), { send: async () => ({ messageId: "<weekly-1@example.com>", threadId: "thread-1" }), classify: null });
    return store;
  }
  const event = (id = "<reply-1@example.com>") => ({ message: { message_id: id, in_reply_to: "<weekly-1@example.com>", thread_id: "thread-1", inbox_id: "weekly-inbox@example.com" } });

  it("adds a comment and moves a deleted note to Recently deleted, then confirms", async () => {
    const store = await sentStore();
    const out: Outgoing[] = [];
    const r = await handleWeeklyReply(store, event(), mail("delete 2\n\n1: a new thought" + QUOTED), { send: async (m) => { out.push(m); return { messageId: "<c1@example.com>", threadId: "thread-1" }; } });
    expect(r).toEqual({ handled: true, outcome: "applied" });
    expect(item(store, "n1").note).toBe("I wonder why this matters so much to me.\na new thought");
    expect(item(store, "n2")).toMatchObject({ deleted: true });
    expect(item(store, "n2").deletedAt).toBeGreaterThan(0);
    expect(item(store, "n2").purged).toBeUndefined();
    expect(item(store, "n3").deleted).toBeUndefined();
    expect(out).toHaveLength(1);
    expect(out[0].html).toContain("Moved to Recently deleted");
    expect(out[0].html).toContain("Comment added");
    expect(out[0].replyToMessageId).toBe("<reply-1@example.com>");
  });
  it("does not apply the same reply twice", async () => {
    const store = await sentStore();
    const m = mail("1: once", "owner@example.com", "agentmail:same");
    await handleWeeklyReply(store, event(), m, { send: async () => ({ messageId: "x", threadId: "t" }) });
    expect(await handleWeeklyReply(store, event(), m, { send: async () => ({ messageId: "x", threadId: "t" }) })).toMatchObject({ outcome: "duplicate" });
    expect(item(store, "n1").note).toBe("I wonder why this matters so much to me.\nonce");
  });
  it("ignores replies from anyone else", async () => {
    const store = await sentStore();
    const out: Outgoing[] = [];
    const r = await handleWeeklyReply(store, event(), mail("delete 1", "Someone <other@example.com>"), { send: async (m) => { out.push(m); return { messageId: "x", threadId: "t" }; } });
    expect(r).toEqual({ handled: true, outcome: "wrong-sender" });
    expect(item(store, "n1").deleted).toBeUndefined();
    expect(out).toHaveLength(0);
  });
  it("changes nothing and explains when the reply cannot be read or a number is out of range", async () => {
    const store = await sentStore();
    const out: Outgoing[] = [];
    const send = async (m: Outgoing) => { out.push(m); return { messageId: "x" + out.length, threadId: "t" }; };
    expect(await handleWeeklyReply(store, event("<r2@example.com>"), mail("please delete the second one"), { send })).toMatchObject({ outcome: "unparsed:unreadable" });
    expect(await handleWeeklyReply(store, event("<r3@example.com>"), mail("delete 9"), { send })).toMatchObject({ outcome: "unparsed:out-of-range" });
    expect(item(store, "n2").deleted).toBeUndefined();
    expect(out).toHaveLength(2);
    expect(out[1].html).toContain("Nothing changed");
  });
  it("only acts on the email it replies to, and leaves ordinary mail alone", async () => {
    const store = await sentStore();
    const out: Outgoing[] = [];
    const send = async (m: Outgoing) => { out.push(m); return { messageId: "x", threadId: "t" }; };
    const old = { message: { message_id: "<r4@example.com>", in_reply_to: "<unknown@example.com>", thread_id: "other-thread" } };
    expect(await handleWeeklyReply(store, old, mail("delete 1"), { send })).toMatchObject({ outcome: "unmatched" });
    expect(item(store, "n1").deleted).toBeUndefined();
    const normal: Mail = { ...mail("A link https://example.com"), subject: "Read later" };
    expect(await handleWeeklyReply(store, { message: { message_id: "<n@example.com>" } }, normal, { send })).toEqual({ handled: false, outcome: "not-weekly" });
  });
});

describe("weekly email rendering", () => {
  it("numbers notes and has no keep command", () => {
    const { html } = renderWeeklyEmail({ name: "Rohit", range: "27 December 2026 – 3 January 2027", intro: "Hi", notes: [], revisit: null, stats: { notes: 0, books: 0, topLabel: "notes", topCount: 0 } });
    expect(html).toContain("Everything else stays");
    expect(html).not.toMatch(/\bkeep\b/i);
  });
});
