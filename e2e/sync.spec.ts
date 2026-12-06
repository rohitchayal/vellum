import { test, expect, devices, type Browser, type BrowserContext, type Page } from "playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { unzipSync, strFromU8 } from "fflate";
import { bringIntoView, mockAi, openBook, saveVaultComment, select } from "./helpers";
import { encodeStroke } from "../shared/ink";

// Durable store and cross-device sync, against a server with VELLUM_DATA_DIR set (port 4734, see playwright.config.ts).
const SERVER = "http://127.0.0.1:4734";
const BOOK = "e2e/fixtures/pg1342.epub";
const shots = "/workspace/ereaders/shots";
mkdirSync(shots, { recursive: true });
test.use({ baseURL: SERVER, serviceWorkers: "block" });

const IPAD = {
  browserName: "webkit" as const,
  userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  viewport: { width: 744, height: 1133 },
};
const PHRASE = "entreaties of several";

async function reset(page: Page) {
  const response = await page.request.post(`${SERVER}/api/__reset`);
  expect(response.ok()).toBe(true);
}

async function device(browser: Browser, kind: "ipad" | "iphone" | "desktop"): Promise<{ context: BrowserContext; page: Page }> {
  const options = kind === "ipad" ? IPAD : kind === "iphone" ? devices["iPhone 14"] : { viewport: { width: 1100, height: 800 } };
  const context = await browser.newContext({ ...options, baseURL: SERVER, serviceWorkers: "block" });
  // Hold the reading bar up (it auto-hides after 3 s), also after a test clears local storage.
  await context.addInitScript(() => { try { localStorage.setItem("vellum:chrome-hold", "1"); } catch { /* opaque origin */ } });
  const page = await context.newPage();
  await mockAi(page);
  return { context, page };
}

async function synced(page: Page, timeout = 20_000) {
  await expect(page.getByTestId("sync-status").first()).toHaveAttribute("data-state", "synced", { timeout });
  await expect(page.getByTestId("sync-status").first()).toHaveAttribute("data-pending", "0", { timeout });
}

/** What a device holds locally, read straight from IndexedDB. */
async function local(page: Page) {
  return page.evaluate(
    () =>
      new Promise<{ books: { id: string; title: string; locator?: { spineIndex: number; charOffset: number } }[]; highlights: Record<string, unknown>[]; outbox: number }>(async (resolve, reject) => {
        // Never create the database ourselves (opening a missing one at version 1 would break the app's upgrade).
        if (!(await indexedDB.databases()).some((db) => db.name === "vellum")) return resolve({ books: [], highlights: [], outbox: 0 });
        const open = indexedDB.open("vellum");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const names = ["books", "highlights", "outbox"].filter((n) => db.objectStoreNames.contains(n));
          const tx = db.transaction(names, "readonly");
          const get = (name: string) => new Promise<unknown[]>((ok) => { if (!names.includes(name)) return ok([]); const r = tx.objectStore(name).getAll(); r.onsuccess = () => ok(r.result); });
          Promise.all([get("books"), get("highlights"), get("outbox")]).then(([books, highlights, outbox]) => { db.close(); resolve({ books: books as never, highlights: highlights as never, outbox: outbox.length }); });
        };
      }),
  );
}

async function serverRecords(page: Page) {
  const body = await (await page.request.get(`${SERVER}/api/export`)).json();
  return body as { counts: Record<string, number>; records: { kind: string; id: string; f: Record<string, [unknown, number]> }[]; files: { book_id: string; name: string; size: number }[] };
}

async function addBook(page: Page) {
  await page.goto("/");
  await expect(page.getByText("No books yet")).toBeVisible();
  await page.setInputFiles("input[type=file]", [BOOK]);
  await expect(page.getByRole("button", { name: "Pride and Prejudice" }).first()).toBeVisible();
}

