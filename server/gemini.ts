import { INTENTS, type Intent } from "../shared/chips";
import {
  estimateTokens,
  summaryPrompt,
  summarySystemPrompt,
  systemPrompt,
  userPrompt,
  STORY_MAX,
  SUMMARY_SOURCE_MAX,
  SURROUNDING_MAX,
  type CompanionRequest,
  type SummaryRequest,
} from "../shared/prompts";

/** Current regular Flash model (Gemini API model list, December 2026). Override with VELLUM_GEMINI_MODEL. */
export const DEFAULT_MODEL = "gemini-3.8-flash";
export const MODEL = (process.env.VELLUM_GEMINI_MODEL || DEFAULT_MODEL).trim();
const ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(MODEL)}`;
/** MINIMAL by default; VELLUM_GEMINI_THINKING=off omits thinkingConfig for models that reject it. */
const THINKING = (process.env.VELLUM_GEMINI_THINKING || "MINIMAL").trim();

function generationConfig(temperature: number, maxOutputTokens: number) {
  return THINKING.toLowerCase() === "off"
    ? { temperature, maxOutputTokens }
    : { temperature, maxOutputTokens, thinkingConfig: { thinkingLevel: THINKING.toUpperCase() } };
}
const cache = new Map<string, string>();
const summaries = new Map<string, string>();
const encoder = new TextEncoder();
const logTokens = process.env.NODE_ENV !== "production" || process.env.VELLUM_LOG_TOKENS === "1";

/** Vellum's own key first; GEMINI_API_KEY is the conventional fallback for deploys. */
export function apiKey(): string | undefined {
  return process.env.VELLUM_GEMINI_API_KEY?.trim() || process.env.GEMINI_API_KEY?.trim() || undefined;
}

export function keySource(): string {
  return process.env.VELLUM_GEMINI_API_KEY?.trim() ? "VELLUM_GEMINI_API_KEY" : process.env.GEMINI_API_KEY?.trim() ? "GEMINI_API_KEY" : "none";
}

function log(kind: string, estimated: number, actual?: number) {
  if (logTokens) console.log(`[tokens] ${kind} est_in=${estimated}${actual ? ` gemini_in=${actual}` : ""}`);
}

export function companionResponse(raw: unknown): Response {
  const input = normalize(raw);
  if (!input) return json({ message: "The companion needs a book and a question." }, 400);
  const system = systemPrompt();
  const prompt = userPrompt(input);
  const estimated = estimateTokens(system, prompt);
  const cacheKey = `${system}\n${prompt}`;
  const stream = new ReadableStream({
    async start(controller) {
      const send = (data: unknown) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
      try {
        const cached = cache.get(cacheKey);
        if (cached) {
          for (const part of chunks(cached)) send({ delta: part });
          send({ done: true, cached: true, inputTokens: 0, estimatedTokens: estimated });
          return;
        }
        const key = apiKey();
        if (!key) {
          send({ error: "AI not configured." });
          return;
        }
        const response = await fetch(`${ENDPOINT}:streamGenerateContent?alt=sse`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-goog-api-key": key },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: system }] },
            contents: [{ role: "user", parts: [{ text: prompt }] }],
            generationConfig: generationConfig(0.4, 400),
          }),
        });
        if (!response.ok || !response.body) {
          send({ error: response.status === 429 ? "The companion is busy. Try again in a moment." : response.status === 401 || response.status === 403 ? "The AI key was rejected. Check VELLUM_GEMINI_API_KEY." : "The companion could not answer just now." });
          return;
        }
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let full = "";
        let promptTokens = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";
          for (const line of lines) {
            const parsed = parseLine(line);
            if (parsed.promptTokens) promptTokens = parsed.promptTokens;
            if (!parsed.delta) continue;
            full += parsed.delta;
            send({ delta: parsed.delta });
          }
        }
        if (full.trim()) {
          cache.set(cacheKey, full);
          if (cache.size > 200) cache.delete(cache.keys().next().value!);
        }
        log(`companion:${input.intent}`, estimated, promptTokens);
        send({ done: true, inputTokens: promptTokens || estimated, estimatedTokens: estimated });
      } catch {
        send({ error: "The companion could not be reached." });
      } finally {
        controller.close();
      }
    },
  });
  return new Response(stream, {
    headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" },
  });
}

/** One short summary of a finished chapter. Cached here and on the device. */
export async function summaryResponse(raw: unknown): Promise<Response> {
  const input = normalizeSummary(raw);
  if (!input) return json({ message: "A summary needs a book and a chapter." }, 400);
  const system = summarySystemPrompt();
  const prompt = summaryPrompt(input);
  const estimated = estimateTokens(system, prompt);
  const cacheKey = `${system}\n${prompt}`;
  const hit = summaries.get(cacheKey);
  if (hit) return json({ summary: hit, cached: true, inputTokens: 0, estimatedTokens: estimated }, 200);
  const key = apiKey();
  if (!key) return json({ message: "AI not configured." }, 503);
  try {
    const response = await fetch(`${ENDPOINT}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: generationConfig(0.2, 200),
      }),
    });
    if (!response.ok) return json({ message: response.status === 401 || response.status === 403 ? "The AI key was rejected." : "The summary could not be made just now." }, 502);
    const body = await response.json() as GeminiChunk;
    const summary = textOf(body).trim();
    const promptTokens = body.usageMetadata?.promptTokenCount || 0;
    log("summary", estimated, promptTokens);
    if (!summary) return json({ message: "The summary came back empty." }, 502);
    summaries.set(cacheKey, summary);
    if (summaries.size > 500) summaries.delete(summaries.keys().next().value!);
    return json({ summary, inputTokens: promptTokens || estimated, estimatedTokens: estimated }, 200);
  } catch {
    return json({ message: "The summary service could not be reached." }, 502);
  }
}

