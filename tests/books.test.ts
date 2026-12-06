import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { bookShareShape, isAppleBooksUrl, sameWork } from "../shared/books";
import { pdfImporter } from "../server/books";
import { makeToken, mountCapture } from "../server/capture";
import { Store } from "../server/store";
import { makeEpub } from "./fixture";

const dirs: string[] = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); pdfImporter.current = null; });

const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));

describe("book shapes", () => {
  it("spots title + author names, and nothing that merely has two lines", () => {
    expect(bookShareShape("Still Born\nGuadalupe Nettel, Rosalind Harvey")).toEqual({ title: "Still Born", author: "Guadalupe Nettel, Rosalind Harvey" });
    expect(bookShareShape("The Left Hand of Darkness\nUrsula K. Le Guin")).not.toBeNull();
    expect(bookShareShape("Cien años de soledad\nGabriel García Márquez")).not.toBeNull();
    expect(bookShareShape("Visit the shop\nhttps://example.com")).toBeNull();
    expect(bookShareShape("One line only")).toBeNull();
    expect(bookShareShape("Buy milk\nand then call mum about the plan.")).toBeNull();
    expect(bookShareShape("Remember this\nit was 2024 when we met")).toBeNull();
    expect(bookShareShape("a\nb\nc")).toBeNull();
    expect(isAppleBooksUrl("https://books.apple.com/us/book/still-born/id1234")).toBe(true);
    expect(isAppleBooksUrl("https://example.com/books.apple.com")).toBe(false);
  });
  it("tells the same work from another", () => {
    expect(sameWork({ title: "Still Born", author: "Guadalupe Nettel, Rosalind Harvey" }, { title: "Still Born: A Novel", author: "Nettel, Guadalupe" })).toBe(true);
    expect(sameWork({ title: "Still Born", author: "Guadalupe Nettel" }, { title: "Still Born", author: "Someone Else" })).toBe(false);
    expect(sameWork({ title: "The Accidentals", author: "Guadalupe Nettel" }, { title: "Still Born", author: "Guadalupe Nettel" })).toBe(false);
  });
});

