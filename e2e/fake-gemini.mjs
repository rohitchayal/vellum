// A stand-in for the Gemini API in tests: streams one word every 60 ms, so the
// streaming checks can see whether anything between upstream and screen batches.
import { createServer } from "node:http";

const WORDS = "Austen opens with a wry general rule and then lets the families of the neighbourhood show how little they really know about the young man they have already decided must want one of their daughters".split(" ");

// Page and screenshot scans (feature 5): a fixed page read back as JSON; the last request's image type is kept for checks.
const SCAN = {
  text: "A book read slowly is a different book. The margins fill with questions, the pages with small arguments.\n\nThe reader becomes a companion rather than a passenger, and the book becomes a conversation.\n\nNothing about this is fast, and that is the point.",
  title: "On Reading Slowly",
  author: "Ada Marlow",
  kind: "book",
};
let lastScan = null;
// Photos of marked paper pages: underlines with a circled word in the sentence, a margin circle with arrows, a margin remark.
const MARKS = [
  { underlines: [
    { id: "u1", text: "Habits are built one small decision at a time, and no decision is ever too small.", circled_words: ["habits"], comment: "" },
    { id: "u2", text: "Attention is the rarest and purest form of generosity.", circled_words: [], comment: "" },
    { id: "u3", text: "Slow reading is a form of listening, and listening is a form of love.", circled_words: [], comment: "re-read this!" },
  ], margin_circles: [{ word: "Focus", underline_ids: ["u2", "u3"] }], loose_circles: [], title: "On Reading Slowly", author: "Ada Marlow" },
  { underlines: [
    { id: "u1", text: "A system is more than the sum of its parts; it is the pattern of how they connect.", circled_words: ["system"], comment: "" },
    { id: "u2", text: "Habits compound the way interest does.", circled_words: ["Habits"], comment: "" },
  ], margin_circles: [], loose_circles: [], title: "", author: "" },
  { underlines: [{ id: "u1", text: "The margins fill with questions, the pages with small arguments.", circled_words: [], comment: "" }], margin_circles: [{ word: "margins", underline_ids: ["u1"] }], loose_circles: [], title: "", author: "" },
];
let marksCount = 0;
let marksFailAt = 0;
const marksDelay = Number(process.env.FAKE_MARKS_DELAY_MS || 0);
let scanCount = 0;
// Voice notes (feature 6): a fixed transcript, with a tag and a link as the prompt asks for them.
const TRANSCRIPT = "Margins are where the book argues back. #attention\n\nCompare this with [[The Quiet Art of Attention]] later.";
// The walkthrough screenshots set a transcript that fits their demo book (POST /__voice-text; an empty body resets).
let transcript = TRANSCRIPT;
let lastVoice = null;
let voiceCount = 0;


