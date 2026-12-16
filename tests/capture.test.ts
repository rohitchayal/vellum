import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { checkToken, findLink, looksLikeSharedFilename, makeToken, mountCapture } from "../server/capture";
import { Store } from "../server/store";

const dirs: string[] = [];
function store() {
  const dir = mkdtempSync(join(tmpdir(), "vellum-capture-"));
  dirs.push(dir);
  return new Store(dir);
}
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

describe("capture keys", () => {
  it("keeps only a hash and checks the whole key", () => {
    const db = store();
    const { id, token } = makeToken(db, "iPhone");
    const row = db.db.prepare("SELECT * FROM capture_tokens WHERE id = ?").get(id) as Record<string, unknown>;
    expect(JSON.stringify(row)).not.toContain(token.split(".")[1]);
    expect(checkToken(db, `Bearer ${token}`)?.label).toBe("iPhone");
    expect(checkToken(db, `Bearer ${token}x`)).toBeNull();
    expect(checkToken(db, token.replace(/^vc_[a-f0-9]{12}/, "vc_000000000000"))).toBeNull();
    expect(checkToken(db, "")).toBeNull();
  });

  it("turns shared text, links and images into inbox cards, and stops after revoking", async () => {
    const db = store();
    const app = new Hono();
    mountCapture(app, db);
    const { id, token } = makeToken(db, "iPad");
    const send = (body: BodyInit, type: string, key = token) => app.request("/api/capture", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": type }, body });
    const quote = await send("A room of one's own\n— Virginia Woolf", "text/plain");
    expect(quote.status).toBe(201);
    const idea = await send(JSON.stringify({ text: "Margins first", as: "idea" }), "application/json");
    expect((await idea.json()).kind).toBe("idea");
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0]);
    const image = await send(png, "image/png");
    const made = await image.json();
    expect(made.kind).toBe("image");
    expect(db.fileInfo(made.id, "image.png")?.size).toBe(png.length);
    const cards = db.pull(0).records.filter((change) => change.kind === "highlight").map((change) => Object.fromEntries(Object.entries(change.f).map(([key, [value]]) => [key, value])));
    expect(cards.map((card) => card.kind).sort()).toEqual(["idea", "image", "quote"]);
    expect(cards.every((card) => card.bookId === "inbox" && card.capturedFrom === "iPad")).toBe(true);
    expect(cards.find((card) => card.kind === "quote")?.attribution).toBe("Virginia Woolf");
    expect((await send("x", "text/plain", "nope")).status).toBe(401);
    const off = await app.request(`/api/capture/tokens/${id}`, { method: "DELETE" });
    expect(off.status).toBe(200);
    expect((await send("x", "text/plain")).status).toBe(401);
  });
});

