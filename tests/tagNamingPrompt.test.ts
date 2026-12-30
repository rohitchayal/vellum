import { expect, it, vi } from "vitest";
import { createServer, type AddressInfo } from "node:http";

it("tells the AI not to use catch-all names or personal working tags", async () => {
  let body = "";
  const server = createServer((req, res) => {
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ name: null, existing: null, alternative: 'quiet-perseverance' }) }] } }] }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  process.env.VELLUM_GEMINI_ORIGIN = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  process.env.VELLUM_GEMINI_API_KEY = "fake-test-key";
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    vi.resetModules();
    const { nameTagCluster } = await import("../server/gemini");
    const answer = await nameTagCluster({ notes: ["a", "b", "c"], existing: [], sources: [{ title: "Stoner", author: "John Williams" }] });
    expect(answer).toEqual({ name: null, existing: null, alternative: "quiet-perseverance" });
    const sent = JSON.parse(body) as { contents: { parts: { text: string }[] }[] };
    expect(JSON.parse(sent.contents[0].parts[0].text).sources).toEqual([{ title: "Stoner", author: "John Williams" }]);
    const prompt = JSON.stringify((JSON.parse(body) as { systemInstruction: unknown }).systemInstruction);
    expect(prompt).toContain("Never create, reuse, or suggest a tag that names a source");
    expect(prompt).toContain("Never create, reuse, or suggest catch-all names");
    for (const word of ["general", "misc", "ideas", "notes", "life", "thoughts", "reels", "reel", "todo"]) {
      expect(prompt).toContain(word);
    }
    expect(prompt).toContain("return name: null and existing: null");
  } finally {
    log.mockRestore();
    server.close();
    delete process.env.VELLUM_GEMINI_ORIGIN;
    delete process.env.VELLUM_GEMINI_API_KEY;
    vi.resetModules();
  }
});
