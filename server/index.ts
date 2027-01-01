import "./env";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { gate } from "./auth";
import { APP_VERSION } from "../src/version";
import { readBuildVersion } from "../scripts/build-version";
import { ArticleError, fetchArticle, peekLink } from "./article";
import { mountSync } from "./sync";
import { MIME_OF, mountCapture } from "./capture";
import { PageJobs, mountPageJobs } from "./pageJobs";
import { backfillYouTubeTitles } from "./youtube";
import { migrateInboxTodos } from "./todo";
import { mountAdd } from "./add";
import "./pdf"; // shared PDFs go to the Library (sets the capture hook)
import { mountMail } from "./mail";
import { mountWeekly, startWeeklyScheduler } from "./weeklyEmail";
import { readFileSync } from "node:fs";
import { FILE_NAME, ID_NAME } from "../shared/sync";
import { Store } from "./store";
import { EmbedWorker, VectorStore, mountMeaning, MODEL as EMBED_MODEL_NAME, DIMS as EMBED_DIMS_COUNT } from "./meaning";
import { TagSuggestionWorker } from "./tagSuggestions";
import { companionResponse, keySource, MODEL, ocrResponse, routeFor, scanImage, scanMarks, summaryResponse, transcribeAudio, VOICE_MAX_BYTES, warm } from "./gemini";

/** Requests per minute per IP across the API (VELLUM_RATE_LIMIT, default 30). */
const RATE_LIMIT = Number(process.env.VELLUM_RATE_LIMIT) || 30;

const prod = process.env.NODE_ENV === "production";
const port = Number(process.env.PORT) || (prod ? 4731 : 4732);
const app = new Hono();
const hits = new Map<string, number[]>();
// The durable store is on when VELLUM_DATA_DIR is set (the hosted deploy sets it); dev and the plain test servers stay local-only.
const store = process.env.VELLUM_DATA_DIR ? new Store(process.env.VELLUM_DATA_DIR) : null;

/** Hosted gate (VELLUM_PASSWORD) and a daily cap on calls that reach Gemini (VELLUM_DAILY_CAP, 0 = no cap). */
app.use("*", gate);
const DAILY_CAP = Number(process.env.VELLUM_DAILY_CAP) || 0;
let capDay = "";
let capUsed = 0;
function underDailyCap(): boolean {
  if (!DAILY_CAP) return true;
  const day = new Date().toISOString().slice(0, 10);
  if (day !== capDay) {
    capDay = day;
    capUsed = 0;
  }
  if (capUsed >= DAILY_CAP) return false;
  capUsed += 1;
  return true;
}
const CAP_MESSAGE = "The daily AI limit is reached. It resets at 01:00 Paris time.";

mountSync(app, store);
mountCapture(app, store);
// Page photos read in the background (a queue in the same database).
const pageJobs = store ? new PageJobs(store) : null;
mountPageJobs(app, pageJobs);
pageJobs?.kick(2000);
// Inbox YouTube links saved as "- YouTube" get the real video title (once; only those titles change).
// The Inbox as a to-do pile: every Library article under 95% gets its Inbox card (additive, idempotent).
if (store) {
  try {
    const made = migrateInboxTodos(store);
    if (made) console.info(`inbox: made ${made} to-do cards for saved articles`);
  } catch (error) {
    console.warn("inbox: to-do migration failed:", error instanceof Error ? error.message : "error");
  }
}
if (store) setTimeout(() => void backfillYouTubeTitles(store).catch(() => undefined), 5000);
mountAdd(app, store);
mountMail(app, store);
mountWeekly(app, store);
// Weekly recap email (off unless VELLUM_WEEKLY_EMAIL=1).
if (store) startWeeklyScheduler(store);

// Search by meaning: vectors for every Vault entry, made in the background whenever notes change (and once at start-up, which is the backfill).
const vectors = store && process.env.VELLUM_EMBED !== "0" ? new VectorStore(process.env.VELLUM_DATA_DIR!) : null;
const embedder = store && vectors ? new EmbedWorker(store, vectors) : null;
// Hashtag suggestions use the stored vectors; one worker serves every synced device.
const tagSuggester = store && vectors ? new TagSuggestionWorker(store, vectors, null, true, EMBED_MODEL_NAME + ":" + EMBED_DIMS_COUNT) : null;
if (store && embedder) {
  store.onChange = () => { embedder.poke(); tagSuggester?.poke(); };
  embedder.poke(Number(process.env.VELLUM_EMBED_START_MS ?? 8000));
  if (tagSuggester) {
    embedder.onDone = () => tagSuggester.poke(1000);
    tagSuggester.poke(Number(process.env.VELLUM_EMBED_START_MS ?? 8000) + 1000);
  }
}
mountMeaning(app, vectors, embedder);

