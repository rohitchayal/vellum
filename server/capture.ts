import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Context, Hono } from "hono";
import { classify, inboxCard, type InboxInput } from "../shared/inbox";
import type { Fields } from "../shared/sync";
import { peekLink } from "./article";
import type { Store } from "./store";

/**
 * Capture from outside the app (the iOS Shortcut): POST /api/capture with a per-device key as a Bearer token.
 * A URL, text or an image becomes an Inbox card in the Vault, written into the store like any synced edit.
 * Keys are made, listed and revoked from the app (behind the login); the server keeps only a hash of each.
 * Key values are never logged.
 */
const PREFIX = "vc_";
export const MAX_IMAGE = 15 * 1024 * 1024;
const MAX_TEXT = 20_000;

type TokenRow = { id: string; label: string; hash: string; created_at: number; last_used_at: number | null; uses: number; revoked_at: number | null };

const hash = (secret: string) => createHash("sha256").update(`vellum-capture:${secret}`).digest("hex");
export const newCardId = () => `n-${Date.now().toString(36)}${randomBytes(4).toString("hex")}`;

export function makeToken(store: Store, label: string): { id: string; token: string } {
  const id = randomBytes(6).toString("hex");
  const secret = randomBytes(24).toString("base64url");
  store.db.prepare("INSERT INTO capture_tokens (id, label, hash, created_at) VALUES (?, ?, ?, ?)").run(id, label, hash(secret), Date.now());
  return { id, token: `${PREFIX}${id}.${secret}` };
}

export function checkToken(store: Store, header: string | undefined): TokenRow | null {
  const raw = (header || "").replace(/^Bearer\s+/i, "").trim();
  if (!raw.startsWith(PREFIX)) return null;
  const [id, secret] = raw.slice(PREFIX.length).split(".");
  if (!id || !secret || !/^[a-f0-9]{12}$/.test(id)) return null;
  const row = store.db.prepare("SELECT * FROM capture_tokens WHERE id = ?").get(id) as TokenRow | undefined;
  if (!row || row.revoked_at) return null;
  const a = Buffer.from(row.hash, "hex");
  const b = Buffer.from(hash(secret), "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return row;
}

const hits = new Map<string, number[]>();
function allow(key: string, perMinute = 20): boolean {
  const now = Date.now();
  const recent = (hits.get(key) || []).filter((time) => now - time < 60_000);
  recent.push(now);
  hits.set(key, recent);
  return recent.length <= perMinute;
}

type Incoming = { url?: string; text?: string; note?: string; as?: string; image?: { bytes: Uint8Array; mime: string } };

async function readIncoming(c: Context): Promise<Incoming | null> {
  const type = (c.req.header("content-type") || "").toLowerCase();
  if (type.startsWith("image/")) {
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    return { image: { bytes, mime: type.split(";")[0] }, note: c.req.query("note") || undefined };
  }
  if (type.includes("multipart/form-data") || type.includes("application/x-www-form-urlencoded")) {
    const form = await c.req.parseBody().catch(() => null);
    if (!form) return null;
    const pick = (name: string) => (typeof form[name] === "string" ? (form[name] as string) : undefined);
    const file = ["image", "file", "photo"].map((name) => form[name]).find((value) => value instanceof File) as File | undefined;
    const input = pick("input");
    return {
      url: pick("url"),
      text: pick("text") ?? input,
      note: pick("note") || pick("comment"),
      as: pick("as"),
      image: file ? { bytes: new Uint8Array(await file.arrayBuffer()), mime: file.type || "image/jpeg" } : undefined,
    };
  }
  if (type.includes("json")) {
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) return null;
    const str = (value: unknown) => (typeof value === "string" ? value : Array.isArray(value) ? value.filter((v) => typeof v === "string").join("\n") : undefined);
    return { url: str(body.url), text: str(body.text) ?? str(body.input), note: str(body.note) || str(body.comment), as: str(body.as) };
  }
  // Plain text body (what "Get Contents of URL" sends with a File/Text body).
  const text = await c.req.text().catch(() => "");
  return { text, as: c.req.query("as") || undefined, note: c.req.query("note") || undefined };
}

export const MIME_OF: Record<string, string> = { jpg: "image/jpeg", png: "image/png", heic: "image/heic", heif: "image/heif", webp: "image/webp", gif: "image/gif" };

export function extOf(mime: string): string | null {
  if (mime === "image/jpeg" || mime === "image/jpg") return "jpg";
  if (mime === "image/png") return "png";
  if (mime === "image/heic") return "heic";
  if (mime === "image/heif") return "heif";
  if (mime === "image/webp") return "webp";
  if (mime === "image/gif") return "gif";
  return null;
}