async function openChapter(page: Page, chapter = /CHAPTER VII\./) {
  await openBook(page, "Pride and Prejudice");
  await page.getByRole("button", { name: "Contents" }).click();
  await page.getByTestId("toc").getByRole("button", { name: chapter }).click();
  await expect(page.frameLocator("iframe[data-testid=page]").locator("#flow")).toContainText("entailed");
  await expect(page.getByTestId("page-label")).toHaveText(/Page \d+/);
}

async function highlight(page: Page, phrase: string, comment: string) {
  await bringIntoView(page, phrase);
  await select(page, phrase);
  await page.getByTestId("chips").getByRole("button", { name: "Save to Vault" }).click();
  await expect(page.getByTestId("saved")).toBeVisible();
  await page.getByLabel("Comment").fill(comment);
  await page.getByLabel("Comment").press("Enter");
}

const poke = (page: Page) => page.evaluate(() => { window.dispatchEvent(new Event("online")); document.dispatchEvent(new Event("visibilitychange")); });

test("a highlight, a book and a reading position made on the iPad reach the iPhone; offline edits and a conflict converge", async ({ browser }, info) => {
  test.skip(info.project.name !== "webkit", "two emulated devices (iPad mini + iPhone) run once, in WebKit");
  test.setTimeout(240_000);
  const ipad = await device(browser, "ipad");
  await reset(ipad.page);

  // iPad: add the book, read to a chapter, keep a passage with a comment.
  await addBook(ipad.page);
  await synced(ipad.page);
  await openChapter(ipad.page);
  await highlight(ipad.page, PHRASE, "from the iPad #idea");
  await ipad.page.keyboard.press("ArrowRight");
  await ipad.page.keyboard.press("ArrowRight");
  await ipad.page.waitForTimeout(500);
  await synced(ipad.page);
  const serverNow = await serverRecords(ipad.page);
  expect(serverNow.counts).toMatchObject({ book: 1, highlight: 1, files: 2 }); // epub + cover
  expect(serverNow.files.map((f) => f.name).sort()).toContain("book.epub");

  // iPhone: a fresh browser signs in to the same server and finds everything.
  const iphone = await device(browser, "iphone");
  await iphone.page.goto("/");
  await expect(iphone.page.getByRole("button", { name: "Pride and Prejudice" }).first()).toBeVisible({ timeout: 20_000 });
  await synced(iphone.page);
  // Not downloaded yet: the cover says so.
  await expect(iphone.page.getByTestId("cloud-badge")).toBeVisible();
  await iphone.page.screenshot({ path: `${shots}/sync_iphone_cloud_book.png` });
  await iphone.page.getByRole("button", { name: "Vault" }).click();
  await expect(iphone.page.getByTestId("vault-item")).toHaveCount(1);
  await expect(iphone.page.getByTestId("vault-item")).toContainText(PHRASE);
  await expect(iphone.page.getByTestId("item-comment")).toContainText("from the iPad");
  await iphone.page.screenshot({ path: `${shots}/sync_iphone_vault_from_ipad.png` });
  // Opening the book downloads it and lands where the iPad stopped (same chapter), highlight painted.
  await iphone.page.getByRole("button", { name: /Library/ }).first().click();
  await iphone.page.getByRole("button", { name: "Pride and Prejudice" }).first().click();
  await expect(iphone.page.getByTestId("reader")).toBeVisible();
  await expect(iphone.page.getByTestId("page-label")).toHaveText(/Page \d+/, { timeout: 30_000 });
  await expect(iphone.page.locator(".chapter")).toContainText("CHAPTER VII");
  expect((await local(iphone.page)).highlights).toHaveLength(1);
  await iphone.page.screenshot({ path: `${shots}/sync_iphone_reader_after_download.png` });
  await iphone.page.getByRole("button", { name: /Library/ }).click();

  // Live cross-device: a second highlight made on the iPad while the iPhone has the Vault open.
  await iphone.page.getByRole("button", { name: "Vault" }).click();
  await highlight(ipad.page, "Mr. Darcy bowed", "second, live");
  await synced(ipad.page);
  await poke(iphone.page);
  await expect(iphone.page.getByTestId("vault-item")).toHaveCount(2, { timeout: 20_000 });

  // Both go offline and edit. The indicator is calm and honest.
  await ipad.context.setOffline(true);
  await iphone.context.setOffline(true);
  await ipad.page.getByRole("button", { name: /Library/ }).click();
  await ipad.page.getByRole("button", { name: "Vault" }).click();
  await expect(ipad.page.getByTestId("vault-item")).toHaveCount(2);
  const edit = async (page: Page, row: number, text: string) => {
    const item = page.getByTestId("vault-item").nth(row);
    await item.getByTestId("card-more").click(); // Edit and Remove sit under ⋯
    await item.getByRole("button", { name: /comment/ }).click();
    await page.getByLabel("Comment").fill(text);
    await saveVaultComment(page, item);
  };
  const order = async (page: Page) => page.getByTestId("vault-item").evaluateAll((els) => els.map((el) => el.textContent || ""));
  const rowOf = async (page: Page, phrase: string) => (await order(page)).findIndex((text) => text.includes(phrase));
  // Conflict: the same comment edited on both; the later write wins. Other fields merge: the iPad deletes the second passage while the iPhone comments on it.
  await edit(ipad.page, await rowOf(ipad.page, PHRASE), "iPad edit (earlier)");
  await ipad.page.waitForTimeout(40);
  await edit(iphone.page, await rowOf(iphone.page, PHRASE), "iPhone edit (later) #winner");
  await iphone.page.waitForTimeout(40);
  const darcy = ipad.page.getByTestId("vault-item").nth(await rowOf(ipad.page, "Mr. Darcy bowed"));
  await darcy.getByTestId("card-more").click();
  await darcy.getByRole("button", { name: "Remove from Vault" }).click();
  await edit(iphone.page, await rowOf(iphone.page, "Mr. Darcy bowed"), "comment on the one the iPad deleted");
  await expect(ipad.page.getByTestId("sync-status")).toHaveAttribute("data-state", "offline");
  await expect(iphone.page.getByTestId("sync-status")).toHaveAttribute("data-state", "offline");
  expect((await local(ipad.page)).outbox).toBeGreaterThan(0);
  await ipad.page.screenshot({ path: `${shots}/sync_ipad_offline_pending.png` });

  // Back online: both converge, nothing lost, nothing resurrected.
  await ipad.context.setOffline(false);
  await iphone.context.setOffline(false);
  await poke(ipad.page);
  await poke(iphone.page);
  await synced(ipad.page, 30_000);
  await synced(iphone.page, 30_000);
  await poke(ipad.page);
  await poke(iphone.page);
  await synced(ipad.page, 30_000);
  const visible = async (page: Page) => (await local(page)).highlights.filter((h) => !h.deleted).map((h) => `${h.text}|${h.note}`).sort();
  await expect.poll(async () => JSON.stringify(await visible(ipad.page)) === JSON.stringify(await visible(iphone.page)), { timeout: 30_000 }).toBe(true);
  const final = await visible(ipad.page);
  expect(final).toEqual([`${PHRASE}|iPhone edit (later) #winner`]);
  const records = await serverRecords(ipad.page);
  const second = records.records.find((r) => r.kind === "highlight" && String(r.f.text?.[0]).includes("Mr. Darcy bowed"))!;
  expect(second.f.deleted[0]).toBe(true); // tombstone kept on the server
  expect(second.f.note[0]).toBe("comment on the one the iPad deleted"); // and the other device's field edit merged in
  await expect(iphone.page.getByTestId("vault-item")).toHaveCount(1);
  await ipad.context.close();
  await iphone.context.close();
});

