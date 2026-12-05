// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VectorMatrix, documentText, floatsFromBase64, floatsToBase64, fromBase64, meaningBody, normalize, normalizeQuery, pickMeaning, quantize, queryText, toBase64, worthEmbedding } from "../shared/meaning";

const dirs: string[] = [];
const servers: Server[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  for (const s of servers.splice(0)) s.close();
  vi.resetModules();
  delete process.env.VELLUM_GEMINI_ORIGIN;
  delete process.env.VELLUM_GEMINI_API_KEY;
});

describe("what gets embedded", () => {
  it("is what the reader wrote: body, comment, handwriting, transcript — once each", () => {
    const body = meaningBody({ text: "Scared to ship.", note: "Why?", ink: { text: "Scared to ship." }, voice: { transcript: "I keep stalling" } });
    expect(body).toBe("Scared to ship.\n\nWhy?\n\nI keep stalling");
  });
  it("formats documents and queries the way Google documents for gemini-embedding-2", () => {
    expect(documentText({ bookId: "b1", text: "A line." }, "Pride and Prejudice")).toBe("title: Pride and Prejudice | text: A line.");
    expect(documentText({ bookId: "inbox", text: "An idea" }, "Inbox")).toBe("title: none | text: An idea");
    expect(queryText("  fear   of failing ")).toBe("task: search result | query: fear of failing");
  });
  it("skips deleted and empty notes", () => {
    expect(documentText({ bookId: "b", text: "x", deleted: true })).toBe("");
    expect(documentText({ bookId: "b", text: "  " })).toBe("");
  });
  it("only sends queries worth a network call", () => {
    for (const no of ["", "a", "ab", "12", '"Pride and Prejudice"', "  ?? "]) expect(worthEmbedding(no)).toBe(false);
    for (const yes of ["fear of failing", "sleep", "ideas"]) expect(worthEmbedding(yes)).toBe(true);
    expect(normalizeQuery("a ".repeat(300)).length).toBeLessThanOrEqual(200);
  });
});

describe("vectors on the wire", () => {
  const v = Array.from({ length: 768 }, (_, i) => Math.sin(i * 0.37) + (i % 5) * 0.1);
  it("quantises to int8 with a scale and keeps the cosine to 3 decimals", () => {
    const unit = normalize(v);
    const blob = quantize(v);
    expect(blob.length).toBe(4 + 768);
    const matrix = new VectorMatrix(768, [{ id: "a", blob }]);
    const self = matrix.scores(unit)[0].score;
    expect(self).toBeGreaterThan(0.998);
    expect(self).toBeLessThan(1.002);
    expect(fromBase64(toBase64(blob))).toEqual(blob);
    expect(Array.from(floatsFromBase64(floatsToBase64(unit)))).toEqual(Array.from(unit));
  });
  it("ranks the closer vector higher and honours the filter", () => {
    const other = v.map((x, i) => (i % 2 ? x : -x));
    const m = new VectorMatrix(768, [{ id: "same", blob: quantize(v) }, { id: "other", blob: quantize(other) }, { id: "skip", blob: quantize(v) }]);
    const scores = m.scores(normalize(v), (id) => id !== "skip");
    expect(scores.map((s) => s.id)).toEqual(["same", "other"]);
    expect(scores[0].score).toBeGreaterThan(scores[1].score);
  });
});

describe("which matches count", () => {
  const pack = (n: number, base: number) => Array.from({ length: n }, (_, i) => ({ id: `n${i}`, score: base + (i % 5) * 0.01 }));
  it("keeps only clear matches: well above the pack and close to the best", () => {
    const scores = [...pack(30, 0.57), { id: "hit1", score: 0.77 }, { id: "hit2", score: 0.73 }, { id: "meh", score: 0.64 }];
    expect(pickMeaning(scores).map((s) => s.id)).toEqual(["hit1", "hit2"]);
  });
  it("finds nothing for a query that matches nothing", () => {
    expect(pickMeaning([...pack(20, 0.58), { id: "top", score: 0.656 }])).toEqual([]);
    expect(pickMeaning([])).toEqual([]);
  });
});

// ---- server: the worker embeds what changed, once, and a restart does not re-embed ----