/** One shared or pasted thing becomes an Inbox card (and its image file), written like a synced edit. */
export async function keepIncoming(store: Store, incoming: Incoming, from?: string): Promise<{ status: number; body: Record<string, unknown> }> {

  const id = newCardId();
  const now = Date.now();
  const note = incoming.note?.trim().slice(0, 4000) || undefined;
  let input: InboxInput | null = null;
  let extra: Record<string, unknown> = {};

  if (incoming.image && incoming.image.bytes.length) {
    if (incoming.image.bytes.length > MAX_IMAGE) return { status: 413, body: { message: "That image is too large (15 MB at most)." } };
    const ext = extOf(incoming.image.mime);
    if (!ext) return { status: 415, body: { message: "That kind of image cannot be kept (JPEG, PNG, HEIC, WebP or GIF)." } };
    const name = `image.${ext}`;
    store.putFile(id, name, incoming.image.bytes);
    input = { kind: "image", text: "", note };
    extra = { image: name, imageMime: MIME_OF[ext] };
  } else {
    const raw = (incoming.url || incoming.text || "").trim().slice(0, MAX_TEXT);
    if (!raw) return { status: 400, body: { message: "Nothing came through. Share a link, some text or an image." } };
    // Shared text was selected somewhere else, so it reads as a quote; "as": "idea" (e.g. a dictated Shortcut) keeps it as a thought.
    // Apps often share "Title https://…" or "Look at this\nhttps://…": one address and a few words is a link.
    const urls = raw.match(/https?:\/\/[^\s<>"]+/gi) || [];
    const lone = !incoming.url && urls.length === 1 && raw.length - urls[0].length <= 200 ? urls[0].replace(/[).,;!?]+$/, "") : "";
    const guess = incoming.url || lone ? classify(incoming.url || lone) : classify(raw, incoming.as !== "idea");
    if (!guess) return { status: 400, body: { message: "Nothing came through." } };
    if (guess.kind === "link") {
      try {
        const peek = await peekLink(guess.url, { allowPrivate: process.env.VELLUM_ALLOW_PRIVATE_FETCH === "1" });
        input = { kind: "link", text: peek.title, url: peek.url, siteName: peek.siteName, excerpt: peek.excerpt, readable: peek.readable, note };
      } catch {
        input = { kind: "link", text: guess.url, url: guess.url, readable: false, note };
      }
    } else if (guess.kind === "quote") {
      input = { kind: "quote", text: guess.text, attribution: guess.attribution, note };
    } else {
      input = { kind: "idea", text: guess.text, note };
    }
  }

  const card = { ...inboxCard(input, id, now), ...extra, ...(from ? { capturedFrom: from } : {}) };
  const f: Fields = {};
  for (const [name, value] of Object.entries(card)) if (name !== "id" && value !== undefined) f[name] = [value, now];
  store.apply([{ kind: "highlight", id, f }], now);
  const what = input.kind === "link" ? `Link kept: ${input.text}` : input.kind === "image" ? "Image kept" : input.kind === "quote" ? "Quote kept" : "Idea kept";
  return { status: 201, body: { ok: true, id, kind: input.kind, ...(extra.image ? { image: extra.image } : {}), message: `${what} · in your Vault inbox` } };
}

export function mountCapture(app: Hono, store: Store | null) {
  // Keys: behind the app's login (the gate lets only POST /api/capture through without a session).
  app.get("/api/capture/tokens", (c) => {
    if (!store) return c.json({ tokens: [], enabled: false });
    const rows = store.db.prepare("SELECT id, label, created_at, last_used_at, uses FROM capture_tokens WHERE revoked_at IS NULL ORDER BY created_at DESC").all();
    return c.json({ enabled: true, tokens: rows });
  });
  app.post("/api/capture/tokens", async (c) => {
    if (!store) return c.json({ message: "Capture needs the cloud store." }, 503);
    const body = (await c.req.json().catch(() => ({}))) as { label?: string };
    const label = String(body.label || "iPhone").trim().slice(0, 60) || "iPhone";
    const count = (store.db.prepare("SELECT COUNT(*) AS n FROM capture_tokens WHERE revoked_at IS NULL").get() as { n: number }).n;
    if (count >= 20) return c.json({ message: "Too many keys. Revoke one first." }, 400);
    const made = makeToken(store, label);
    return c.json({ id: made.id, label, token: made.token }, 201, { "cache-control": "no-store" });
  });
  app.delete("/api/capture/tokens/:id", (c) => {
    if (!store) return c.json({ message: "Capture needs the cloud store." }, 503);
    const changed = store.db.prepare("UPDATE capture_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").run(Date.now(), c.req.param("id")).changes;
    return changed ? c.json({ ok: true }) : c.json({ message: "No such key." }, 404);
  });

  // An image pasted or picked in the Vault inbox (behind the login, unlike /api/capture).
  app.post("/api/inbox/image", async (c) => {
    if (!store) return c.json({ message: "Images need the cloud store." }, 503);
    if (Number(c.req.header("content-length") || 0) > MAX_IMAGE + 64 * 1024) return c.json({ message: "That image is too large (15 MB at most)." }, 413);
    const incoming = await readIncoming(c);
    if (!incoming?.image) return c.json({ message: "Send one image." }, 400);
    const kept = await keepIncoming(store, incoming);
    return c.json(kept.body, kept.status as 201);
  });

  app.post("/api/capture", async (c) => {
    if (!store) return c.json({ message: "Capture needs the cloud store." }, 503);
    const ip = c.req.header("x-forwarded-for") || "local";
    if (!allow(`ip:${ip}`, 40)) return c.json({ message: "Too many requests. Give it a moment." }, 429);
    const row = checkToken(store, c.req.header("authorization"));
    if (!row) return c.json({ message: "That capture key is not valid (it may have been revoked). Make a new one in Vellum › Vault › iPhone Shortcut." }, 401);
    if (!allow(`key:${row.id}`)) return c.json({ message: "Too many captures in a minute. Give it a moment." }, 429);
    if (Number(c.req.header("content-length") || 0) > MAX_IMAGE + 64 * 1024) return c.json({ message: "That is too large to keep (15 MB at most)." }, 413);
    const incoming = await readIncoming(c);
    if (!incoming) return c.json({ message: "Nothing came through. Share a link, some text or an image." }, 400);
    const kept = await keepIncoming(store, incoming, row.label);
    if (kept.status === 201) store.db.prepare("UPDATE capture_tokens SET last_used_at = ?, uses = uses + 1 WHERE id = ?").run(Date.now(), row.id);
    return c.json(kept.body, kept.status as 201);
  });
}
