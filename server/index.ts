import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { companionResponse } from "./gemini";

const prod = process.env.NODE_ENV === "production";
const port = Number(process.env.PORT) || (prod ? 4731 : 4732);
const app = new Hono();
const hits = new Map<string, number[]>();

app.get("/api/health", (c) =>
  c.json({
    ok: true,
    model: "gemini-3.5-flash-lite",
    companion: Boolean(process.env.GEMINI_API_KEY || process.env.GEMINI_KEY_LIVE_NEW),
  }),
);

app.post("/api/companion", async (c) => {
  const ip = c.req.header("x-forwarded-for") || "local";
  if (!allow(ip)) return c.json({ message: "Too many questions. Give it a moment." }, 429);
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ message: "The companion could not read that question." }, 400);
  }
  return companionResponse(body);
});

if (prod) {
  app.use("/*", serveStatic({ root: "./dist" }));
  app.get("*", serveStatic({ root: "./dist", path: "index.html" }));
}

serve({ fetch: app.fetch, port, hostname: "0.0.0.0" }, () => {
  console.log(`Vellum listening on ${port}`);
});

function allow(ip: string): boolean {
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter((time) => now - time < 60_000);
  if (recent.length >= 30) {
    hits.set(ip, recent);
    return false;
  }
  recent.push(now);
  hits.set(ip, recent);
  return true;
}