test("eviction: clear the browser's storage, reopen, and everything comes back from the server", async ({ browser }, info) => {
  test.setTimeout(150_000);
  const { context, page } = await device(browser, info.project.name === "webkit-iphone" ? "iphone" : info.project.name.startsWith("ipad") ? "ipad" : "desktop");
  await reset(page);
  await addBook(page);
  await openChapter(page);
  await highlight(page, PHRASE, "keep this forever #second-brain");
  await page.getByRole("button", { name: "Aa" }).click();
  await page.getByLabel("Text size").fill("27");
  await page.getByTestId("settings").getByRole("button", { name: "Done" }).click();
  await page.waitForTimeout(600);
  await page.getByRole("button", { name: /Library/ }).click();
  await synced(page);
  expect((await serverRecords(page)).counts).toMatchObject({ book: 1, highlight: 1, settings: 1 });

  // The browser throws everything away (what iOS can do to an unused site).
  await page.evaluate(async () => {
    try { const root = await navigator.storage.getDirectory(); await root.removeEntry("books", { recursive: true }); } catch { /* no opfs */ }
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase("vellum");
  });
  await page.reload();
  expect(await page.evaluate(() => indexedDB.databases().then((dbs) => dbs.length))).toBeGreaterThanOrEqual(0);
  await expect(page.getByRole("button", { name: "Pride and Prejudice" }).first()).toBeVisible({ timeout: 20_000 });
  await synced(page);
  const after = await local(page);
  expect(after.highlights).toHaveLength(1);
  expect(after.highlights[0].note).toBe("keep this forever #second-brain");
  // The Vault is whole again, and the book opens (its file is fetched back from the server).
  await page.getByRole("button", { name: "Vault" }).click();
  await expect(page.getByTestId("vault-item")).toContainText(PHRASE);
  await page.getByRole("button", { name: /Library/ }).first().click();
  await page.getByRole("button", { name: "Pride and Prejudice" }).first().click();
  await expect(page.getByTestId("page-label")).toHaveText(/Page \d+/, { timeout: 30_000 });
  await expect(page.locator(".chapter")).toContainText("CHAPTER VII");
  // Settings came back too.
  await page.getByRole("button", { name: "Aa" }).click();
  await expect(page.getByTestId("size-value")).toHaveText("27");
  await context.close();
});

