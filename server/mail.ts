import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Context, Hono } from "hono";
import PostalMime from "postal-mime";
import { parseHTML } from "linkedom";
import { hashColor } from "../src/spine/color";
import { inboxCard, type InboxInput } from "../shared/inbox";
import { cleanSubject, forwardedFrom, parseAddress, parseAllowlist, planMail, senderAllowed, senderLabel, words } from "../shared/mail";
import type { Fields } from "../shared/sync";
import { assertPublic, clean, extractArticle, peekLink } from "./article";
import { extOf, MAX_IMAGE, MIME_OF, newCardId } from "./capture";
import type { Store } from "./store";
import { handleWeeklyReply, type WeeklyDeps } from "./weeklyEmail";

/**
 * Email to Vellum. A message from an allowed sender to the private address becomes cards in the Vault Inbox:
 * a note (subject, then body), a link card (a message that is mostly one link), or an article in the library plus a
 * link card (a newsletter), and an image card for each picture attached.
 *
 * Two doors, both closed unless configured (env, server-side only):
 *  - POST /api/mail/agentmail   AgentMail webhook (Svix signature, VELLUM_AGENTMAIL_WEBHOOK_SECRET)
 *  - POST /api/mail/in          any relay (e.g. a Cloudflare Email Worker): Bearer VELLUM_MAIL_SECRET, raw MIME or JSON
 * Both check: the sender is on the allowlist (VELLUM_MAIL_ALLOW), the mail is for the private address
 * (VELLUM_MAIL_ADDRESS), and it has not been seen before. Anything else is dropped without an answer that says why.
 * Nothing here ever sends mail. Mail content and secrets are never logged.
 */

export type Attachment = { filename: string; contentType: string; size: number; inline: boolean; bytes?: Uint8Array; load?: () => Promise<Uint8Array | null> };
export type Mail = {
  key: string;
  from: string;
  to: string[];
  subject: string;
  text: string;
  html: string;
  headers: Record<string, string>;
  attachments: Attachment[];
};
export type MailResult = { status: "kept" | "duplicate" | "dropped"; reason?: string; cards: { id: string; kind: string; articleId?: string }[] };

const MAX_BODY = 30 * 1024 * 1024;
const MAX_IMAGES = 8;
export const ARTICLE_FILE = "article.html";

const config = () => {
  // One or more capture addresses, comma-separated. Settings shows the first (the easy one); the rest still work.
  const addresses = parseAllowlist(process.env.VELLUM_MAIL_ADDRESS);
  return {
    allow: parseAllowlist(process.env.VELLUM_MAIL_ALLOW),
    addresses,
    address: addresses[0] || "",
    secret: (process.env.VELLUM_MAIL_SECRET || "").trim(),
    svix: (process.env.VELLUM_AGENTMAIL_WEBHOOK_SECRET || "").trim(),
    apiKey: (process.env.VELLUM_AGENTMAIL_API_KEY || "").trim(),
    private: process.env.VELLUM_ALLOW_PRIVATE_FETCH === "1",
  };
};

const same = (a: string, b: string) => {
  const left = createHmac("sha256", "cmp").update(a).digest();
  const right = createHmac("sha256", "cmp").update(b).digest();
  return timingSafeEqual(left, right);
};

