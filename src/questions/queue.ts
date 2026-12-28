import { deleteQuestion, listQuestions, putHighlight, putQuestion, type Highlight } from "../storage/db";
import { followUpHistory, type AiQuestion, type FollowUp } from "../../shared/questions";
import { plainAnswer } from "../../shared/prompts";

/** Asks the companion and returns the whole answer (same endpoint and fields as the reader popup). */
export async function askCompanion(q: AiQuestion, allowLater = false, followUp?: { question: string; index: number }): Promise<string> {
  const response = await fetch("/api/companion", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      canAskLater: true,
      allowLater,
      intent: followUp ? "followup" : q.intent || (q.action === "ask" || q.action === "who_is_this" ? "freeform" : q.action === "learn_more" ? "learn" : q.action),
      bookTitle: q.itemTitle,
      bookAuthor: q.itemAuthor || "",
      chapterTitle: q.chapterTitle || "",
      selectedText: q.passage,
      surroundingText: [q.prefix || "", q.passage, q.suffix || ""].join(""),
      question: followUp ? followUp.question : q.prompt || (q.action === "ask" ? q.question : undefined),
      history: followUp ? followUpHistory(q, followUp.index) : undefined,
      bookId: q.itemId,
      ...(q.note?.trim() ? { note: q.note.trim() } : {}),
      contextMode: "window",
    }),
  });
  if (!response.ok || !response.body) throw Object.assign(new Error("The companion could not answer."), { status: response.status });
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let answer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split("\n\n");
    buffer = parts.pop() || "";
    for (const part of parts) {
      const line = part.split("\n").find((item) => item.startsWith("data:"));
      if (!line) continue;
      const data = JSON.parse(line.slice(5).trim()) as { delta?: string; error?: string };
      if (data.error) throw new Error(data.error);
      if ((data as { needsLater?: boolean }).needsLater) throw Object.assign(new Error("needs-later"), { needsLater: true });
      if (data.delta) answer += data.delta;
    }
  }
  if (!answer.trim()) throw new Error("The companion could not answer.");
  return answer;
}

let running = false;

const isOffline = () => typeof navigator !== "undefined" && navigator.onLine === false;
const isNetwork = (error: unknown) => {
  const status = (error as { status?: number }).status;
  return error instanceof TypeError || isOffline() || (status !== undefined && status >= 500);
};

/** Update one follow-up turn (found by its timestamp) on the stored card, leaving the other turns as they are. */
async function patchFollowUp(id: string, at: number, patch: Partial<FollowUp>): Promise<void> {
  const fresh = (await listQuestions()).find((q) => q.id === id);
  if (!fresh?.followUps) return;
  await putQuestion({ ...fresh, followUps: fresh.followUps.map((f) => (f.at === at ? { ...f, ...patch } : f)) });
}

/** Answer the first waiting follow-up on an answered card. Returns false on a network failure (retry later). */
async function processFollowUp(id: string, tried: Set<string>): Promise<boolean> {
  const row = (await listQuestions()).find((q) => q.id === id);
  const index = (row?.followUps || []).findIndex((f) => f.status === "queued" || f.status === "answering");
  if (!row || index < 0) return true;
  const turn = row.followUps![index];
  const key = id + "@" + turn.at;
  if (tried.has(key)) return true;
  tried.add(key);
  await patchFollowUp(id, turn.at, { status: "answering" });
  const ask = (allowLater: boolean) => askCompanion(row, allowLater, { question: turn.q, index });
  try {
    let answer: string;
    try {
      answer = await ask(false);
    } catch (error) {
      if (!(error as { needsLater?: boolean }).needsLater) throw error;
      answer = "May contain spoilers. " + (await ask(true));
    }
    await patchFollowUp(id, turn.at, { status: "answered", a: answer, answeredAt: Date.now() });
    return true;
  } catch (error) {
    if (isNetwork(error)) {
      await patchFollowUp(id, turn.at, { status: "queued" });
      return false;
    }
    await patchFollowUp(id, turn.at, { status: "error", a: error instanceof Error ? error.message : "The companion could not answer." });
    return true;
  }
}

/**
 * Answer queued questions one at a time, then waiting follow-ups. A network failure leaves the item queued for the
 * next reconnect; an answer from the server that fails is marked "error" so it is not retried forever.
 */