function fakeGoogle(): Promise<{ origin: string; calls: { docs: number; queries: number; bodies: string[] } }> {
  const calls = { docs: 0, queries: 0, bodies: [] as string[] };
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const vec = (text: string) => normalize(Array.from({ length: 768 }, (_, i) => Math.sin(i * (1 + (text.length % 7))) + (text.includes("scared") ? (i % 3) : 0)));
      res.setHeader("content-type", "application/json");
      if (req.url!.includes(":batchEmbedContents")) {
        const requests = JSON.parse(body).requests as { content: { parts: { text: string }[] } }[];
        calls.docs += requests.length;
        calls.bodies.push(...requests.map((r) => r.content.parts[0].text));
        res.end(JSON.stringify({ embeddings: requests.map((r) => ({ values: Array.from(vec(r.content.parts[0].text)) })), usageMetadata: { promptTokenCount: requests.length * 10 } }));
      } else {
        calls.queries++;
        res.end(JSON.stringify({ embedding: { values: Array.from(vec(JSON.parse(body).content.parts[0].text)) } }));
      }
    });
  });
  servers.push(server);
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ origin: `http://127.0.0.1:${(server.address() as { port: number }).port}`, calls })));
}

describe("the embedding worker", () => {
  it("embeds notes once, re-embeds only an edited one, skips deleted ones, and never repeats a query", async () => {
    const { origin, calls } = await fakeGoogle();
    process.env.VELLUM_GEMINI_ORIGIN = origin;
    process.env.VELLUM_GEMINI_API_KEY = "fake-test-key";
    const { Store } = await import("../server/store");
    const { EmbedWorker, VectorStore, embedQuery } = await import("../server/meaning");
    const root = mkdtempSync(join(tmpdir(), "vellum-embed-"));
    dirs.push(root);
    const store = new Store(root);
    const vectors = new VectorStore(root);
    const worker = new EmbedWorker(store, vectors);
    const write = (id: string, f: Record<string, unknown>, t: number) => store.apply([{ kind: "highlight", id, f: Object.fromEntries(Object.entries(f).map(([k, v]) => [k, [v, t]])) }]);
    write("h1", { bookId: "inbox", text: "I am scared to ship", kind: "idea" }, 1000);
    write("h2", { bookId: "inbox", text: "Compound interest", kind: "idea" }, 1000);
    write("h3", { bookId: "inbox", text: "A deleted one", kind: "idea", deleted: true }, 1000);
    write("h4", { bookId: "inbox", text: "   ", kind: "idea" }, 1000);
    await worker.run();
    expect(calls.docs).toBe(2);
    expect(vectors.count()).toBe(2);
    expect(vectors.seq).toBe(2);
    expect(calls.bodies[0]).toBe("title: none | text: I am scared to ship");
    // nothing changed: a second run costs nothing
    await worker.run();
    expect(calls.docs).toBe(2);
    // editing the comment re-embeds that note only
    write("h2", { note: "saving for the long term" }, 2000);
    await worker.run();
    expect(calls.docs).toBe(3);
    expect(vectors.count()).toBe(2);
    expect(vectors.seq).toBe(3);
    // a fresh worker on the same data (a restart) finds everything current and embeds nothing
    await new EmbedWorker(store, vectors).run();
    expect(calls.docs).toBe(3);
    // the pull for a device returns what it has not seen
    expect(vectors.pull(2, 10).items.map(([id]) => id)).toEqual(["h2"]);
    expect(vectors.pull(0, 1).more).toBe(true);
    // queries: embedded once, then served from memory
    const a = await embedQuery("fear of failing");
    const b = await embedQuery("Fear  of failing");
    expect("vector" in a && "vector" in b && b.cached).toBe(true);
    expect(calls.queries).toBe(1);
    expect(await embedQuery("a")).toEqual({ error: 400 });
    store.close();
  });

  it("backs off when Google refuses, keeps the notes queued, and the key never reaches the log", async () => {
    const server = createServer((_req, res) => { res.statusCode = 429; res.end('{"error":{"message":"quota"}}'); });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    process.env.VELLUM_GEMINI_ORIGIN = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    process.env.VELLUM_GEMINI_API_KEY = "secret-key-123";
    const logged: string[] = [];
    vi.spyOn(console, "warn").mockImplementation((...a) => { logged.push(a.join(" ")); });
    const { Store } = await import("../server/store");
    const { EmbedWorker, VectorStore } = await import("../server/meaning");
    const root = mkdtempSync(join(tmpdir(), "vellum-embed-"));
    dirs.push(root);
    const store = new Store(root);
    const vectors = new VectorStore(root);
    store.apply([{ kind: "highlight", id: "h1", f: { bookId: ["inbox", 1], text: ["scared to ship", 1], kind: ["idea", 1] } }]);
    const worker = new EmbedWorker(store, vectors);
    await worker.run();
    expect(vectors.count()).toBe(0);
    expect(worker.pending).toBe(1);
    expect(logged.join("\n")).toContain("429");
    expect(logged.join("\n")).not.toContain("secret-key-123");
    expect(logged.join("\n")).not.toContain("scared to ship");
    store.close();
  });
});
