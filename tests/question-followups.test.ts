
import "fake-indexeddb/auto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiQuestion } from "../shared/questions";
import { getQuestionRaw, listQuestions, putQuestion } from "../src/storage/db";
import { askFollowUp, followUpNote, highlightFromQuestion, processQueue } from "../src/questions/queue";

const base = (id: string, over: Partial<AiQuestion> = {}): AiQuestion => ({
  id, itemId: "book-fu", itemTitle: "Poor Charlie's Almanack", spineIndex: 3, start: 10, end: 90,
  passage: "Show me the incentive and I will show you the outcome.", action: "ask", question: "Why do incentives matter so much?",
  prompt: "Why do incentives matter so much?", intent: "freeform", status: "answered",
  answer: "Because people respond to rewards and punishments.", createdAt: 1, answeredAt: 2, ...over,
});

/** A fake /api/companion that streams one SSE answer and records request bodies. */
function fakeCompanion(answers: string[], fail?: "network") {
  const bodies: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
    bodies.push(JSON.parse(init.body));
    if (fail === "network") throw new TypeError("Failed to fetch");
    const text = answers.shift() ?? "An answer.";
    const body = new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(new TextEncoder().encode("data: " + JSON.stringify({ delta: text }) + "\n\n")); c.close(); },
    });
    return new Response(body, { status: 200 });
  });
  return bodies;
}

const setOnline = (on: boolean) => vi.stubGlobal("navigator", { onLine: on });
const stored = async (id: string) => (await getQuestionRaw(id))!;

afterEach(() => { vi.unstubAllGlobals(); });

describe("question follow-ups", () => {
  it("queues a follow-up and answers it online with the earlier Q&A as context", async () => {
    await putQuestion(base("fu-online"));
    setOnline(true);
    const bodies = fakeCompanion(["Because incentives shape behaviour over time."]);
    expect(await askFollowUp("fu-online", "  Can you give an example?  ")).toBe("sent");
    const row = await stored("fu-online");
    expect(row.followUps).toHaveLength(1);
    expect(row.followUps![0]).toMatchObject({ q: "Can you give an example?", status: "answered", a: "Because incentives shape behaviour over time." });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({
      intent: "followup",
      question: "Can you give an example?",
      selectedText: "Show me the incentive and I will show you the outcome.",
      bookTitle: "Poor Charlie's Almanack",
      history: [{ q: "Why do incentives matter so much?", a: "Because people respond to rewards and punishments." }],
    });
    // The original answer is untouched.
    expect(row).toMatchObject({ status: "answered", answer: "Because people respond to rewards and punishments." });
  });

  it("keeps a follow-up queued offline (or on network failure) and answers it when back online", async () => {
    await putQuestion(base("fu-offline", { followUps: [{ q: "First follow-up?", a: "First answer.", status: "answered", at: 5, answeredAt: 6 }] }));
    setOnline(false);
    expect(await askFollowUp("fu-offline", "Second follow-up?")).toBe("offline");
    expect((await stored("fu-offline")).followUps![1]).toMatchObject({ q: "Second follow-up?", status: "queued" });

    // Online again, but the network fails: still queued, not an error.
    setOnline(true);
    fakeCompanion([], "network");
    await processQueue();
    expect((await stored("fu-offline")).followUps![1].status).toBe("queued");

    // Reconnect: answered, with both earlier turns in the history.
    const bodies = fakeCompanion(["Second answer."]);
    await processQueue();
    const row = await stored("fu-offline");
    expect(row.followUps!.map((f) => f.status)).toEqual(["answered", "answered"]);
    expect(row.followUps![1].a).toBe("Second answer.");
    expect(bodies[0].history).toEqual([
      { q: "Why do incentives matter so much?", a: "Because people respond to rewards and punishments." },
      { q: "First follow-up?", a: "First answer." },
    ]);
    // Running again does nothing more.
    await processQueue();
    expect(bodies).toHaveLength(1);
  });

  it("ignores follow-ups on cards that are not answered, and empty text", async () => {
    await putQuestion(base("fu-waiting", { status: "queued", answer: undefined }));
    setOnline(false);
    expect(await askFollowUp("fu-waiting", "Why?")).toBe("ignored");
    expect(await askFollowUp("fu-waiting", "   ")).toBe("ignored");
    expect((await stored("fu-waiting")).followUps).toBeUndefined();
  });

  it("formats Save to Vault with the full Q&A exchange", async () => {
    const q = base("fu-vault", { followUps: [
      { q: "Can you give an example?", a: "Sales commissions.", status: "answered", at: 5, answeredAt: 6 },
      { q: "And a counterexample?", status: "queued", at: 7 },
    ] });
    expect(followUpNote(q)).toBe("Why do incentives matter so much?\n\nBecause people respond to rewards and punishments.\n\nFollow-up: Can you give an example?\nSales commissions.");
    const hl = highlightFromQuestion(q);
    expect(hl.note).toBe(followUpNote(q));
    expect(hl).toMatchObject({ bookId: "book-fu", spineIndex: 3, start: 10, end: 90 });
    expect((await listQuestions()).some((r) => r.id === "fu-vault")).toBe(false);
  });
});