// The running version: an installed app that was only resumed asks this to learn a newer one is out.
app.get("/api/version", (c) => {
  c.header("cache-control", "no-store");
  // Read the same generated file the browser receives, so the API and served app cannot drift.
  return c.json({ version: (prod ? readBuildVersion("./dist") : null) ?? APP_VERSION });
});

app.get("/api/health", (c) =>
  c.json({
    ok: true,
    model: MODEL,
    models: Object.fromEntries(["meaning", "explain", "example", "author-intent", "learn", "followup", "freeform", "summary", "ocr", "marks"].map((intent) => [intent, routeFor(intent).model])),
    companion: keySource() !== "none",
    sync: Boolean(store),
  }),
);

// Called when the reader selects text: opens the connection to Gemini, sends nothing to it.
app.post("/api/warm", async (c) => {
  if (keySource() === "none") return c.body(null, 204);
  void warm();
  return c.body(null, 204);
});

app.post("/api/companion", async (c) => {
  const ip = c.req.header("x-forwarded-for") || "local";
  if (!allow(ip)) return c.json({ message: "Too many questions. Give it a moment." }, 429);
  if (!underDailyCap()) return c.json({ message: CAP_MESSAGE }, 429);
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ message: "The companion could not read that question." }, 400);
  }
  return companionResponse(body);
});

app.post("/api/ocr", async (c) => {
  const ip = c.req.header("x-forwarded-for") || "local";
  if (!allow(ip)) return c.json({ message: "Too many requests. Give it a moment." }, 429);
  if (!underDailyCap()) return c.json({ message: CAP_MESSAGE }, 429);
  const body = await c.req.json().catch(() => null);
  return ocrResponse(body);
});

app.post("/api/summary", async (c) => {
  const ip = c.req.header("x-forwarded-for") || "local";
  if (!allow(ip)) return c.json({ message: "Too many requests. Give it a moment." }, 429);
  if (!underDailyCap()) return c.json({ message: CAP_MESSAGE }, 429);
  const body = await c.req.json().catch(() => null);
  return summaryResponse(body);
});

// Read the text on a kept image (a book-page photo or a screenshot): on tap only, one small Flash-Lite call.
app.post("/api/scan", async (c) => {
  const ip = c.req.header("x-forwarded-for") || "local";
  if (!allow(ip)) return c.json({ message: "Too many requests. Give it a moment." }, 429);
  if (!underDailyCap()) return c.json({ message: CAP_MESSAGE }, 429);
  if (!store) return c.json({ message: "Reading images needs the cloud store." }, 503);
  const body = (await c.req.json().catch(() => null)) as { id?: string; name?: string } | null;
  const id = String(body?.id || "");
  const name = String(body?.name || "");
  if (!ID_NAME.test(id) || !FILE_NAME.test(name)) return c.json({ message: "Which image?" }, 400);
  const info = store.fileInfo(id, name);
  if (!info) return c.json({ message: "That image is not on the server yet. Try again after it syncs." }, 404);
  const ext = name.split(".").pop()!.toLowerCase();
  const result = await scanImage(new Uint8Array(readFileSync(info.path)), MIME_OF[ext] || "");
  return c.json(result.body, result.status as 200);
});

// A photo of a paper page with underlines and circled words: one call, one highlight per underline.
app.post("/api/scan-marks", async (c) => {
  const ip = c.req.header("x-forwarded-for") || "local";
  if (!allow(ip)) return c.json({ message: "Too many requests. Give it a moment." }, 429);
  if (!underDailyCap()) return c.json({ message: CAP_MESSAGE }, 429);
  if (!store) return c.json({ message: "Reading images needs the cloud store." }, 503);
  const body = (await c.req.json().catch(() => null)) as { id?: string; name?: string } | null;
  const id = String(body?.id || "");
  const name = String(body?.name || "");
  if (!ID_NAME.test(id) || !FILE_NAME.test(name)) return c.json({ message: "Which image?" }, 400);
  const info = store.fileInfo(id, name);
  if (!info) return c.json({ message: "That image is not on the server yet. Try again after it syncs." }, 404);
  const ext = name.split(".").pop()!.toLowerCase();
  const result = await scanMarks(new Uint8Array(readFileSync(info.path)), MIME_OF[ext] || "");
  return c.json(result.body, result.status as 200);
});