test("storage status and the sync row show in settings; the server may be offline without losing a write", async ({ browser }, info) => {
  const { context, page } = await device(browser, info.project.name === "webkit-iphone" ? "iphone" : info.project.name.startsWith("ipad") ? "ipad" : "desktop");
  await reset(page);
  await addBook(page);
  await openChapter(page);
  await page.getByRole("button", { name: "Aa" }).click();
  const data = page.getByTestId("data-section");
  await data.scrollIntoViewIfNeeded();
  await expect(data.getByTestId("sync-label")).toHaveText("Synced");
  await expect(data.getByTestId("persist-label")).not.toHaveText("Checking…");
  await expect(data.getByTestId("persist-label")).toHaveText(/Protected from clearing|Browser may clear it|Storage status unavailable/);
  console.log(`PERSIST ${info.project.name}: ${await data.getByTestId("persist-label").textContent()}`);
  if (info.project.name === "ipad-mini") await page.screenshot({ path: `${shots}/sync_ipad_settings_data.png` });
  await page.getByTestId("settings").getByRole("button", { name: "Done" }).click();
  // A write while the server is unreachable stays in the outbox, then goes out by itself.
  await context.setOffline(true);
  await highlight(page, PHRASE, "written offline");
  await expect(page.getByTestId("sync-status")).toHaveAttribute("data-state", "offline");
  expect((await local(page)).outbox).toBeGreaterThan(0);
  expect((await serverRecords(page.context().pages()[0]).catch(() => ({ counts: { highlight: -1 } }))).counts.highlight).not.toBe(1);
  await context.setOffline(false);
  await poke(page);
  await synced(page, 30_000);
  expect((await serverRecords(page)).counts.highlight).toBe(1);
  await context.close();
});