export async function processQueue(): Promise<void> {
  if (running || isOffline()) return;
  running = true;
  try {
    const tried = new Set<string>();
    for (;;) {
      if (isOffline()) break;
      const next = (await listQuestions()).find((q) => (q.status === "queued" || q.status === "answering") && !tried.has(q.id));
      if (!next) break;
      tried.add(next.id);
      await putQuestion({ ...next, status: "answering" });
      try {
        let answer: string;
        try {
          answer = await askCompanion(next);
        } catch (error) {
          // The answer needs text after the passage: answer with it, marked as the reader marks such answers.
          if (!(error as { needsLater?: boolean }).needsLater) throw error;
          answer = "May contain spoilers. " + (await askCompanion(next, true));
        }
        const fresh = (await listQuestions()).find((q) => q.id === next.id);
        if (fresh) await putQuestion({ ...fresh, status: "answered", answer, answeredAt: Date.now() });
      } catch (error) {
        const fresh = (await listQuestions()).find((q) => q.id === next.id);
        if (!fresh) continue;
        if (isNetwork(error)) {
          await putQuestion({ ...fresh, status: "queued" });
          return;
        }
        await putQuestion({ ...fresh, status: "error", answer: error instanceof Error ? error.message : "The companion could not answer." });
      }
    }
    for (;;) {
      if (isOffline()) break;
      const host = (await listQuestions()).find((q) => q.status === "answered" && (q.followUps || []).some((f) => f.status === "queued" || f.status === "answering"));
      if (!host) break;
      const before = tried.size;
      if (!(await processFollowUp(host.id, tried))) return;
      if (tried.size === before) break;
    }
  } finally {
    running = false;
  }
}

/**
 * Ask a follow-up on an answered card: saved (and synced) right away, then answered now if online, or left queued
 * for the next reconnect. Returns "offline" when it is still waiting for an answer.
 */
export async function askFollowUp(id: string, text: string): Promise<"sent" | "offline" | "ignored"> {
  const q = text.replace(/\s+/g, " ").trim().slice(0, 500);
  const row = (await listQuestions()).find((item) => item.id === id);
  if (!q || !row || row.status !== "answered") return "ignored";
  // Distinct timestamps keep each turn addressable even when two are asked in the same millisecond.
  const last = (row.followUps || []).reduce((max, f) => Math.max(max, f.at), 0);
  const at = Math.max(Date.now(), last + 1);
  await putQuestion({ ...row, followUps: [...(row.followUps || []), { q, status: "queued", at }] });
  if (isOffline()) return "offline";
  await processQueue().catch(() => undefined);
  const after = (await listQuestions()).find((item) => item.id === id)?.followUps?.find((f) => f.at === at);
  return after && (after.status === "queued" || after.status === "answering") ? "offline" : "sent";
}

export { deleteQuestion };

let started = false;
/** Start answering when the connection returns, on startup, and when the app comes back to the front. */
export function startQuestionQueue(): void {
  if (started || typeof window === "undefined") return;
  started = true;
  const kick = () => { void processQueue().catch(() => undefined); };
  window.addEventListener("online", kick);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") kick(); });
  window.addEventListener("vellum:questions", () => { if (navigator.onLine !== false) window.setTimeout(kick, 300); });
  window.setTimeout(kick, 1500);
}

/** The Vault note: the question and answer, then every answered follow-up exchange. */
export function followUpNote(q: AiQuestion, label = q.question): string {
  const turns = (q.followUps || [])
    .filter((f) => f.status === "answered" && (f.a || "").trim())
    .map((f) => "Follow-up: " + f.q + "\n" + plainAnswer(f.a || "").trim());
  return [`${label}\n\n${q.answer || ""}`.trim(), ...turns].join("\n\n");
}

/** Save to Vault: a real Vault highlight at the question's passage, with the question and answer as its note. */
export function highlightFromQuestion(q: AiQuestion): Highlight {
  const label = q.action === "ask" ? q.question : q.question;
  return {
    id: crypto.randomUUID(),
    bookId: q.itemId,
    spineIndex: q.spineIndex,
    start: q.start,
    end: q.end,
    text: q.passage,
    chapterTitle: q.chapterTitle || "",
    createdAt: Date.now(),
    href: q.href,
    prefix: q.prefix,
    suffix: q.suffix,
    cfi: q.cfi,
    sourceTitle: q.itemTitle || undefined,
    sourceAuthor: q.itemAuthor,
    sourceKind: q.sourceKind || "book",
    url: q.url,
    note: followUpNote(q, label),
  };
}

export async function saveQuestionToVault(q: AiQuestion): Promise<boolean> {
  await putHighlight(highlightFromQuestion(q));
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("vellum:synced", { detail: { highlights: true } }));
  return true;
}
