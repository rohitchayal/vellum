import { createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanSubject, forwardedFrom, parseAddress, planMail, plainBody, senderAllowed } from "../shared/mail";
import { firstParagraph, keepMail, mailFromMime, newsletterHtml, mountMail, svixValid, type Mail } from "../server/mail";
import { Store } from "../server/store";

const dirs: string[] = [];
const env = { ...process.env };
function store() {
  const dir = mkdtempSync(join(tmpdir(), "vellum-mail-"));
  dirs.push(dir);
  return new Store(dir);
}
beforeEach(() => {
  process.env.VELLUM_MAIL_ALLOW = "me@example.com, @family.test";
  process.env.VELLUM_MAIL_ADDRESS = "inbox-3@example.com";
  process.env.VELLUM_MAIL_SECRET = "relay-secret-for-tests";
  process.env.VELLUM_AGENTMAIL_WEBHOOK_SECRET = `whsec_${Buffer.from("test-signing-key").toString("base64")}`;
  process.env.VELLUM_ALLOW_PRIVATE_FETCH = "1";
});
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
  for (const key of Object.keys(process.env)) if (key.startsWith("VELLUM_MAIL") || key.startsWith("VELLUM_AGENTMAIL")) delete process.env[key];
  process.env.VELLUM_ALLOW_PRIVATE_FETCH = env.VELLUM_ALLOW_PRIVATE_FETCH;
});

const cards = (db: Store) => db.pull(0).records.filter((r) => r.kind === "highlight").map((r) => Object.fromEntries(Object.entries(r.f).map(([k, [v]]) => [k, v])));
const books = (db: Store) => db.pull(0).records.filter((r) => r.kind === "book").map((r) => ({ id: r.id, ...Object.fromEntries(Object.entries(r.f).map(([k, [v]]) => [k, v])) }));
const mail = (over: Partial<Mail> = {}): Mail => ({ key: `t:${Math.random()}`, from: "Rohit <me@example.com>", to: ["inbox-3@example.com"], subject: "", text: "", html: "", headers: {}, attachments: [], ...over });

describe("reading a message", () => {
  it("reads addresses and the allowlist exactly", () => {
    expect(parseAddress('"Rohit C" <Me@Example.com>')).toEqual({ name: "Rohit C", email: "me@example.com" });
    expect(parseAddress("nobody")).toBeNull();
    const allow = ["me@example.com", "@family.test"];
    expect(senderAllowed("Me <ME@example.com>", allow)).toBe(true);
    expect(senderAllowed("mum@family.test", allow)).toBe(true);
    expect(senderAllowed("me@example.com.evil.test", allow)).toBe(false);
    expect(senderAllowed("evilme@example.com", allow)).toBe(false);
    expect(senderAllowed("me@example.com", [])).toBe(false);
  });

  it("cleans subjects and bodies", () => {
    expect(cleanSubject("Fwd: Re: FW: Read this")).toBe("Read this");
    expect(plainBody("Idea: margins first\n\n> old quoted\nSent from my iPhone")).toBe("Idea: margins first");
    expect(plainBody("Hello\n-- \nRohit")).toBe("Hello");
    expect(forwardedFrom("---------- Forwarded message ---------\nFrom: Morning Brew <crew@morningbrew.com>\nDate: x")?.name).toBe("Morning Brew");
  });

  it("decides link, article or note", () => {
    expect(planMail({ subject: "read later", text: "https://example.com/a-long-read\n\nSent from my iPhone" })).toMatchObject({ kind: "link", url: "https://example.com/a-long-read", subject: "read later" });
    expect(planMail({ subject: "https://example.com/x", text: "" })).toMatchObject({ kind: "link", url: "https://example.com/x" });
    expect(planMail({ subject: "Remember", text: "Call the bank about https://a.com and https://b.com" })).toMatchObject({ kind: "note" });
    const long = Array.from({ length: 200 }, (_, i) => `word${i}`).join(" ");
    expect(planMail({ subject: "Weekly", text: long, html: "<p>x</p>", headers: { "List-Unsubscribe": "<mailto:x>" } })).toEqual({ kind: "article" });
    expect(planMail({ subject: "Fwd: Weekly", text: long, html: "<p>x</p>" })).toEqual({ kind: "article" });
    expect(planMail({ subject: "A thought", text: long, html: "<p>x</p>" })).toMatchObject({ kind: "note" });
    expect(planMail({ subject: "Idea", text: "Ship the margins first" })).toEqual({ kind: "note", text: "Idea\n\nShip the margins first" });
  });
});

