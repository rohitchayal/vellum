import { deleteQuestion, listQuestions, putHighlight, putQuestion, type Highlight } from "../storage/db";
import type { AiQuestion } from "../../shared/questions";

/** Asks the companion and returns the whole answer (same endpoint and fields as the reader popup). */
export async function askCompanion(q: AiQuestion, allowLater = false): Promise<string> {
  const response = await fetch("/api/companion", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      canAskLater: true,
      allowLater,
      intent: q.intent || (q.action === "ask" || q.action === "who_is_this" ? "freeform" : q.action === "learn_more" ? "learn" : q.action),
      bookTitle: q.itemTitle,
      bookAuthor: q.itemAuthor || "",
      chapterTitle: q.chapterTitle || "",
      selectedText: q.passage,
      surroundingText: [q.prefix || "", q.passage, q.suffix || ""].join(""),
      question: q.prompt || (q.action === "ask" ? q.question : undefined),
      bookId: q.itemId,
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

/**
 * Answer queued questions one at a time. A network failure leaves the item queued for the next reconnect;
 * an answer from the server that fails is marked "error" so it is not retried forever.
 */
export async function processQueue(): Promise<void> {
  if (running || (typeof navigator !== "undefined" && navigator.onLine === false)) return;
  running = true;
  try {
    const tried = new Set<string>();
    for (;;) {
      if (typeof navigator !== "undefined" && navigator.onLine === false) break;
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
        const status = (error as { status?: number }).status;
        const network = error instanceof TypeError || (typeof navigator !== "undefined" && navigator.onLine === false) || (status !== undefined && status >= 500);
        if (network) {
          await putQuestion({ ...fresh, status: "queued" });
          break;
        }
        await putQuestion({ ...fresh, status: "error", answer: error instanceof Error ? error.message : "The companion could not answer." });
      }
    }
  } finally {
    running = false;
  }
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
    note: `${label}\n\n${q.answer || ""}`.trim(),
  };
}

export async function saveQuestionToVault(q: AiQuestion): Promise<boolean> {
  await putHighlight(highlightFromQuestion(q));
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("vellum:synced", { detail: { highlights: true } }));
  return true;
}
