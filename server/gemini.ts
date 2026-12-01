import { systemPrompt, userPrompt, type CompanionRequest } from "../shared/prompts";

const MODEL = "gemini-3.5-flash-lite";
const cache = new Map<string, string>();
const encoder = new TextEncoder();

export function companionResponse(raw: unknown): Response {
  const input = normalize(raw);
  if (!input) return json({ message: "The companion needs a book and a question." }, 400);
  const prompt = userPrompt(input);
  const cacheKey = `${systemPrompt()}\n${prompt}`;
  const stream = new ReadableStream({
    async start(controller) {
      const send = (data: unknown) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
      try {
        const cached = cache.get(cacheKey);
        if (cached) {
          for (const part of chunks(cached)) send({ delta: part });
          send({ done: true, cached: true });
          return;
        }
        const key = process.env.GEMINI_API_KEY || process.env.GEMINI_KEY_LIVE_NEW;
        if (!key) {
          send({ error: "AI not configured." });
          return;
        }
        const response = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:streamGenerateContent?alt=sse`,
          {
            method: "POST",
            headers: { "content-type": "application/json", "x-goog-api-key": key },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: systemPrompt() }] },
              contents: [{ role: "user", parts: [{ text: prompt }] }],
              generationConfig: {
                temperature: 0.4,
                maxOutputTokens: 400,
                thinkingConfig: { thinkingLevel: "MINIMAL" },
              },
            }),
          },
        );
        if (!response.ok || !response.body) {
          send({ error: response.status === 429 ? "The companion is busy. Try again in a moment." : "The companion could not answer just now." });
          return;
        }
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let full = "";
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";
          for (const line of lines) {
            const delta = deltaFrom(line);
            if (!delta) continue;
            full += delta;
            send({ delta });
          }
        }
        if (full.trim()) {
          cache.set(cacheKey, full);
          if (cache.size > 200) cache.delete(cache.keys().next().value!);
        }
        send({ done: true });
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

function deltaFrom(line: string): string {
  const trimmed = line.trim();
  if (!trimmed.startsWith("data:")) return "";
  const payload = trimmed.slice(5).trim();
  if (!payload || payload === "[DONE]") return "";
  try {
    const json = JSON.parse(payload) as { candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[] };
    return (json.candidates?.[0]?.content?.parts || []).filter((part) => part.text && !part.thought).map((part) => part.text).join("");
  } catch {
    return "";
  }
}

function normalize(raw: unknown): CompanionRequest | null {
  if (!raw || typeof raw !== "object") return null;
  const body = raw as Partial<CompanionRequest>;
  if (!body.bookTitle || !body.intent) return null;
  return {
    intent: body.intent,
    bookTitle: String(body.bookTitle).slice(0, 200),
    bookAuthor: String(body.bookAuthor || "").slice(0, 200),
    chapterTitle: String(body.chapterTitle || "").slice(0, 200),
    selectedText: String(body.selectedText || "").slice(0, 1200),
    surroundingText: String(body.surroundingText || "").slice(0, 2500),
    question: body.question ? String(body.question).slice(0, 500) : undefined,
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