describe("keeping a message", () => {
  it("drops other senders and other addresses, quietly", async () => {
    const db = store();
    expect((await keepMail(db, mail({ from: "spam@evil.test", subject: "Hi", text: "buy" }))).status).toBe("dropped");
    expect((await keepMail(db, mail({ to: ["inbox-4@example.com"], subject: "Hi", text: "x" }))).reason).toBe("recipient");
    expect(cards(db)).toHaveLength(0);
    process.env.VELLUM_MAIL_ADDRESS = "inbox-5@example.com, inbox-3@example.com";
    expect((await keepMail(db, mail({ to: ["inbox-5@example.com"], key: "both-new", subject: "Hi", text: "kept on the new address" }))).status).toBe("kept");
    expect((await keepMail(db, mail({ to: ["inbox-3@example.com"], key: "both-old", subject: "Hi", text: "kept on the old address" }))).status).toBe("kept");
    expect(cards(db)).toHaveLength(2);
  });

  it("turns a note into an idea card with the subject first and the sender kept, once", async () => {
    const db = store();
    const m = mail({ key: "m1", subject: "Fwd: Margins", text: "Ship the margins first\n\n> quoted" });
    expect((await keepMail(db, m)).status).toBe("kept");
    expect((await keepMail(db, m)).status).toBe("duplicate");
    const [card] = cards(db);
    expect(card).toMatchObject({ kind: "idea", bookId: "inbox", text: "Margins\n\nShip the margins first", capturedFrom: "Rohit" });
    expect(cards(db)).toHaveLength(1);
  });

  it("turns a newsletter into an article in the library plus an inbox card that opens it", async () => {
    const db = store();
    const para = "<p>" + Array.from({ length: 120 }, (_, i) => `sentence${i}`).join(" ") + ".</p>";
    const html = `<html><body><img src="https://t.example/pixel.gif" width="1" height="1"><h2>Big news</h2>${para}${para}<a href="https://a.test">a</a><a href="https://b.test">b</a><a href="https://c.test">c</a></body></html>`;
    const result = await keepMail(db, mail({ key: "n1", from: "Rohit <me@example.com>", subject: "Fwd: The Weekly", text: "---------- Forwarded message ---------\nFrom: The Weekly <hi@weekly.test>\n\n" + Array.from({ length: 200 }, (_, i) => `w${i}`).join(" "), html }));
    expect(result.cards).toHaveLength(1);
    const [book] = books(db);
    expect(book).toMatchObject({ kind: "article", title: "The Weekly", siteName: "The Weekly" });
    expect(book.id).toMatch(/^a-[a-f0-9]{64}$/);
    const file = db.fileInfo(book.id, "article.html");
    expect(file?.size).toBeGreaterThan(500);
    const saved = readFileSync(file!.path, "utf8");
    expect(saved).toContain("sentence10");
    expect(saved).toContain("<h1>The Weekly</h1>");
    expect(saved).not.toContain("pixel.gif");
    expect(saved).not.toContain("Forwarded message");
    expect(newsletterHtml('<div class="gmail_attr">---------- Forwarded message ---------<br>From: x</div><p>' + "word ".repeat(60) + "</p>", "", "https://a.test/")).not.toMatch(/Forwarded|From: x/);
    expect(firstParagraph("The Weekly\nBig news\n" + "alpha ".repeat(60), "The Weekly").length).toBeLessThanOrEqual(201);
    expect(firstParagraph("The Weekly\nBig news\nthis is a real sentence with many words in it", "The Weekly")).toBe("this is a real sentence with many words in it");
    const [card] = cards(db);
    expect(card).toMatchObject({ kind: "link", text: "The Weekly", articleId: book.id, capturedFrom: "Rohit" });
  });

  it("keeps picture attachments as image cards and skips the rest", async () => {
    const db = store();
    const png = new Uint8Array(20_000).fill(7);
    const result = await keepMail(db, mail({ key: "i1", subject: "Whiteboard", text: "", attachments: [
      { filename: "w.png", contentType: "image/png", size: png.length, inline: false, bytes: png },
      { filename: "logo.png", contentType: "image/png", size: 500, inline: true, bytes: new Uint8Array(500) },
      { filename: "a.pdf", contentType: "application/pdf", size: 5, inline: false, bytes: new Uint8Array(5) },
    ] }));
    expect(result.cards.map((c) => c.kind)).toEqual(["image"]);
    const image = cards(db).find((c) => c.kind === "image")!;
    expect(db.fileInfo(result.cards[0].id, "image.png")?.size).toBe(png.length);
    expect(image.note).toBe("Whiteboard");
  });

  it("reads a raw message with an image", async () => {
    const raw = [
      "From: Rohit <me@example.com>", "To: inbox-3@example.com", "Subject: Photo", "Message-ID: <abc@x>", "MIME-Version: 1.0",
      'Content-Type: multipart/mixed; boundary="b1"', "", "--b1", "Content-Type: text/plain", "", "See attached", "--b1",
      'Content-Type: image/png; name="p.png"', 'Content-Disposition: attachment; filename="p.png"', "Content-Transfer-Encoding: base64", "", Buffer.alloc(15_000, 3).toString("base64"), "--b1--", "",
    ].join("\r\n");
    const parsed = await mailFromMime(new TextEncoder().encode(raw));
    expect(parsed).toMatchObject({ from: expect.stringContaining("me@example.com"), subject: "Photo", text: expect.stringContaining("See attached") });
    expect(parsed.attachments[0].size).toBe(15_000);
    const db = store();
    expect((await keepMail(db, parsed)).cards.map((c) => c.kind)).toEqual(["idea", "image"]); // the words and the photo
  });
});