// A voice note: the recording is kept in the file store (when there is one) and transcribed on the server.
// The client also queues the file through sync, so a recording made offline still reaches the server later.
app.post("/api/transcribe", async (c) => {
  const ip = c.req.header("x-forwarded-for") || "local";
  if (!allow(ip)) return c.json({ message: "Too many requests. Give it a moment." }, 429);
  if (!underDailyCap()) return c.json({ message: CAP_MESSAGE }, 429);
  // Dictation is transcribed in memory and returned to the comment. No audio is stored.
  if (c.req.query("mode") === "dictation") {
    if (Number(c.req.header("content-length") || 0) > VOICE_MAX_BYTES + 64 * 1024) return c.json({ message: "That recording is too long." }, 413);
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    const result = await transcribeAudio(bytes, c.req.header("content-type") || "");
    return c.json(result.body, result.status as 200);
  }
  const id = c.req.query("id") || "";
  const name = c.req.query("name") || "";
  if (!ID_NAME.test(id) || !FILE_NAME.test(name) || !/^voice-[a-z0-9]+\.(m4a|webm|ogg|aac|mp3|wav)$/.test(name)) return c.json({ message: "Which recording?" }, 400);
  if (Number(c.req.header("content-length") || 0) > VOICE_MAX_BYTES + 64 * 1024) return c.json({ message: "That recording is too long." }, 413);
  let bytes = new Uint8Array(await c.req.arrayBuffer());
  const mime = c.req.header("content-type") || "";
  if (store) {
    if (bytes.length) {
      if (bytes.length > VOICE_MAX_BYTES) return c.json({ message: "That recording is too long." }, 413);
      store.putFile(id, name, bytes);
    } else {
      // Sent before: read it back from the store.
      const info = store.fileInfo(id, name);
      if (!info) return c.json({ message: "That recording is not on the server yet." }, 404);
      bytes = new Uint8Array(readFileSync(info.path));
    }
  }
  const result = await transcribeAudio(bytes, mime);
  return c.json(result.body, result.status as 200);
});

// A link pasted into the Vault inbox: title and site only (no AI).
app.post("/api/peek", async (c) => {
  const ip = c.req.header("x-forwarded-for") || "local";
  if (!allow(ip)) return c.json({ message: "Too many requests. Give it a moment." }, 429);
  const body = await c.req.json().catch(() => null) as { url?: string } | null;
  try {
    return c.json(await peekLink(body?.url || "", { allowPrivate: process.env.VELLUM_ALLOW_PRIVATE_FETCH === "1" }));
  } catch (error) {
    if (error instanceof ArticleError) return c.json({ message: error.message }, error.status as 400);
    return c.json({ message: "That link could not be read." }, 500);
  }
});

app.post("/api/article", async (c) => {
  const ip = c.req.header("x-forwarded-for") || "local";
  if (!allow(ip)) return c.json({ message: "Too many requests. Give it a moment." }, 429);
  const body = await c.req.json().catch(() => null) as { url?: string } | null;
  try {
    const article = await fetchArticle(body?.url || "", { allowPrivate: process.env.VELLUM_ALLOW_PRIVATE_FETCH === "1" });
    return c.json(article);
  } catch (error) {
    if (error instanceof ArticleError) return c.json({ message: error.message }, error.status as 400);
    return c.json({ message: "That page could not be turned into an article." }, 500);
  }
});

if (prod) {
  // The HTML, the service worker and the manifest are always revalidated (a stale index.html would keep an old app);
  // hashed build files never change, so they are cached for good.
  app.use("/*", async (c, next) => {
    await next();
    const path = new URL(c.req.url).pathname;
    if (c.res.headers.get("cache-control")) return;
    if (path.startsWith("/assets/")) c.res.headers.set("cache-control", "public, max-age=31536000, immutable");
    else if (!/\.[a-z0-9]+$/i.test(path) || /\.(html|webmanifest)$/.test(path) || path === "/sw.js") c.res.headers.set("cache-control", "no-cache");
  });
  app.use("/*", serveStatic({ root: "./dist" }));
  app.get("*", serveStatic({ root: "./dist", path: "index.html" }));
}

serve({ fetch: app.fetch, port, hostname: process.env.HOST || "0.0.0.0" }, () => {
  if (store) console.log(`Store: ${process.env.VELLUM_DATA_DIR} (${JSON.stringify(store.counts())})`);
  console.log(`Vellum listening on ${port} · AI model ${MODEL} (meaning/explain/example ${routeFor("meaning").model}, author/learn ${routeFor("learn").model}) · key from ${keySource()}`);
});

function allow(ip: string): boolean {
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter((time) => now - time < 60_000);
  if (recent.length >= RATE_LIMIT) {
    hits.set(ip, recent);
    return false;
  }
  recent.push(now);
  hits.set(ip, recent);
  return true;
}
