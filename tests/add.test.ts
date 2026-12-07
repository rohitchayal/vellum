import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { APP_VERSION } from "../src/version";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { destinationOf, isSameOrigin, mountAdd, parseAddInput } from "../server/add";
import { importEpub } from "../server/books";
import { Store } from "../server/store";
import { makeEpub } from "./fixture";

const dirs: string[] = [];
function store() {
  const dir = mkdtempSync(join(tmpdir(), "vellum-add-"));
  dirs.push(dir);
  return new Store(dir);
}
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

const originHeaders = { origin: "http://localhost", "content-type": "application/json" };
function setup() {
  const db = store();
  const app = new Hono();
  mountAdd(app, db);
  const post = (body: unknown, headers: Record<string, string> = originHeaders) =>
    app.request("http://localhost/api/add", { method: "POST", headers, body: JSON.stringify(body) });
  const books = () => db.all().filter((row) => row.kind === "book" && row.f.deleted?.[0] !== true);
  const cards = () => db.all().filter((row) => row.kind === "highlight" && row.f.deleted?.[0] !== true);
  return { db, app, post, books, cards };
}

describe("parseAddInput", () => {
  it("accepts a web address or a book title, and rejects anything else", () => {
    expect(parseAddInput({ url: "https://example.com/essay" }).ok).toBe(true);
    expect(parseAddInput({ title: "Still Born", author: "Guadalupe Nettel", isbn: "978-1-68137-762-9", from: "reely" }).ok).toBe(true);
    expect(parseAddInput({ url: "javascript:alert(1)" }).ok).toBe(false);
    expect(parseAddInput({ url: "ftp://example.com/a" }).ok).toBe(false);
    expect(parseAddInput({ url: "https://user:pass@example.com/a" }).ok).toBe(false);
    expect(parseAddInput({ url: `https://example.com/${"a".repeat(3000)}` }).ok).toBe(false);
    expect(parseAddInput({ title: "a".repeat(400) }).ok).toBe(false);
    expect(parseAddInput({ isbn: "n0t-an-isbn" }).ok).toBe(false);
    expect(parseAddInput({})).toMatchObject({ ok: false });
    expect(destinationOf("article", "a-1")).toBe("/read/a-1");
    expect(destinationOf("book", "w-1")).toBe("/read/w-1");
    expect(destinationOf("link", "n-1")).toBe("/vault?kind=inbox");
  });
});