// Search by meaning: a small, deterministic stand-in for gemini-embedding-2. Words in the same concept group land on the same
// dimension ("scared" and "fear"), everything else hashes to a dimension, and a shared base component puts unrelated notes near
// 0.55 cosine like the real model does. POST /__embed-reset zeroes the counters; GET /__embed-count reads them.
const DIMS = 768;
const CONCEPTS = [
  "fear afraid scared anxious anxiety nervous terrified dread worry worried frightened",
  "fail failing failure flop flopped flopping mistake mistakes",
  "ship shipping shipped launch launching release publish publishing deliver",
  "money savings saving cash invest investing interest dividends wealth",
  "sleep rest nap tired bed insomnia",
  "slow slowly patient patience deliberate unhurried",
  "read reading reader books book",
  "cook cooking recipe recipes kitchen roast",
  "trip travel holiday passport journey",
];
const CONCEPT_OF = new Map(CONCEPTS.flatMap((group, i) => group.split(" ").map((word) => [word, i])));
const STOP = new Set("a an and are as at be but by for from i in is it of on or that the this to was with you my me".split(" "));
let embedDocs = 0;
let embedQueries = 0;
function hashWord(word) { let h = 2166136261; for (const ch of word) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return Math.abs(h); }
function embedText(raw) {
  const text = raw.replace(/^title: .*? \| text: /, "").replace(/^task: search result \| query: /, "").toLowerCase();
  const v = new Float64Array(DIMS);
  for (const word of text.match(/[a-z']+/g) || []) {
    if (STOP.has(word)) continue;
    const concept = CONCEPT_OF.get(word);
    if (concept !== undefined) v[concept] += 1;
    else v[CONCEPTS.length + (hashWord(word) % (DIMS - CONCEPTS.length - 1))] += 0.3;
  }
  let norm = Math.hypot(...v);
  if (!norm) { v[DIMS - 1] = 1; norm = 1; }
  const out = new Array(DIMS);
  for (let i = 0; i < DIMS; i++) out[i] = (0.67 * v[i]) / norm;
  out[DIMS - 2] += 0.74;
  const total = Math.hypot(...out);
  return out.map((x) => x / total);
}

createServer((req, res) => {
  if (req.method === "HEAD" || req.url === "/") { res.writeHead(200); res.end(); return; }
  if (req.url === "/__voice-last") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(lastVoice)); return; }
  if (req.url === "/__embed-count") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ docs: embedDocs, queries: embedQueries })); return; }
  if (req.url === "/__scan-last") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(lastScan)); return; }
  let body = "";
  req.on("data", (chunk) => { body += chunk; });
  req.on("end", () => {
    if (req.url === "/__voice-text") { transcript = body || TRANSCRIPT; res.writeHead(204); res.end(); return; }
    if (req.url === "/__marks-fail-at") { marksFailAt = Number(body) || 0; marksCount = 0; res.writeHead(204); res.end(); return; }
    if (req.url === "/__embed-reset") { embedDocs = 0; embedQueries = 0; res.writeHead(204); res.end(); return; }
    if (req.url.includes(":batchEmbedContents")) {
      const requests = JSON.parse(body).requests || [];
      embedDocs += requests.length;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ embeddings: requests.map((item) => ({ values: embedText(item.content.parts[0].text) })), usageMetadata: { promptTokenCount: requests.length * 20 } }));
      return;
    }
    if (req.url.includes(":embedContent")) {
      embedQueries += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ embedding: { values: embedText(JSON.parse(body).content.parts[0].text) } }));
      return;
    }
    if (req.url.includes(":streamGenerateContent")) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      let i = 0;
      const timer = setInterval(() => {
        if (i >= WORDS.length) {
          res.write(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: "." }] } }], usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: WORDS.length } })}\r\n\r\n`);
          clearInterval(timer);
          res.end();
          return;
        }
        res.write(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: (i ? " " : "") + WORDS[i] }] } }] })}\r\n\r\n`);
        i++;
      }, 60);
      return;
    }
    if (body.includes("VELLUM_TRANSCRIBE")) {
      const part = JSON.parse(body).contents[0].parts.find((item) => item.inlineData);
      voiceCount += 1;
      lastVoice = { count: voiceCount, mimeType: part.inlineData.mimeType, bytes: Buffer.from(part.inlineData.data, "base64").length, key: req.headers["x-goog-api-key"] === "fake-test-key" };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: transcript }] } }], usageMetadata: { promptTokenCount: 96 + 3 * 32, candidatesTokenCount: 24 } }));
      return;
    }
    if (body.includes("VELLUM_MARKS")) {
      // Photos of marked paper pages: a fixed reading per call (3 cycles), a slow answer, and an optional failure (POST /__marks-fail-at with the call number).
      marksCount += 1;
      const n = marksCount;
      setTimeout(() => {
        if (n === marksFailAt) { res.writeHead(500, { "content-type": "application/json" }); res.end(JSON.stringify({ error: { message: "fake failure" } })); return; }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(MARKS[(n - 1) % MARKS.length]) }] } }], usageMetadata: { promptTokenCount: 1500, candidatesTokenCount: 120 } }));
      }, marksDelay);
      return;
    }
    if (body.includes("VELLUM_SCAN")) {
      const part = JSON.parse(body).contents[0].parts.find((item) => item.inlineData);
      scanCount += 1;
      lastScan = { count: scanCount, mimeType: part.inlineData.mimeType, bytes: Buffer.from(part.inlineData.data, "base64").length, key: req.headers["x-goog-api-key"] === "fake-test-key" };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: "```json\n" + JSON.stringify(SCAN) + "\n```" }] } }], usageMetadata: { promptTokenCount: 1268, candidatesTokenCount: 74 } }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: "A short chapter summary." }] } }], usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 6 } }));
  });
}).listen(4798, "127.0.0.1");