describe("a shared link becomes a Library article", () => {
  const page = readFileSync(new URL("../e2e/pages/article.html", import.meta.url), "utf8");
  let server: Server;
  let base = "";
  beforeAll(async () => {
    process.env.VELLUM_ALLOW_PRIVATE_FETCH = "1";
    server = createServer((req, res) => {
      if (req.url?.startsWith("/article")) { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); res.end(page); return; }
      if (req.url?.startsWith("/thin")) { res.writeHead(200, { "content-type": "text/html" }); res.end("<html><head><title>Tiny page</title></head><body><p>Hello.</p></body></html>"); return; }
      res.writeHead(404); res.end("no");
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => { delete process.env.VELLUM_ALLOW_PRIVATE_FETCH; server.close(); });

  function setup() {
    const db = store();
    const app = new Hono();
    mountCapture(app, db);
    const { token } = makeToken(db, "iPhone");
    const send = (body: BodyInit | null, type: string | null, query = "") =>
      app.request(`/api/capture${query}`, { method: "POST", headers: { authorization: `Bearer ${token}`, ...(type ? { "content-type": type } : {}) }, body });
    const rows = (kind: string) => db.all().filter((record) => record.kind === kind).map((record) => ({ id: record.id, ...Object.fromEntries(Object.entries(record.f).map(([key, [value]]) => [key, value])) })) as Record<string, any>[];
    return { db, send, rows };
  }

  it("saves the book and its file like the app's 'Save as article', and shows its title in the reply", async () => {
    const { db, send, rows } = setup();
    const form = new URLSearchParams({ url: `${base}/article.html#top` });
    const response = await send(form.toString(), "application/x-www-form-urlencoded");
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.message).toBe("Saved to your Inbox: The Quiet Art of Attention");
    expect(body.kind).toBe("article");
    const [book] = rows("book");
    expect(book.id).toBe(body.id);
    // The id is the one the app makes: "a-" and 20 hex of SHA-256 of the normalised address (no #fragment).
    expect(book.id).toBe(`a-${createHash("sha256").update(`${base}/article.html`).digest("hex").slice(0, 20)}`);
    expect(book).toMatchObject({ kind: "article", progress: 0, url: `${base}/article.html`, siteName: "Field Notes" });
    expect(book.author).toBeTruthy();
    expect(book.spine[0]).toMatchObject({ href: "article.html", title: "The Quiet Art of Attention" });
    expect(book.toc[0]).toMatchObject({ href: "article.html", spineIndex: 0 });
    expect(book.wordCount).toBeGreaterThan(20);
    const file = db.fileInfo(book.id, "article.html")!;
    const html = readFileSync(file.path, "utf8");
    expect(html.startsWith("<h1>The Quiet Art of Attention</h1>")).toBe(true);
    expect(html).toContain("rarest and purest form of generosity");
    expect(html).not.toMatch(/<script|tracker/);
    // It waits in the Inbox (one card, linked to the article) until it is started; a second share keeps the one book and card.
    expect(rows("highlight")).toHaveLength(1);
    expect(rows("highlight")[0]).toMatchObject({ bookId: "inbox", kind: "link", articleId: book.id });
    const again = await send(`${base}/article.html`, "text/plain");
    expect((await again.json()).message).toBe("Already in your Inbox: The Quiet Art of Attention");
    expect(rows("highlight")).toHaveLength(1);
    expect(rows("book")).toHaveLength(1);
  });

  it("brings a removed article back when it is shared again", async () => {
    const { db, send, rows } = setup();
    const first = await (await send(`${base}/article.html`, "text/plain")).json();
    await new Promise((done) => setTimeout(done, 20));
    const at = Date.now();
    db.apply([{ kind: "book", id: first.id, f: { deleted: [true, at], deletedAt: [at, at] } }], at);
    expect(rows("book")[0].deleted).toBe(true);
    await new Promise((done) => setTimeout(done, 20));
    const again = await (await send(`${base}/article.html`, "text/plain")).json();
    expect(again.message).toBe("Already in your Inbox: The Quiet Art of Attention");
    expect(rows("book")[0].deleted).toBe(false);
    expect(rows("book")).toHaveLength(1);
  });

  it("keeps a page that cannot be read, or fetched, as an Inbox link card — never losing the capture", async () => {
    const { send, rows } = setup();
    const thin = await (await send(`${base}/thin.html`, "text/plain")).json();
    expect(thin.kind).toBe("link");
    const gone = await (await send(JSON.stringify({ url: `${base}/nope.html`, title: "A page I wanted" }), "application/json")).json();
    expect(gone.kind).toBe("link");
    const dead = await (await send(JSON.stringify({ url: "http://127.0.0.1:1/x", title: "Offline page" }), "application/json")).json();
    expect(dead.kind).toBe("link");
    const cards = rows("highlight");
    expect(cards).toHaveLength(3);
    expect(cards.find((card) => card.url === "http://127.0.0.1:1/x")).toMatchObject({ text: "Offline page", readable: false });
    expect(rows("book")).toHaveLength(0);
  });

  it("uses the page HTML the phone sent when the server cannot fetch the article", async () => {
    const db = store();
    const app = new Hono();
    mountCapture(app, db);
    const { token } = makeToken(db, "iPhone");
    // Own client address, so these posts do not share the rest of the file's per-IP capture limit.
    const send = (body: BodyInit, type: string) =>
      app.request("/api/capture", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": type, "x-forwarded-for": "203.0.113.48" }, body });
    const rows = (kind: string) => db.all().filter((record) => record.kind === kind).map((record) => ({ id: record.id, ...Object.fromEntries(Object.entries(record.f).map(([key, [value]]) => [key, value])) })) as Record<string, any>[];
    const blocked = "http://127.0.0.1:1/blocked-article";
    const saved = await (await send(new URLSearchParams({ url: blocked, html: page }).toString(), "application/x-www-form-urlencoded")).json();
    expect(saved.kind).toBe("article");
    expect(saved.message).toBe("Saved to your Inbox: The Quiet Art of Attention");
    expect(rows("book")).toHaveLength(1);
    expect(rows("highlight")).toHaveLength(1);
    const html = readFileSync(db.fileInfo(saved.id, "article.html")!.path, "utf8");
    expect(html).toContain("rarest and purest form of generosity");
    expect(html).toContain("http://127.0.0.1:1/images/margin.png");

    const challenge = `<!doctype html><html><head><title>A quick browser check, then you're on your way.</title></head><body>
      <h1>A quick browser check, then you're on your way.</h1>
      <p>This is an automatic process that's usually very quick. We'll be with you again soon, and the page you asked for will load as soon as this check is done.</p>
      <p>Please wait while we make sure you are not a robot. Enable JavaScript and cookies if this screen does not continue on its own. Thanks for your patience during this browser check.</p>
    </body></html>`;
    const link = await (await send(JSON.stringify({ url: "http://127.0.0.1:1/challenge", html: challenge }), "application/json")).json();
    expect(link.kind).toBe("link");
    expect(rows("highlight")).toHaveLength(2);
    expect(rows("book")).toHaveLength(1);
  });

  it("ignores an empty or missing html field and captures as before", async () => {
    const db = store();
    const app = new Hono();
    mountCapture(app, db);
    const { token } = makeToken(db, "iPhone");
    const send = (body: BodyInit, type: string) =>
      app.request("/api/capture", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": type, "x-forwarded-for": "203.0.113.49" }, body });
    const open = await (await send(new URLSearchParams({ url: `${base}/article.html`, html: "" }).toString(), "application/x-www-form-urlencoded")).json();
    expect(open.kind).toBe("article");
    const blocked = await (await send(JSON.stringify({ url: "http://127.0.0.1:1/empty-html", html: "" }), "application/json")).json();
    expect(blocked.kind).toBe("link");
  });

  it("accepts the address however the Shortcut sends it", async () => {
    const { send, rows } = setup();
    const url = `${base}/article.html`;
    const tries: [string, BodyInit | null, string | null, string?][] = [
      ["form", new URLSearchParams({ url }).toString(), "application/x-www-form-urlencoded"],
      ["json", JSON.stringify({ url }), "application/json"],
      ["json link alias", JSON.stringify({ link: url }), "application/json"],
      ["query", "", "text/plain", `?url=${encodeURIComponent(url)}`],
      ["plain text", url, "text/plain"],
      ["no content type", url, null],
      ["title and link", `The Quiet Art of Attention\n${url}`, "text/plain"],
      ["multipart text field", (() => { const f = new FormData(); f.set("url", url); return f; })(), null],
      ["multipart file: a URL", (() => { const f = new FormData(); f.set("file", new File([url], "Shortcut Input", { type: "text/plain" })); return f; })(), null],
      ["multipart file: .webloc", (() => { const f = new FormData(); f.set("file", new File([`<?xml version="1.0"?><!DOCTYPE plist><plist version="1.0"><dict><key>URL</key><string>${url}</string></dict></plist>`], "x.webloc", { type: "application/octet-stream" })); return f; })(), null],
      ["raw .url file", `[InternetShortcut]\r\nURL=${url}\r\n`, "application/octet-stream"],
      ["uri-list", `# a comment\n${url}\n`, "text/uri-list"],
      ["XML web archive", `<plist><dict><key>WebMainResource</key><dict><key>WebResourceURL</key><string>${url}</string></dict></dict></plist>`, "application/x-webarchive"],
      ["url field: title + newline + link (Firefox)", new URLSearchParams({ url: `Hugging the X-Axis - David Perell\n${url}` }).toString(), "application/x-www-form-urlencoded"],
      ["multipart url field: title + link", (() => { const f = new FormData(); f.set("url", `A title  \r\n${url}\r\n`); return f; })(), null],
      ["json text: title + link", JSON.stringify({ text: `Read this:\n${url}` }), "application/json"],
      ["multipart file: title + link", (() => { const f = new FormData(); f.set("file", new File([`The Quiet Art\n${url}`], "Shortcut Input.txt", { type: "text/plain" })); return f; })(), null],
      ["binary web archive", new TextEncoder().encode(`bplist00\x01\x02WebResourceURL\x05\x06${url}\x00\x08`) as unknown as BodyInit, "application/x-webarchive"],
    ];
    let saved = false;
    for (const [name, body, type, query] of tries) {
      const response = await send(body, type, query);
      const reply = await response.json();
      expect(`${name}: ${reply.kind} ${reply.message}`).toBe(`${name}: article ${saved ? "Already in your Inbox" : "Saved to your Inbox"}: The Quiet Art of Attention`);
      saved = true;
    }
    expect(rows("book")).toHaveLength(1);
    expect(rows("highlight")).toHaveLength(1);
  });

  it("still takes a picture however it is sent, and text from a plain file", async () => {
    const { db, send, rows } = setup();
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
    const raw = await (await send(png as unknown as BodyInit, "application/octet-stream")).json();
    expect(raw.kind).toBe("image");
    const f = new FormData();
    f.set("file", new File([png], "IMG_1.PNG", { type: "" }));
    const multipart = await (await send(f, null)).json();
    expect(multipart.kind).toBe("image");
    expect(db.fileInfo(multipart.id, "image.png")?.size).toBe(png.length);
    const g = new FormData();
    g.set("file", new File(["“Attention is the rarest form of generosity.” — Simone Weil"], "note.txt", { type: "text/plain" }));
    expect((await (await send(g, null)).json()).kind).toBe("quote");
    expect(rows("book")).toHaveLength(0);
    expect((await send(new Uint8Array([137, 80]) as unknown as BodyInit, "image/tiff")).status).toBe(415);
  });

  it("does not turn a title with no link into someone's quote, and invents no address", async () => {
    const { send, rows } = setup();
    const title = await (await send("Hugging the X-Axis - David Perell", "text/plain")).json();
    expect(title.kind).toBe("idea");
    expect(title.titleOnly).toBe(true);
    expect(title.message).toContain("Request Body to Form");
    const words = await (await send("Attention is the rarest and purest form of generosity.", "text/plain")).json();
    expect(words.kind).toBe("quote");
    const forced = await (await send("Hugging the X-Axis - David Perell", "text/plain", "?as=quote")).json();
    expect(forced.kind).toBe("quote");
    expect(rows("highlight").every((card) => !card.url)).toBe(true);
    expect(rows("book")).toHaveLength(0);
  });

  it("takes the first address from a field and uses the words around it as the title when the page cannot be fetched", async () => {
    const { send, rows } = setup();
    const dead = await (await send(new URLSearchParams({ url: "Hugging the X-Axis - David Perell\nhttp://127.0.0.1:1/essay/x/" }).toString(), "application/x-www-form-urlencoded")).json();
    expect(dead.kind).toBe("link");
    expect(rows("highlight")[0]).toMatchObject({ url: "http://127.0.0.1:1/essay/x/", text: "Hugging the X-Axis - David Perell", readable: false });
    // An address with two links in a url field: the first. In free text a quote that only mentions a link stays a quote.
    const two = await (await send(new URLSearchParams({ url: `${base}/article.html and http://127.0.0.1:1/other` }).toString(), "application/x-www-form-urlencoded")).json();
    expect(two.kind).toBe("article");
    const quote = await (await send(`“I keep coming back to this idea, and it is long enough to be a thought of its own, not a share of a page. ${"More words. ".repeat(30)}” see ${base}/article.html and ${base}/thin.html`, "text/plain")).json();
    expect(quote.kind).toBe("quote");
  });
});

describe("looksLikeSharedFilename", () => {
  it("spots a Files-app name that arrived without the file, and leaves real thoughts alone", () => {
    expect(looksLikeSharedFilename("ThinkingInSystems")).toBe(true);
    expect(looksLikeSharedFilename("ThinkingInSystems.epub")).toBe(true);
    expect(looksLikeSharedFilename("Paper.pdf")).toBe(true);
    expect(looksLikeSharedFilename("Still Born.epub")).toBe(true);
    expect(looksLikeSharedFilename("Margins first")).toBe(false);
    expect(looksLikeSharedFilename("Hugging the X-Axis - David Perell")).toBe(false);
    expect(looksLikeSharedFilename("Still Born\nGuadalupe Nettel, Rosalind Harvey")).toBe(false);
    expect(looksLikeSharedFilename("hello")).toBe(false);
  });
});

describe("findLink", () => {
  it("finds the address and the title around it", () => {
    expect(findLink("Hugging the X-Axis - David Perell\nhttps://perell.com/essay/hugging-the-x-axis/", { anyText: true })).toEqual({ url: "https://perell.com/essay/hugging-the-x-axis/", title: "Hugging the X-Axis - David Perell" });
    expect(findLink("https://a.com/x).")).toEqual({ url: "https://a.com/x", title: "" });
    expect(findLink("no address here")).toBeNull();
    expect(findLink("see https://a.com and https://b.com")).toBeNull();
    expect(findLink("see https://a.com and https://b.com", { anyText: true })?.url).toBe("https://a.com");
  });
});