describe("the service worker and /add", () => {
  it("does not cache /add, and falls back to the app shell", () => {
    const source = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
    expect(source).toMatch(new RegExp(`vellum-shell-v${APP_VERSION}"`));
    expect(source).toMatch(/pathname === "\/add"/);
    expect(source).toMatch(/cache\.match\("\/index\.html"\)/);
    expect(source).not.toMatch(/cache\.put\(event\.request.*add/s);
    // A put happens only in the generic branch, after the /add early return.
    const addBranch = source.slice(source.indexOf("const add"), source.indexOf("const cached"));
    expect(addBranch).toContain("fetch(event.request)");
    expect(addBranch).not.toContain("cache.put");
  });
});

describe("/api/add", () => {
  const page = readFileSync(new URL("../e2e/pages/article.html", import.meta.url), "utf8");
  const thin = readFileSync(new URL("../e2e/pages/thin.html", import.meta.url), "utf8");
  let server: Server;
  let base = "";
  let lookups: string[] = [];
  beforeAll(async () => {
    process.env.VELLUM_ALLOW_PRIVATE_FETCH = "1";
    server = createServer((req, res) => {
      const url = new URL(req.url || "/", "http://x");
      lookups.push(url.pathname + url.search);
      const json = (value: unknown) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
      if (url.pathname === "/article") { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); res.end(page); return; }
      if (url.pathname === "/thin") { res.writeHead(200, { "content-type": "text/html" }); res.end(thin); return; }
      if (url.pathname === "/search") {
        const term = (url.searchParams.get("term") || "").toLowerCase();
        return json({ results: term.includes("still born") ? [{ trackName: "Still Born", artistName: "Guadalupe Nettel", artworkUrl100: `${base}/img.png` }] : [] });
      }
      if (url.pathname === "/search.json") {
        if ((url.searchParams.get("isbn") || "").replace(/-/g, "") === "9781681377629") {
          return json({ docs: [{ title: "Still Born", author_name: ["Guadalupe Nettel"], cover_i: 1 }] });
        }
        return json({ docs: [] });
      }
      if (url.pathname.startsWith("/books/v1")) return json({ items: [] });
      if (url.pathname === "/img.png" || url.pathname.startsWith("/b/")) {
        const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
        res.writeHead(200, { "content-type": "image/png" });
        res.end(Buffer.from(png));
        return;
      }
      res.writeHead(404); res.end("no");
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    process.env.VELLUM_ITUNES_URL = base;
    process.env.VELLUM_OPENLIBRARY_URL = base;
    process.env.VELLUM_GOOGLEBOOKS_URL = base;
    process.env.VELLUM_OPENLIBRARY_COVERS_URL = base;
  });
  afterAll(() => {
    for (const name of ["VELLUM_ALLOW_PRIVATE_FETCH", "VELLUM_ITUNES_URL", "VELLUM_OPENLIBRARY_URL", "VELLUM_GOOGLEBOOKS_URL", "VELLUM_OPENLIBRARY_COVERS_URL"]) delete process.env[name];
    server.close();
  });

  it("refuses a cross-origin POST, and GET /add does not write", async () => {
    const { app, post, books, cards } = setup();
    const none = await post({ url: `${base}/article` }, { "content-type": "application/json" });
    expect(none.status).toBe(403);
    const evil = await post({ url: `${base}/article` }, { origin: "http://evil.example", "content-type": "application/json" });
    expect(evil.status).toBe(403);
    const get = await app.request("http://localhost/add?url=" + encodeURIComponent(`${base}/article`));
    expect(get.status).toBe(404);
    expect(books()).toHaveLength(0);
    expect(cards()).toHaveLength(0);
    expect(isSameOrigin({ req: { url: "http://localhost/api/add", header: (name: string) => (name === "origin" ? "http://localhost" : name === "host" ? "localhost" : undefined) } } as never)).toBe(true);
  });

  it("saves a readable page as a Library article and opens the existing one on a second add", async () => {
    const { post, books } = setup();
    const url = `${base}/article`;
    const first = await (await post({ url, from: "reely" })).json();
    expect(first).toMatchObject({ ok: true, kind: "article", existed: false });
    expect(first.destination).toMatch(/^\/read\/a-/);
    expect(books()).toHaveLength(1);
    const second = await (await post({ url })).json();
    expect(second).toMatchObject({ ok: true, kind: "article", existed: true, id: first.id, destination: first.destination });
    expect(books()).toHaveLength(1);
  });

  it("keeps a thin page as an Inbox link and does not add a second card", async () => {
    const { post, books, cards } = setup();
    const url = `${base}/thin`;
    const first = await (await post({ url })).json();
    expect(first).toMatchObject({ ok: true, kind: "link" });
    expect(first.destination).toBe("/vault?kind=inbox");
    expect(books()).toHaveLength(0);
    expect(cards()).toHaveLength(1);
    const second = await (await post({ url })).json();
    expect(second).toMatchObject({ ok: true, kind: "link", existed: true, id: first.id });
    expect(cards()).toHaveLength(1);
  });

  it("adds a book from title and author, with an ISBN lookup, and reuses an existing book that already has a file", async () => {
    lookups = [];
    const { db, post, books } = setup();
    const first = await (await post({ title: "Still Born", author: "Guadalupe Nettel", isbn: "978-1-68137-762-9", from: "reely" })).json();
    expect(first).toMatchObject({ ok: true, kind: "book", noFile: true });
    expect(first.destination).toMatch(/^\/read\/w-/);
    expect(books()).toHaveLength(1);
    expect(String(books()[0]!.f.title?.[0])).toBe("Still Born");
    const again = await (await post({ title: "Still Born: A Novel", author: "Nettel, Guadalupe" })).json();
    expect(again).toMatchObject({ existed: true, id: first.id });
    expect(books()).toHaveLength(1);

    const other = store();
    const made = importEpub(other, makeEpub({ title: "Still Born", author: "Guadalupe Nettel", cover: false }));
    const app = new Hono();
    mountAdd(app, other);
    const existing = await app.request("http://localhost/api/add", { method: "POST", headers: originHeaders, body: JSON.stringify({ title: "Still Born", author: "Guadalupe Nettel" }) });
    const body = await existing.json();
    expect(body).toMatchObject({ ok: true, existed: true, id: made.id, kind: "book" });
    expect(body.noFile).toBeFalsy();
    expect(body.destination).toBe(`/read/${made.id}`);
    expect(other.all().filter((row) => row.kind === "book" && row.f.deleted?.[0] !== true)).toHaveLength(1);
  });

  it("still adds a book when the lookup finds nothing", async () => {
    const { post, books } = setup();
    const made = await (await post({ title: "A Book Only I Know", author: "Rohit Chayal" })).json();
    expect(made).toMatchObject({ ok: true, kind: "book", noFile: true });
    expect(books()).toHaveLength(1);
    expect(String(books()[0]!.f.title?.[0])).toBe("A Book Only I Know");
  });

  it("rejects a missing body and a store-less server", async () => {
    const { post } = setup();
    expect((await post({})).status).toBe(400);
    const app = new Hono();
    mountAdd(app, null);
    const res = await app.request("http://localhost/api/add", { method: "POST", headers: originHeaders, body: JSON.stringify({ url: `${base}/article` }) });
    expect(res.status).toBe(503);
  });
});