type GeminiChunk = {
  candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[];
  usageMetadata?: { promptTokenCount?: number };
};

function textOf(json: GeminiChunk): string {
  return (json.candidates?.[0]?.content?.parts || []).filter((part) => part.text && !part.thought).map((part) => part.text).join("");
}

function parseLine(line: string): { delta: string; promptTokens?: number } {
  const trimmed = line.trim();
  if (!trimmed.startsWith("data:")) return { delta: "" };
  const payload = trimmed.slice(5).trim();
  if (!payload || payload === "[DONE]") return { delta: "" };
  try {
    const json = JSON.parse(payload) as GeminiChunk;
    return { delta: textOf(json), promptTokens: json.usageMetadata?.promptTokenCount };
  } catch {
    return { delta: "" };
  }
}

function normalize(raw: unknown): CompanionRequest | null {
  if (!raw || typeof raw !== "object") return null;
  const body = raw as Partial<CompanionRequest>;
  if (!body.bookTitle || !body.intent || !INTENTS.includes(body.intent as Intent)) return null;
  return {
    intent: body.intent,
    bookTitle: String(body.bookTitle).slice(0, 200),
    bookAuthor: String(body.bookAuthor || "").slice(0, 200),
    chapterTitle: String(body.chapterTitle || "").slice(0, 200),
    selectedText: String(body.selectedText || "").slice(0, 1200),
    surroundingText: String(body.surroundingText || "").slice(0, SURROUNDING_MAX + 200),
    storySoFar: body.storySoFar ? String(body.storySoFar).slice(0, STORY_MAX + 200) : undefined,
    question: body.question ? String(body.question).slice(0, 500) : undefined,
  };
}

function normalizeSummary(raw: unknown): SummaryRequest | null {
  if (!raw || typeof raw !== "object") return null;
  const body = raw as Partial<SummaryRequest>;
  if (!body.bookTitle || !body.chapterText) return null;
  return {
    bookTitle: String(body.bookTitle).slice(0, 200),
    bookAuthor: String(body.bookAuthor || "").slice(0, 200),
    chapterTitle: String(body.chapterTitle || "").slice(0, 200),
    chapterText: String(body.chapterText).slice(0, SUMMARY_SOURCE_MAX + 200),
    previous: body.previous ? String(body.previous).slice(0, STORY_MAX + 200) : undefined,
  };
}

function chunks(text: string): string[] {
  const parts: string[] = [];
  for (let i = 0; i < text.length; i += 24) parts.push(text.slice(i, i + 24));
  return parts;
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
