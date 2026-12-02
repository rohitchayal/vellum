/**
 * Replays recorded live chip requests (live-results/<round>-chromium-*.json) against several
 * Gemini models and records time to first token, total, tokens and the answer text.
 * Uses VELLUM_GEMINI_API_KEY from the environment; never prints it.
 * Build: esbuild scripts/bench-models.ts --bundle --platform=node --format=esm --outfile=/tmp/bench.mjs
 *   (plus the createRequire banner from package.json "build").
 * Run:   node /tmp/bench.mjs <round> <out.json> <reps> <model[:thinking]> ...
 */
import { readFileSync, writeFileSync } from "node:fs";
import { Agent, fetch } from "undici";
import { plainAnswer, systemPrompt, userPrompt, type CompanionRequest } from "../shared/prompts";

const [round, out, reps, ...specs] = process.argv.slice(2);
const key = process.env.VELLUM_GEMINI_API_KEY;
if (!key) throw new Error("VELLUM_GEMINI_API_KEY is not set");
const dispatcher = new Agent({ allowH2: true, keepAliveTimeout: 60_000 });
const requests: CompanionRequest[] = [];
for (const source of ["pride", "article"]) {
  const data = JSON.parse(readFileSync(`/workspace/ereaders/live-results/${round}-chromium-${source}.json`, "utf8"));
  for (const tap of data.taps) if (tap.request) requests.push(tap.request);
}

async function run(model: string, thinking: string, input: CompanionRequest) {
  const generationConfig: Record<string, unknown> = { temperature: 0.4, maxOutputTokens: 1024 };
  if (thinking !== "off") generationConfig.thinkingConfig = /^\d+$/.test(thinking) ? { thinkingBudget: Number(thinking) } : { thinkingLevel: thinking };
  const t0 = performance.now();
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`, {
    method: "POST", dispatcher,
    headers: { "content-type": "application/json", "x-goog-api-key": key! },
    body: JSON.stringify({ systemInstruction: { parts: [{ text: systemPrompt() }] }, contents: [{ role: "user", parts: [{ text: userPrompt(input) }] }], generationConfig }),
  });
  if (!response.ok) return { error: `${response.status} ${(await response.text()).slice(0, 160)}` };
  let first: number | undefined; let text = ""; let usage: Record<string, number> = {}; let buffer = "";
  const decoder = new TextDecoder();
  for await (const chunk of response.body!) {
    buffer += decoder.decode(chunk as Uint8Array, { stream: true });
    const lines = buffer.split("\n"); buffer = lines.pop() || "";
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const data = JSON.parse(line.slice(5));
      const delta = (data.candidates?.[0]?.content?.parts || []).filter((p: { thought?: boolean }) => !p.thought).map((p: { text?: string }) => p.text || "").join("");
      if (delta && first === undefined) first = Math.round(performance.now() - t0);
      text += delta;
      if (data.usageMetadata) usage = data.usageMetadata;
    }
  }
  return { first, total: Math.round(performance.now() - t0), in: usage.promptTokenCount, out: usage.candidatesTokenCount, thoughts: usage.thoughtsTokenCount || 0, answer: plainAnswer(text).trim() };
}

const results: unknown[] = [];
for (let rep = 0; rep < Number(reps || 1); rep++) {
  for (const input of requests) {
    for (const spec of specs) {
      const [model, thinking = "LOW"] = spec.split(":");
      const result = await run(model, thinking, input);
      results.push({ rep, model, thinking, intent: input.intent, book: input.bookTitle, selection: input.selectedText.slice(0, 60), ...result });
      console.log(rep, model, thinking, input.intent, "error" in result ? result.error : `first=${result.first} total=${result.total} out=${result.out} th=${result.thoughts}`);
    }
  }
}
writeFileSync(out, JSON.stringify(results, null, 2));
