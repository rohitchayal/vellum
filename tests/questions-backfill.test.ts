import "fake-indexeddb/auto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getMeta, listQuestions, setMeta } from "../src/storage/db";
import { syncNow } from "../src/sync/engine";

describe("questions sync backfill", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("backfills older server questions for a device whose cursor is already past them", async () => {
    await setMeta("cursor", 3000);
    await setMeta("epoch", "e1");
    expect(await listQuestions()).toEqual([]);

    const question = {
      kind: "question",
      id: "q-old",
      seq: 2142,
      f: {
        id: ["q-old", 1],
        itemId: ["book", 1],
        itemTitle: ["Poor Charlie's Almanack", 1],
        question: ["Why?", 1],
        status: ["answered", 1],
        answer: ["Because.", 1],
        spineIndex: [1, 1],
        start: [1, 1],
        end: [2, 1],
        createdAt: [1, 1],
        updatedAt: [1, 1],
      },
    };

    const calls: number[] = [];
    vi.stubGlobal("window", {
      dispatchEvent: () => true,
      setTimeout,
      clearTimeout,
      addEventListener: () => undefined,
      setInterval: () => 0,
    });
    vi.stubGlobal("navigator", { onLine: true });
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const path = String(url);
      if (path.includes("/api/sync/status")) {
        return new Response(JSON.stringify({ enabled: true, epoch: "e1", seq: 3000, serverTime: Date.now() }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (path.includes("/api/files")) {
        return new Response(JSON.stringify({ files: [] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      const body = JSON.parse(String(init?.body || "{}")) as { since?: number; pull?: boolean };
      const since = body.since || 0;
      calls.push(since);
      const records = since === 0 ? [question] : [];
      return new Response(JSON.stringify({ serverTime: Date.now(), records, seq: 3000, more: false }), { status: 200, headers: { "content-type": "application/json" } });
    });

    await syncNow();
    const rows = await listQuestions();
    expect(rows.map((row) => row.id)).toContain("q-old");
    expect(await getMeta<number>("cursor")).toBe(3000);
    expect(await getMeta<boolean>("vellum.questionsBackfilled.v1")).toBe(true);
    expect(calls).toContain(0);

    const before = calls.length;
    await syncNow();
    expect(calls.slice(before).filter((since) => since === 0)).toEqual([]);
  });
});