describe("books shared from the Shortcut", () => {
  let server: Server;
  let base = "";
  let lookups: string[] = [];
  let down = false;
  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url || "/", "http://x");
      lookups.push(url.pathname);
      const json = (value: unknown) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
      if (down) { res.writeHead(503); res.end("down"); return; }
      if (url.pathname === "/search") {
        const term = (url.searchParams.get("term") || "").toLowerCase();
        return json({ results: term.includes("still born") ? [{ trackName: "The Accidentals", artistName: "Guadalupe Nettel", artworkUrl100: `${base}/img/1/100x100bb.jpg` }, { trackName: "Still Born", artistName: "Guadalupe Nettel", artworkUrl100: `${base}/img/2/100x100bb.jpg` }] : [] });
      }
      if (url.pathname === "/lookup") return json({ results: url.searchParams.get("id") === "6445166261" ? [{ trackName: "Still Born", artistName: "Guadalupe Nettel", artworkUrl100: `${base}/img/2/100x100bb.jpg` }] : [] });
      if (url.pathname === "/search.json") return json({ docs: [] });
      if (url.pathname.startsWith("/books/v1")) return json({ items: [] });
      if (url.pathname.startsWith("/img/")) { res.writeHead(200, { "content-type": "image/png" }); res.end(Buffer.from(PNG)); return; }
      res.writeHead(404); res.end("no");
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    process.env.VELLUM_ALLOW_PRIVATE_FETCH = "1";
    process.env.VELLUM_ITUNES_URL = base;
    process.env.VELLUM_OPENLIBRARY_URL = base;
    process.env.VELLUM_GOOGLEBOOKS_URL = base;
  });
  afterAll(() => { for (const name of ["VELLUM_ALLOW_PRIVATE_FETCH", "VELLUM_ITUNES_URL", "VELLUM_OPENLIBRARY_URL", "VELLUM_GOOGLEBOOKS_URL"]) delete process.env[name]; server.close(); });

  function setup() {
    lookups = [];
    down = false;
    const dir = mkdtempSync(join(tmpdir(), "vellum-books-"));
    dirs.push(dir);
    const db = new Store(dir);
    const app = new Hono();
    mountCapture(app, db);
    const { token } = makeToken(db, "iPhone");
    const send = (body: BodyInit | null, type: string | null, query = "") => app.request(`/api/capture${query}`, { method: "POST", headers: { authorization: `Bearer ${token}`, ...(type ? { "content-type": type } : {}) }, body });
    const rows = (kind: string) => db.all().filter((record) => record.kind === kind).map((record) => ({ id: record.id, ...Object.fromEntries(Object.entries(record.f).filter(([, [value]]) => value !== null).map(([key, [value]]) => [key, value])) })) as Record<string, any>[];
    return { db, send, rows };
  }
  const epub = (options?: Parameters<typeof makeEpub>[0]) => makeEpub({ title: "Still Born", author: "Guadalupe Nettel", ...options });
  const form = (name: string, bytes: Uint8Array, filename: string, type = "") => { const f = new FormData(); f.set(name, new File([bytes], filename, { type })); return f; };

  it("imports an EPUB the way the app does: one book with its cover, however it is sent, once", async () => {
    const { db, send, rows } = setup();
    const bytes = epub();
    const id = createHash("sha256").update(bytes).digest("hex").slice(0, 20);
    const first = await (await send(bytes as unknown as BodyInit, "application/epub+zip")).json();
    expect(first).toMatchObject({ kind: "book", message: "Book added to your Library: Still Born" });
    const [book] = rows("book");
    expect(book.id).toBe(id);
    expect(book).toMatchObject({ title: "Still Born", author: "Guadalupe Nettel", progress: 0, coverMime: "image/png" });
    expect(book.spine).toHaveLength(3);
    expect(book.toc).toHaveLength(3);
    expect(book.wordCount).toBeGreaterThan(100);
    expect(book.kind).toBeUndefined();
    expect(book.noFile).toBeUndefined();
    expect(Buffer.from(readFileSync(db.fileInfo(id, "book.epub")!.path)).equals(Buffer.from(bytes))).toBe(true);
    expect(db.fileInfo(id, "cover")).not.toBeNull();
    const variants: [string, BodyInit | null, string | null][] = [
      ["raw, no type (zip magic + mimetype)", bytes as unknown as BodyInit, null],
      ["raw octet-stream", bytes as unknown as BodyInit, "application/octet-stream"],
      ["multipart url field as a file", form("url", bytes, "Shortcut Input"), null],
      ["multipart file field with a name", form("file", bytes, "Still Born.epub", "application/octet-stream"), null],
    ];
    for (const [name, body, type] of variants) {
      const again = await (await send(body, type)).json();
      expect(`${name}: ${again.message}`).toBe(`${name}: Already in your Library: Still Born`);
    }
    expect(rows("book")).toHaveLength(1);
    expect(rows("highlight")).toHaveLength(0);
  });

  it("does not keep the filename as an idea when the EPUB itself never arrived", async () => {
    const { send, rows } = setup();
    const names = ["ThinkingInSystems", "ThinkingInSystems.epub", "Still Born.epub"];
    for (const name of names) {
      const reply = await send(new URLSearchParams({ url: name }).toString(), "application/x-www-form-urlencoded");
      expect(reply.status).toBe(400);
      const body = await reply.json();
      expect(body.message).toContain("only its name");
      expect(body.message).toContain("type File, name file");
    }
    // A form with the file under `url` or `file` still imports the book.
    const bytes = epub();
    const asUrl = await (await send(form("url", bytes, "ThinkingInSystems"), null)).json();
    expect(asUrl).toMatchObject({ kind: "book", message: "Book added to your Library: Still Born" });
    expect(rows("book")).toHaveLength(1);
    expect(rows("highlight")).toHaveLength(0);
  });

  it("keeps a file it cannot take as an Inbox file card, never dropping it", async () => {
    const { db, send, rows } = setup();
    const broken = new Uint8Array([0x50, 0x4b, 3, 4, ...new Array(80).fill(7)]);
    const bad = await (await send(form("file", broken, "Broken.epub"), null)).json();
    expect(bad.kind).toBe("file");
    expect(bad.message).toContain("could not be read as a book");
    const pdf = new TextEncoder().encode("%PDF-1.7\n%âãÏÓ\n1 0 obj\n<<>>\nendobj\n");
    const kept = await (await send(form("file", pdf, "Paper.pdf", "application/pdf"), null)).json();
    expect(kept).toMatchObject({ kind: "file", file: "file.pdf", message: "File kept: Paper.pdf · in your Vault inbox" });
    const card = rows("highlight").find((row) => row.text === "Paper.pdf")!;
    expect(card).toMatchObject({ kind: "file", file: "file.pdf", fileMime: "application/pdf", bookId: "inbox", capturedFrom: "iPhone" });
    expect(db.fileInfo(card.id, "file.pdf")?.size).toBe(pdf.length);
    expect(rows("book")).toHaveLength(0);
  });

  it("hands a PDF to the Library's PDF importer when there is one", async () => {
    const { send, rows } = setup();
    pdfImporter.current = (_store, bytes, name) => ({ id: "pdf-1", title: name.replace(/\.pdf$/i, ""), author: "", existed: false });
    const pdf = new TextEncoder().encode("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n");
    const made = await (await send(form("file", pdf, "Paper.pdf", "application/pdf"), null)).json();
    expect(made).toMatchObject({ kind: "book", message: "Book added to your Library: Paper" });
    expect(rows("highlight")).toHaveLength(0);
  });

  it("a link wins over a page the phone turned into a PDF, but a lone PDF is the file", async () => {
    const { send, rows } = setup();
    const f = form("file", new TextEncoder().encode("%PDF-1.7\nstuff"), "page.pdf", "application/pdf");
    f.set("url", "Some title\nhttp://127.0.0.1:1/x");
    const reply = await (await send(f, null)).json();
    expect(reply.kind).toBe("link");
    expect(rows("highlight")[0].url).toBe("http://127.0.0.1:1/x");
  });

  it("turns the title and authors Apple Books shares into a Library entry with no file yet, with its cover", async () => {
    const { db, send, rows } = setup();
    const reply = await (await send("Still Born\nGuadalupe Nettel, Rosalind Harvey", "text/plain")).json();
    expect(reply).toMatchObject({ kind: "book", noFile: true });
    expect(reply.message).toBe("Added to your Library: Still Born (no file yet: add the EPUB to read it)");
    const [book] = rows("book");
    expect(book).toMatchObject({ title: "Still Born", author: "Guadalupe Nettel, Rosalind Harvey", noFile: true, progress: 0, wordCount: 0, kind: "book", coverMime: "image/png" });
    expect(book.spine).toEqual([]);
    expect(book.id).toMatch(/^w-[a-f0-9]{20}$/);
    expect(db.fileInfo(book.id, "cover")).not.toBeNull();
    expect(rows("highlight")).toHaveLength(0);
    // The same share again is the same entry.
    const again = await (await send("Still Born\nGuadalupe Nettel, Rosalind Harvey", "text/plain")).json();
    expect(again.message).toBe("Already in your Library: Still Born");
    expect(rows("book")).toHaveLength(1);
    // As a form field too.
    expect((await (await send(new URLSearchParams({ url: "Still Born\nGuadalupe Nettel, Rosalind Harvey" }).toString(), "application/x-www-form-urlencoded")).json()).message).toBe("Already in your Library: Still Born");
  });

  it("does not turn a thought that looks like a title and a name into a book", async () => {
    const { send, rows } = setup();
    const thought = await (await send("Attention is all you need\nWilliam James", "text/plain")).json();
    expect(["idea", "quote"]).toContain(thought.kind);
    expect(rows("book")).toHaveLength(0);
    expect(rows("highlight")).toHaveLength(1);
    // The right author on the wrong title is not a match either.
    const other = await (await send("Call the plumber\nGuadalupe Nettel", "text/plain")).json();
    expect(other.kind).not.toBe("book");
    expect(rows("book")).toHaveLength(0);
  });

  it("keeps the share as an Inbox card when the lookup is down: nothing is invented", async () => {
    const { send, rows } = setup();
    down = true;
    const reply = await (await send("Still Born\nGuadalupe Nettel, Rosalind Harvey", "text/plain")).json();
    expect(reply.kind).not.toBe("book");
    expect(rows("book")).toHaveLength(0);
    expect(rows("highlight")).toHaveLength(1);
  });

  it("an Apple Books page address is a book too (Apple's own lookup names it)", async () => {
    const { send, rows } = setup();
    const reply = await (await send(`https://books.apple.com/us/book/still-born/id6445166261`, "text/plain")).json();
    expect(reply.message).toBe("Added to your Library: Still Born (no file yet: add the EPUB to read it)");
    expect(rows("book")[0]).toMatchObject({ title: "Still Born", author: "Guadalupe Nettel", noFile: true });
  });

  it("an EPUB that matches an entry with no file fills it in, instead of making a second book", async () => {
    const { db, send, rows } = setup();
    await send("Still Born\nGuadalupe Nettel, Rosalind Harvey", "text/plain");
    const waiting = rows("book")[0].id;
    const bytes = epub({ cover: false });
    const made = await (await send(form("file", bytes, "Still Born.epub", "application/epub+zip"), null)).json();
    expect(made).toMatchObject({ kind: "book", id: waiting, attached: true, message: "Book added to your Library: Still Born" });
    const books = rows("book");
    expect(books).toHaveLength(1);
    expect(books[0]).toMatchObject({ id: waiting, title: "Still Born", author: "Guadalupe Nettel, Rosalind Harvey", coverMime: "image/png" });
    expect(books[0].noFile).toBeUndefined();
    expect(books[0].spine).toHaveLength(3);
    expect(db.fileInfo(waiting, "book.epub")).not.toBeNull();
    // The same file once more: the one book.
    const again = await (await send(bytes as unknown as BodyInit, "application/epub+zip")).json();
    expect(again).toMatchObject({ id: waiting, message: "Already in your Library: Still Born" });
    expect(rows("book")).toHaveLength(1);
  });

  it("says a book already in the Library is there, instead of adding a no-file copy", async () => {
    const { send, rows } = setup();
    await send(epub({ cover: false }) as unknown as BodyInit, "application/epub+zip");
    const reply = await (await send("Still Born\nGuadalupe Nettel, Rosalind Harvey", "text/plain")).json();
    expect(reply.message).toBe("Already in your Library: Still Born");
    expect(rows("book")).toHaveLength(1);
  });
});