test("export: one Markdown page per book with quotes, answers, comments, #tags, links back, handwriting text and PNGs, plus full JSON; import restores a deleted entry", async ({ browser }, info) => {
  test.skip(info.project.name !== "chromium" && info.project.name !== "ipad-mini", "export runs on a desktop and an iPad engine");
  test.setTimeout(150_000);
  const { context, page } = await device(browser, info.project.name === "ipad-mini" ? "ipad" : "desktop");
  await reset(page);
  await addBook(page);
  await openChapter(page);
  await highlight(page, PHRASE, "worth remembering #idea #austen");
  await page.getByRole("button", { name: /Library/ }).click();
  await synced(page);
  // Add a handwritten note with OCR text and an AI answer by importing a small Vellum JSON (also exercises import).
  const book = (await local(page)).books[0];
  const mine = (await local(page)).highlights[0];
  const strokes = [encodeStroke([[4, 4, 0.5], [30, 40, 0.6], [60, 8, 0.5], [90, 44, 0.6]]), encodeStroke([[10, 50, 0.5], [100, 52, 0.5]])];
  const extra = {
    id: "ink-entry-1", bookId: book.id, spineIndex: 3, start: 100, end: 140, text: "It is a truth universally acknowledged", chapterTitle: "CHAPTER I.", createdAt: Date.now() - 5000,
    note: "#handwriting practice",
    answer: { intent: "explain", label: "Explain simply", text: "Austen opens with irony." },
    thread: [{ q: "Simpler?", a: "Rich men are assumed to want wives." }],
    ink: { w: 120, h: 70, strokes, text: "lighthouse", createdAt: Date.now() - 4000 },
    updatedAt: Date.now() - 4000,
  };
  const json = { format: "vellum-vault-1", exportedAt: new Date().toISOString(), origin: SERVER, books: [], highlights: [extra], settings: {} };
  writeFileSync("test-results/import-seed.json", JSON.stringify(json));
  await page.getByRole("button", { name: "Vault" }).click();
  await page.getByTestId("vault-more").click();
  await page.getByTestId("vault-data").click();
  await page.getByTestId("import-file").setInputFiles("test-results/import-seed.json");
  await expect(page.getByTestId("data-note")).toContainText("Restored 1 passage");
  await expect(page.getByTestId("vault-item")).toHaveCount(2);

  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("export-vault").click()]);
  const path = `test-results/export-${info.project.name}.zip`;
  await download.saveAs(path);
  const files = unzipSync(new Uint8Array(readFileSync(path)));
  const names = Object.keys(files);
  expect(names).toContain("vellum-vault.json");
  const pages = names.filter((n) => n.startsWith("pages/") && n.endsWith(".md"));
  expect(pages).toEqual(["pages/Pride and Prejudice.md"]);
  const md = strFromU8(files[pages[0]]);
  expect(md).toContain("title: \"Pride and Prejudice\"");
  expect(md).toContain(`> ${PHRASE}`);
  expect(md).toContain("Note: worth remembering #idea #austen");
  expect(md).toContain("Tags: #idea #austen");
  expect(md).toContain(`${SERVER}/read/${encodeURIComponent(book.id)}?hl=${encodeURIComponent(String(mine.id))}`);
  expect(md).toContain("Explain simply: Austen opens with irony.");
  expect(md).toContain("Q: Simpler?");
  expect(md).toContain("Handwritten note: lighthouse");
  expect(md).toContain("![Handwriting](../assets/ink-entry-1.png)");
  const png = files["assets/ink-entry-1.png"];
  expect([...png.slice(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  expect(png.length).toBeGreaterThan(300);
  const full = JSON.parse(strFromU8(files["vellum-vault.json"]));
  expect(full.format).toBe("vellum-vault-1");
  expect(full.highlights.map((h: { id: string }) => h.id).sort()).toEqual(["ink-entry-1", mine.id].sort());
  expect(full.books[0].title).toBe("Pride and Prejudice");
  console.log(`EXPORT ${info.project.name}: ${names.length} files, md ${md.length} chars, png ${png.length} bytes`);

  // Restore: remove an entry, import the exported JSON, it is back (and goes back to the server).
  await page.getByTestId("vault-item").filter({ hasText: PHRASE }).getByTestId("card-more").click();
  await page.getByTestId("vault-item").filter({ hasText: PHRASE }).getByRole("button", { name: "Remove from Vault" }).click();
  await expect(page.getByTestId("vault-item")).toHaveCount(1);
  await synced(page);
  writeFileSync("test-results/import-restore.json", strFromU8(files["vellum-vault.json"]));
  await page.getByTestId("import-file").setInputFiles("test-results/import-restore.json");
  await expect(page.getByTestId("data-note")).toContainText("Restored 1 passage");
  await expect(page.getByTestId("vault-item")).toHaveCount(2);
  await synced(page);
  const back = (await serverRecords(page)).records.find((r) => r.id === mine.id)!;
  expect(back.f.deleted?.[0] ?? null).toBe(null);
  await context.close();
});

test("initial sync of 2,000 entries (15% handwritten) on a new device", async ({ browser, request }, info) => {
  test.skip(!["chromium", "ipad-mini"].includes(info.project.name), "perf on a desktop engine and iPad mini");
  test.setTimeout(180_000);
  await request.post(`${SERVER}/api/__reset`);
  const books = Array.from({ length: 12 }, (_, i) => ({ kind: "book", id: `perf-book-${i}`, f: { title: [`Perf book ${i}`, 1], author: ["A. Writer", 1], addedAt: [1000 + i, 1], wordCount: [90000, 1], color: ["#7a2e2e", 1], ink: ["#fff", 1], progress: [0.1, 1], spine: [Array.from({ length: 30 }, (_, k) => ({ href: `c${k}.xhtml`, title: `Chapter ${k}`, chars: 9000 })), 1], toc: [[], 1] } }));
  const stroke = encodeStroke(Array.from({ length: 60 }, (_, k) => [k * 2, 20 + Math.sin(k / 3) * 12, 0.5] as [number, number, number]));
  const rows = Array.from({ length: 2000 }, (_, i) => {
    const f: Record<string, [unknown, number]> = {
      bookId: [`perf-book-${i % 12}`, 1], spineIndex: [i % 30, 1], start: [i * 3, 1], end: [i * 3 + 90, 1], chapterTitle: [`Chapter ${i % 30}`, 1], createdAt: [2_000_000 + i, 1],
      text: [`Quoted passage number ${i}: ` + "the quick brown fox jumps over the lazy dog ".repeat(3), 1],
      prefix: ["…before the passage, some context ", 1], suffix: [" after the passage, more context…", 1], note: [i % 3 === 0 ? `my comment ${i} #tag${i % 7}` : null, 1],
    };
    if (i % 4 === 0) f.answer = [{ intent: "explain", label: "Explain simply", text: "A short answer about the passage. ".repeat(6) }, 1];
    if (i % 20 === 0) f.thread = [[{ q: "Simpler?", a: "Yes. ".repeat(10) }], 1];
    if (i % 100 < 15) f.ink = [{ w: 140, h: 60, strokes: [stroke, stroke, stroke, stroke], text: `word${i}`, createdAt: 1 }, 1];
    return { kind: "highlight", id: `perf-${i}`, f };
  });
  const send = async (changes: unknown[]) => expect((await request.post(`${SERVER}/api/sync`, { data: { changes, pull: false } })).ok()).toBe(true);
  await send(books);
  for (let i = 0; i < rows.length; i += 250) await send(rows.slice(i, i + 250));
  expect((await (await request.get(`${SERVER}/api/sync/status`)).json()).highlight).toBe(2000);

  const { context, page } = await device(browser, info.project.name === "ipad-mini" ? "ipad" : "desktop");
  const started = Date.now();
  await page.goto("/");
  let seen = 0;
  const trail: string[] = [];
  await expect.poll(async () => { seen = (await local(page)).highlights.length; trail.push(`${Date.now() - started}:${seen}`); return seen; }, { timeout: 90_000, intervals: [100] }).toBe(2000).catch((error) => { console.log(`SYNCTRAIL ${trail.slice(-12).join(" ")}`); throw error; });
  const ms = Date.now() - started;
  await synced(page, 60_000);
  const total = Date.now() - started;
  const bytes = JSON.stringify((await serverRecords(page)).records).length;
  console.log(`SYNC2000 ${info.project.name}: 2000 highlights + 12 books on screen in ${ms} ms (idle and synced ${total} ms), payload ${(bytes / 1e6).toFixed(2)} MB`);
  expect(ms).toBeLessThan(15_000);
  await page.getByRole("button", { name: "Vault" }).click();
  await expect(page.getByTestId("vault-item").first()).toBeVisible();
  await context.close();
});

const ARTICLE = "http://127.0.0.1:4799/article.html";
const ARTICLE_PHRASE = "rarest and purest form of generosity";

async function wipeDevice(page: Page) {
  await page.evaluate(async () => {
    const names = ((await indexedDB.databases?.()) || []).map((db) => db.name).filter((name): name is string => Boolean(name));
    await Promise.all(names.map((name) => new Promise<void>((resolve, reject) => {
      const req = indexedDB.deleteDatabase(name);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
      req.onblocked = () => resolve();
    })));
    try {
      const root = await navigator.storage.getDirectory();
      const entries = (root as FileSystemDirectoryHandle & { entries?: () => AsyncIterable<[string, FileSystemHandle]> }).entries;
      if (entries) {
        for await (const [name] of entries.call(root)) await root.removeEntry(name, { recursive: true });
      }
    } catch { /* some browsers have no OPFS in this context */ }
  });
  await page.reload();
}

test("cleared IndexedDB still opens an article from the server copy (iPhone WebKit included)", async ({ browser }, info) => {
  test.skip(!["webkit", "webkit-iphone"].includes(info.project.name), "runs on desktop and iPhone WebKit");
  test.setTimeout(120_000);
  const phone = await device(browser, info.project.name === "webkit-iphone" ? "iphone" : "desktop");
  await reset(phone.page);
  await phone.page.goto("/");
  await expect(phone.page.getByText("No books yet")).toBeVisible();
  await phone.page.getByRole("button", { name: "Add link" }).click();
  await phone.page.getByLabel("Article link").fill(ARTICLE);
  await phone.page.getByTestId("link-form").getByRole("button", { name: "Open" }).click();
  await expect(phone.page.getByTestId("reader")).toHaveAttribute("data-kind", "article", { timeout: 20_000 });
  await expect(phone.page.frameLocator("iframe[data-testid=page]").locator("#flow")).toContainText(ARTICLE_PHRASE, { timeout: 20_000 });
  const phrase = "The margin is where understanding happens in place";
  await bringIntoView(phone.page, phrase);
  await select(phone.page, phrase);
  await phone.page.getByTestId("chips").getByRole("button", { name: "Save to Vault" }).click();
  await expect(phone.page.getByTestId("saved")).toBeVisible();
  await phone.page.getByRole("button", { name: "Library", exact: true }).click();
  await synced(phone.page);
  const remote = await serverRecords(phone.page);
  expect(remote.files.some((file) => file.name === "article.html")).toBe(true);
  const title = "The Quiet Art of Attention";

  // Simulate a new home-screen shortcut: empty IndexedDB and OPFS, metadata still on the server.
  await wipeDevice(phone.page);
  await expect(phone.page.getByRole("button", { name: title }).first()).toBeVisible({ timeout: 20_000 });
  await synced(phone.page);
  await phone.page.getByRole("button", { name: title }).first().click();
  await expect(phone.page.getByTestId("reader")).toBeVisible();
  await expect(phone.page.frameLocator("iframe[data-testid=page]").locator("#flow")).toContainText(ARTICLE_PHRASE, { timeout: 20_000 });
  await expect(phone.page.getByTestId("page-label")).toHaveText(/\d+%/);
  await expect(phone.page.getByText("missing from this device")).toHaveCount(0);
  await phone.page.getByRole("button", { name: "Library", exact: true }).click();
  await phone.page.getByRole("button", { name: "Vault" }).click();
  await expect(phone.page.getByTestId("vault-item")).toContainText(phrase);
  await phone.page.getByTestId("vault-item").locator(".quote").click();
  await expect(phone.page.frameLocator("iframe[data-testid=page]").locator("#flow")).toContainText(phrase, { timeout: 20_000 });
  await phone.context.close();
});

test("an article with a source URL but no server file is re-fetched under the same id", async ({ browser }, info) => {
  test.skip(!["webkit", "webkit-iphone"].includes(info.project.name), "runs on desktop and iPhone WebKit");
  test.setTimeout(120_000);
  const phone = await device(browser, info.project.name === "webkit-iphone" ? "iphone" : "desktop");
  await reset(phone.page);
  const now = Date.now();
  const bookId = "a-refetch-same-id-000001";
  const highlightId = "11111111-2222-4333-8444-555555555555";
  const changes = [
    { kind: "book", id: bookId, f: {
      title: ["The Quiet Art of Attention", now],
      author: ["Field Notes", now],
      addedAt: [now, now],
      wordCount: [400, now],
      color: ["#334455", now],
      ink: ["#fff", now],
      progress: [0, now],
      spine: [[{ href: "article.html", title: "The Quiet Art of Attention", chars: 1000 }], now],
      toc: [[{ title: "The Quiet Art of Attention", href: "article.html", spineIndex: 0 }], now],
      kind: ["article", now],
      url: [ARTICLE, now],
      siteName: ["Field Notes", now],
    } },
    { kind: "highlight", id: highlightId, f: {
      bookId: [bookId, now],
      spineIndex: [0, now],
      start: [0, now],
      end: [20, now],
      text: [ARTICLE_PHRASE, now],
      chapterTitle: ["The Quiet Art of Attention", now],
      createdAt: [now, now],
      href: ["article.html", now],
      sourceTitle: ["The Quiet Art of Attention", now],
      sourceKind: ["article", now],
      url: [ARTICLE, now],
    } },
  ];
  expect((await phone.page.request.post(`${SERVER}/api/sync`, { data: { changes, pull: false } })).ok()).toBe(true);
  expect((await serverRecords(phone.page)).files).toEqual([]);

  await phone.page.goto("/");
  await expect(phone.page.getByRole("button", { name: "The Quiet Art of Attention" }).first()).toBeVisible({ timeout: 20_000 });
  await phone.page.getByRole("button", { name: "The Quiet Art of Attention" }).first().click();
  await expect(phone.page.getByTestId("reader")).toBeVisible();
  await expect(phone.page.frameLocator("iframe[data-testid=page]").locator("#flow")).toContainText(ARTICLE_PHRASE, { timeout: 20_000 });
  await expect(phone.page.getByText("missing from this device")).toHaveCount(0);
  await synced(phone.page);
  const after = await serverRecords(phone.page);
  expect(after.files.some((file) => file.book_id === bookId && file.name === "article.html")).toBe(true);
  expect(after.records.filter((row) => row.kind === "highlight" && row.id === highlightId)).toHaveLength(1);
  await phone.page.getByRole("button", { name: "Library", exact: true }).click();
  await phone.page.getByRole("button", { name: "Vault" }).click();
  await expect(phone.page.getByTestId("vault-item")).toContainText(ARTICLE_PHRASE);
  await phone.page.getByTestId("vault-item").locator(".quote").click();
  await expect(phone.page.frameLocator("iframe[data-testid=page]").locator("#flow")).toContainText(ARTICLE_PHRASE, { timeout: 20_000 });
  await phone.context.close();
});
