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
let scanCount = 0;
// Voice notes (feature 6): a fixed transcript, with a tag and a link as the prompt asks for them.
const TRANSCRIPT = "Margins are where the book argues back. #attention\n\nCompare this with [[The Quiet Art of Attention]] later.";
// The walkthrough screenshots set a transcript that fits their demo book (POST /__voice-text; an empty body resets).
let transcript = TRANSCRIPT;
let lastVoice = null;
let voiceCount = 0;

createServer((req, res) => {
  if (req.method === "HEAD" || req.url === "/") { res.writeHead(200); res.end(); return; }
  if (req.url === "/__voice-last") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(lastVoice)); return; }
  if (req.url === "/__scan-last") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(lastScan)); return; }
  let body = "";
  req.on("data", (chunk) => { body += chunk; });
  req.on("end", () => {
    if (req.url === "/__voice-text") { transcript = body || TRANSCRIPT; res.writeHead(204); res.end(); return; }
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