function ensureTable(store: Store) {
  store.db.exec("CREATE TABLE IF NOT EXISTS mail_seen (key TEXT PRIMARY KEY, at INTEGER NOT NULL, cards INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID;");
}

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Plain text of an HTML message (when it came without a text part). */
export function htmlToText(html: string): string {
  if (!html) return "";
  const { document } = parseHTML(`<!doctype html><html><body>${html.replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, "")}</body></html>`);
  for (const br of document.querySelectorAll("br")) br.replaceWith("\n");
  for (const block of document.querySelectorAll("p,div,tr,li,h1,h2,h3,h4,blockquote")) block.append("\n");
  return (document.body.textContent || "").replace(/[ \t]+/g, " ").replace(/\n[ \t]+/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** One line about an article: its first paragraph of real sentences (not the title or a heading), cut at a word. */
export function firstParagraph(text: string, title = "", max = 200): string {
  const blocks = text.split(/\n+/).map((line) => line.trim()).filter(Boolean);
  const pick = blocks.find((line) => line !== title && words(line) >= 8) || blocks.find((line) => line !== title) || "";
  if (pick.length <= max) return pick;
  return `${pick.slice(0, max).replace(/\s+\S*$/, "")}…`;
}

/** A newsletter's HTML as reader-safe article HTML: tracking pixels and unreachable inline images removed. */
export function newsletterHtml(html: string, text: string, base: string): string {
  // The forward banner a mail app puts on top ("---------- Forwarded message ---------", From/Date/To lines) is not the article.
  html = html
    .replace(/<div[^>]*class=["'][^"']*gmail_attr[^"']*["'][^>]*>[\s\S]*?<\/div>/gi, "")
    .replace(/-{5,}\s*Forwarded message\s*-{5,}/gi, "")
    .replace(/Begin forwarded message:/gi, "");
  let body = "";
  try {
    body = extractArticle(html, base).html;
  } catch { /* table-layout newsletters often defeat Readability: use the whole body below */ }
  if (!body || words(htmlToText(body)) < 80) {
    const { document } = parseHTML(`<!doctype html><html><body>${html.replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, "")}</body></html>`);
    for (const node of document.querySelectorAll("[width],[height]")) {
      if (node.tagName === "TABLE" || node.tagName === "TD") { node.removeAttribute("width"); node.removeAttribute("height"); }
    }
    body = clean(document.body.innerHTML);
  }
  body = body
    .replace(/<img\b[^>]*\b(?:width|height)\s*=\s*["']?[0-2]["']?(?:\s|\/|>)[^>]*>/gi, "")
    .replace(/<img\b[^>]*\bsrc\s*=\s*["'](?:cid:|data:)[^"']*["'][^>]*>/gi, "")
    .replace(/<img\b(?![^>]*\bsrc=)[^>]*>/gi, "");
  if (words(htmlToText(body)) < 40 && text) body = text.split(/\n{2,}/).map((p) => `<p>${escapeHtml(p.trim()).replace(/\n/g, "<br>")}</p>`).join("");
  return body;
}

function writeCard(store: Store, card: Record<string, unknown>, now: number) {
  const f: Fields = {};
  for (const [name, value] of Object.entries(card)) if (name !== "id" && value !== undefined) f[name] = [value, now];
  store.apply([{ kind: "highlight", id: String(card.id), f }], now);
}

/** Turn one accepted message into cards (and an article). Idempotent on mail.key. */
export async function keepMail(store: Store, mail: Mail, now = Date.now()): Promise<MailResult> {
  ensureTable(store);
  const cfg = config();
  const sender = parseAddress(mail.from);
  if (!sender || !senderAllowed(mail.from, cfg.allow)) return { status: "dropped", reason: "sender", cards: [] };
  if (cfg.addresses.length && !mail.to.some((to) => {
    const email = parseAddress(to)?.email;
    return Boolean(email && cfg.addresses.includes(email));
  })) return { status: "dropped", reason: "recipient", cards: [] };
  const hour = (store.db.prepare("SELECT COUNT(*) AS n FROM mail_seen WHERE at > ?").get(now - 3_600_000) as { n: number }).n;
  if (hour >= 100) return { status: "dropped", reason: "rate", cards: [] };
  const reserved = store.db.prepare("INSERT OR IGNORE INTO mail_seen (key, at) VALUES (?, ?)").run(createHash("sha256").update(mail.key).digest("hex"), now).changes;
  if (!reserved) return { status: "duplicate", cards: [] };

  const from = senderLabel(mail.from);
  const textFromHtml = mail.text.trim() ? "" : htmlToText(mail.html);
  const plan = planMail({ subject: mail.subject, text: mail.text, html: mail.html, headers: mail.headers, textFromHtml });
  const subject = cleanSubject(mail.subject);
  const cards: MailResult["cards"] = [];
  const keepCard = (input: InboxInput, extra: Record<string, unknown> = {}) => {
    const id = newCardId();
    writeCard(store, { ...inboxCard(input, id, now), ...extra, capturedFrom: from }, now);
    cards.push({ id, kind: input.kind, ...(typeof extra.articleId === "string" ? { articleId: extra.articleId } : {}) });
    return id;
  };

  try {
    let kept = false;
    if (plan.kind === "link") {
      try {
        const peek = await peekLink(plan.url, { allowPrivate: cfg.private });
        const bare = !peek.title || peek.title === peek.siteName || /^[a-z0-9.-]+\.[a-z]{2,}(?:\/\S*)?$/i.test(peek.title);
        const title = bare && plan.subject ? plan.subject : peek.title;
        const note = [title === plan.subject ? "" : plan.subject, plan.rest].filter(Boolean).join("\n\n");
        keepCard({ kind: "link", text: title, url: peek.url, siteName: peek.siteName, excerpt: peek.excerpt, readable: peek.readable, note });
        kept = true;
      } catch { /* not a usable web address: keep the words as a note below */ }
      if (!kept) { keepCard({ kind: "idea", text: [subject, plan.url].filter(Boolean).join("\n\n") }); kept = true; }
    } else if (plan.kind === "article") {
      const origin = forwardedFrom(mail.text) || sender;
      const siteName = (origin.name || origin.email.split("@")[1] || "Email").slice(0, 120);
      const base = `https://${origin.email.split("@")[1] || "mail.invalid"}/`;
      const body = newsletterHtml(mail.html, mail.text || textFromHtml, base);
      const title = subject || siteName;
      const html = `<h1>${escapeHtml(title)}</h1><p class="byline">${escapeHtml(siteName)}</p>${body}`;
      const id = `a-${createHash("sha256").update(`mail:${mail.key}`).digest("hex")}`;
      const bytes = new TextEncoder().encode(html);
      const chars = htmlToText(body).length;
      store.putFile(id, ARTICLE_FILE, bytes);
      const colors = hashColor(title);
      const record: Record<string, unknown> = {
        title,
        author: siteName,
        addedAt: now,
        wordCount: Math.round(chars / 5.5),
        color: colors.color,
        ink: colors.ink,
        progress: 0,
        spine: [{ href: ARTICLE_FILE, title, chars: chars || html.length }],
        toc: [{ title, href: ARTICLE_FILE, spineIndex: 0 }],
        kind: "article",
        siteName,
      };
      const f: Fields = {};
      for (const [name, value] of Object.entries(record)) f[name] = [value, now];
      store.apply([{ kind: "book", id, f }], now);
      const excerpt = firstParagraph(htmlToText(body), title);
      keepCard({ kind: "link", text: title, siteName, excerpt, readable: true }, { articleId: id });
      kept = true;
    } else {
      // A photo sent with only a subject: the subject goes on the photo, not on a card of its own.
      const photos = mail.attachments.some((file) => /^image\//i.test(file.contentType) && !(file.inline && file.size < 10 * 1024));
      if (plan.text === subject && photos) kept = false;
      else { keepCard({ kind: "idea", text: plan.text }); kept = true; }
    }

    let images = 0;
    for (const file of mail.attachments) {
      if (images >= MAX_IMAGES) break;
      if (!/^image\//i.test(file.contentType)) continue;
      // Small inline pictures are logos and signatures, not something sent on purpose.
      if (file.inline && file.size < 10 * 1024) continue;
      const ext = extOf(file.contentType.toLowerCase());
      if (!ext || file.size > MAX_IMAGE) continue;
      let bytes = file.bytes;
      if (!bytes && file.load) bytes = (await file.load().catch(() => null)) || undefined;
      if (!bytes?.length || bytes.length > MAX_IMAGE) continue;
      const id = newCardId();
      store.putFile(id, `image.${ext}`, bytes);
      writeCard(store, { ...inboxCard({ kind: "image", text: "", note: kept ? undefined : subject }, id, now), image: `image.${ext}`, imageMime: MIME_OF[ext], capturedFrom: from }, now);
      cards.push({ id, kind: "image" });
      images += 1;
    }
    // The photos could not be kept after all: do not lose the subject.
    if (!cards.length && plan.kind === "note" && plan.text) keepCard({ kind: "idea", text: plan.text });
    store.db.prepare("UPDATE mail_seen SET cards = ? WHERE key = ?").run(cards.length, createHash("sha256").update(mail.key).digest("hex"));
    return { status: "kept", cards };
  } catch (error) {
    // Let the sender's retry try again: forget that we saw it.
    store.db.prepare("DELETE FROM mail_seen WHERE key = ?").run(createHash("sha256").update(mail.key).digest("hex"));
    throw error;
  }
}

/** A raw message (what an Email Worker or any relay sends) → Mail. */
export async function mailFromMime(raw: Uint8Array, envelope: { from?: string; to?: string } = {}): Promise<Mail> {
  const parsed = await PostalMime.parse(raw);
  const headers: Record<string, string> = {};
  for (const h of parsed.headers || []) headers[h.key.toLowerCase()] = h.value;
  const from = envelope.from || (parsed.from?.address ? `${parsed.from.name || ""} <${parsed.from.address}>` : "");
  const to = envelope.to ? [envelope.to] : (parsed.to || []).map((a) => a.address || "").filter(Boolean);
  const key = parsed.messageId || createHash("sha256").update(raw).digest("hex");
  return {
    key: `mime:${key}`,
    from,
    to,
    subject: parsed.subject || "",
    text: parsed.text || "",
    html: parsed.html || "",
    headers,
    attachments: (parsed.attachments || []).map((a) => {
      const bytes = typeof a.content === "string" ? new TextEncoder().encode(a.content) : new Uint8Array(a.content);
      return { filename: a.filename || "", contentType: a.mimeType || "", size: bytes.length, inline: a.disposition === "inline", bytes };
    }),
  };
}

type Wire = { event_type?: string; event_id?: string; message?: Record<string, any> };

/** An AgentMail `message.received` event → Mail (fetching the body or attachments only from AgentMail's own signed links). */
export async function mailFromAgentMail(event: Wire, cfg = config()): Promise<Mail | null> {
  const m = event.message;
  if (event.event_type !== "message.received" || !m) return null;
  const labels: string[] = Array.isArray(m.labels) ? m.labels.map(String) : [];
  if (labels.some((label) => /spam|blocked|unauthenticated/i.test(label))) return null;
  let text = typeof m.text === "string" ? m.text : "";
  let html = typeof m.html === "string" ? m.html : "";
  if (!text && !html && typeof m.body_url === "string") {
    try {
      const url = new URL(m.body_url);
      if (url.protocol === "https:") {
        await assertPublic(url, cfg.private);
        const body = (await (await fetch(url, { signal: AbortSignal.timeout(15_000) })).json()) as { text?: string; html?: string };
        text = body.text || "";
        html = body.html || "";
      }
    } catch { /* the preview below still says something */ }
  }
  if (!text && !html && typeof m.preview === "string") text = m.preview;
  const attachments: Attachment[] = (Array.isArray(m.attachments) ? m.attachments : []).map((a: Record<string, any>) => ({
    filename: String(a.filename || ""),
    contentType: String(a.content_type || ""),
    size: Number(a.size) || 0,
    inline: a.content_disposition === "inline",
    load: cfg.apiKey && a.attachment_id && m.thread_id ? () => fetchAgentMailAttachment(cfg.apiKey, String(m.thread_id), String(a.attachment_id)) : undefined,
  }));
  return {
    key: `agentmail:${event.event_id || m.message_id}`,
    from: String(m.from || ""),
    to: (Array.isArray(m.to) ? m.to : []).map(String).concat(m.inbox_id ? [String(m.inbox_id)] : []),
    subject: String(m.subject || ""),
    text,
    html,
    headers: typeof m.headers === "object" && m.headers ? (m.headers as Record<string, string>) : {},
    attachments,
  };
}

async function fetchAgentMailAttachment(apiKey: string, threadId: string, attachmentId: string): Promise<Uint8Array | null> {
  const meta = await fetch(`https://api.agentmail.to/v0/threads/${encodeURIComponent(threadId)}/attachments/${encodeURIComponent(attachmentId)}`, { headers: { authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(15_000) });
  if (!meta.ok) return null;
  const { download_url: link } = (await meta.json()) as { download_url?: string };
  if (!link || !link.startsWith("https://")) return null;
  const file = await fetch(link, { signal: AbortSignal.timeout(30_000) });
  if (!file.ok) return null;
  const bytes = new Uint8Array(await file.arrayBuffer());
  return bytes.length > MAX_IMAGE ? null : bytes;
}

/** AgentMail signs webhooks with Svix: HMAC-SHA256 over "id.timestamp.body" with the base64 secret after "whsec_". */
export function svixValid(secret: string, headers: { id?: string; timestamp?: string; signature?: string }, body: string, now = Date.now()): boolean {
  const { id, timestamp, signature } = headers;
  const stamp = Number(timestamp);
  if (!secret || !id || !signature || !Number.isFinite(stamp) || Math.abs(now / 1000 - stamp) > 300) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64");
  return signature.split(" ").some((part) => {
    const [version, value] = part.split(",");
    return version === "v1" && Boolean(value) && same(value, expected);
  });
}

const hits = new Map<string, number[]>();
function allow(ip: string, perMinute = 60): boolean {
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter((time) => now - time < 60_000);
  recent.push(now);
  hits.set(ip, recent);
  return recent.length <= perMinute;
}

function note(result: MailResult) {
  if (result.status === "dropped") console.log(`mail: dropped (${result.reason})`);
  else if (result.status === "kept") console.log(`mail: kept ${result.cards.length} card(s)`);
}

export function mountMail(app: Hono, store: Store | null, weeklyDeps: WeeklyDeps = {}) {
  if (store) ensureTable(store);
  const done = (c: Context, result: MailResult) => {
    note(result);
    // The sender (a webhook retrier, a relay) learns only that the message was handled.
    return c.json({ ok: true }, 202);
  };

  app.post("/api/mail/agentmail", async (c) => {
    const cfg = config();
    if (!store || !cfg.svix || !cfg.allow.length) return c.json({ message: "Not found." }, 404);
    if (!allow(`ip:${c.req.header("x-forwarded-for") || "local"}`)) return c.json({ message: "Too many requests." }, 429);
    if (Number(c.req.header("content-length") || 0) > 2 * 1024 * 1024) return c.json({ message: "Too large." }, 413);
    const body = await c.req.text();
    const ok = svixValid(cfg.svix, { id: c.req.header("svix-id"), timestamp: c.req.header("svix-timestamp"), signature: c.req.header("svix-signature") }, body);
    if (!ok) return c.json({ message: "Not valid." }, 400);
    let event: Wire;
    try { event = JSON.parse(body) as Wire; } catch { return c.json({ message: "Not valid." }, 400); }
    const mail = await mailFromAgentMail(event, cfg);
    if (!mail) return c.json({ ok: true }, 202);
    try {
      // A reply to the weekly recap email is handled there (comments, deletes), never kept as an Inbox card.
      if ((await handleWeeklyReply(store, event as Record<string, any>, mail, weeklyDeps)).handled) return c.json({ ok: true }, 202);
      return done(c, await keepMail(store, mail));
    } catch {
      console.log("mail: failed, the sender will retry");
      return c.json({ message: "Try again." }, 500);
    }
  });

  app.post("/api/mail/in", async (c) => {
    const cfg = config();
    if (!store || !cfg.secret || !cfg.allow.length) return c.json({ message: "Not found." }, 404);
    if (!allow(`ip:${c.req.header("x-forwarded-for") || "local"}`)) return c.json({ message: "Too many requests." }, 429);
    const given = (c.req.header("authorization") || "").replace(/^Bearer\s+/i, "").trim();
    if (!given || !same(given, cfg.secret)) return c.json({ message: "Not valid." }, 401);
    if (Number(c.req.header("content-length") || 0) > MAX_BODY) return c.json({ message: "Too large." }, 413);
    const type = (c.req.header("content-type") || "").toLowerCase();
    let mail: Mail;
    try {
      if (type.includes("json")) {
        const body = (await c.req.json()) as Record<string, any>;
        const files = Array.isArray(body.attachments) ? body.attachments : [];
        mail = {
          key: `json:${body.messageId || randomBytes(8).toString("hex")}`,
          from: String(body.from || ""),
          to: (Array.isArray(body.to) ? body.to : [body.to]).filter(Boolean).map(String),
          subject: String(body.subject || ""),
          text: String(body.text || ""),
          html: String(body.html || ""),
          headers: typeof body.headers === "object" && body.headers ? body.headers : {},
          attachments: files.map((a: Record<string, any>) => {
            const bytes = Buffer.from(String(a.base64 || ""), "base64");
            return { filename: String(a.filename || ""), contentType: String(a.contentType || ""), size: bytes.length, inline: a.inline === true, bytes: new Uint8Array(bytes) };
          }),
        };
      } else {
        mail = await mailFromMime(new Uint8Array(await c.req.arrayBuffer()), { from: c.req.header("x-envelope-from") || undefined, to: c.req.header("x-envelope-to") || undefined });
      }
    } catch {
      return c.json({ message: "Could not read that message." }, 400);
    }
    try {
      if ((await handleWeeklyReply(store, { message: { in_reply_to: mail.headers["in-reply-to"], references: mail.headers["references"], message_id: mail.key } }, mail, weeklyDeps)).handled) return c.json({ ok: true }, 202);
      return done(c, await keepMail(store, mail));
    } catch {
      console.log("mail: failed, the sender will retry");
      return c.json({ message: "Try again." }, 500);
    }
  });

  // Behind the app's login: what Settings shows. The address is the private part, so it is never in the page source.
  app.get("/api/mail/status", (c) => {
    const cfg = config();
    if (!store || !cfg.address || !cfg.allow.length || !(cfg.svix || cfg.secret)) return c.json({ enabled: false });
    ensureTable(store);
    const row = store.db.prepare("SELECT COUNT(*) AS n, MAX(at) AS last FROM mail_seen WHERE cards > 0").get() as { n: number; last: number | null };
    return c.json({ enabled: true, address: cfg.address, allow: cfg.allow, received: row.n, lastAt: row.last }, 200, { "cache-control": "no-store" });
  });
}