describe("the two doors", () => {
  const sign = (body: string, id = "msg_1", stamp = Math.floor(Date.now() / 1000), secret = process.env.VELLUM_AGENTMAIL_WEBHOOK_SECRET!) =>
    ({ "svix-id": id, "svix-timestamp": String(stamp), "svix-signature": `v1,${createHmac("sha256", Buffer.from(secret.replace(/^whsec_/, ""), "base64")).update(`${id}.${stamp}.${body}`).digest("base64")}` });
  const event = (over: Record<string, unknown> = {}) => JSON.stringify({ type: "event", event_type: "message.received", event_id: `ev-${Math.random()}`, message: { inbox_id: "inbox-3@example.com", from: "Rohit <me@example.com>", to: ["inbox-3@example.com"], subject: "Hi", text: "A quick note to self", labels: ["received"], message_id: "m", thread_id: "t", ...over } });

  it("checks the Svix signature and its age", () => {
    const body = "{}";
    const secret = process.env.VELLUM_AGENTMAIL_WEBHOOK_SECRET!;
    const headers = (h: Record<string, string>) => ({ id: h["svix-id"], timestamp: h["svix-timestamp"], signature: h["svix-signature"] });
    expect(svixValid(secret, headers(sign(body)), body)).toBe(true);
    expect(svixValid(secret, headers(sign(body)), body + " ")).toBe(false);
    expect(svixValid(secret, headers(sign(body, "m", 1000)), body)).toBe(false);
    expect(svixValid(secret, headers(sign(body, "m", undefined, "whsec_" + Buffer.from("other").toString("base64"))), body)).toBe(false);
  });

  it("AgentMail webhook: signed and allowed mail becomes a card; anything else changes nothing", async () => {
    const db = store();
    const app = new Hono();
    mountMail(app, db);
    const post = (body: string, headers: Record<string, string>) => app.request("/api/mail/agentmail", { method: "POST", body, headers: { "content-type": "application/json", ...headers } });
    const good = event();
    expect((await post(good, sign(good))).status).toBe(202);
    expect(cards(db)).toHaveLength(1);
    expect((await post(good, sign(good))).status).toBe(202); // a retry of the same event
    expect(cards(db)).toHaveLength(1);
    expect((await post(good, { ...sign(good), "svix-signature": "v1,AAAA" })).status).toBe(400);
    const stranger = event({ from: "x@evil.test" });
    expect((await post(stranger, sign(stranger))).status).toBe(202);
    const spam = event({ labels: ["received", "spam"] });
    expect((await post(spam, sign(spam))).status).toBe(202);
    const elsewhere = event({ to: ["inbox-6@example.com"], inbox_id: "inbox-6@example.com" });
    expect((await post(elsewhere, sign(elsewhere))).status).toBe(202);
    expect(cards(db)).toHaveLength(1);
  });

  it("relay endpoint: needs the secret, takes MIME or JSON", async () => {
    const db = store();
    const app = new Hono();
    mountMail(app, db);
    const json = JSON.stringify({ from: "me@example.com", to: "inbox-3@example.com", subject: "Note", text: "hello there", messageId: "r1" });
    const send = (key: string) => app.request("/api/mail/in", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: json });
    expect((await send("wrong")).status).toBe(401);
    expect((await send("relay-secret-for-tests")).status).toBe(202);
    expect(cards(db).map((c) => c.text)).toEqual(["Note\n\nhello there"]);
    const raw = "From: me@example.com\r\nTo: inbox-3@example.com\r\nSubject: Raw\r\nMessage-ID: <r2@x>\r\n\r\nplain body\r\n";
    const mime = await app.request("/api/mail/in", { method: "POST", headers: { authorization: "Bearer relay-secret-for-tests", "content-type": "message/rfc822", "x-envelope-from": "intruder@evil.test" }, body: raw });
    expect(mime.status).toBe(202);
    expect(cards(db)).toHaveLength(1); // the envelope sender decides, not the From header
  });

  it("is shut when not configured, and says nothing about the address without a login-only status route", async () => {
    const db = store();
    const app = new Hono();
    mountMail(app, db);
    delete process.env.VELLUM_MAIL_SECRET;
    delete process.env.VELLUM_AGENTMAIL_WEBHOOK_SECRET;
    expect((await app.request("/api/mail/in", { method: "POST", body: "x" })).status).toBe(404);
    expect((await app.request("/api/mail/agentmail", { method: "POST", body: "x" })).status).toBe(404);
    expect(await (await app.request("/api/mail/status")).json()).toEqual({ enabled: false });
  });
});
