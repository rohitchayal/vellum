import { test, expect, devices, type Browser, type Page } from "playwright/test";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

// PDFs in the Library: add, cover, read (scroll or pages), zoom, highlight into the Vault, place kept and synced.
const PDF = "e2e/pdf/harbour.pdf";
const MIXED = "e2e/pdf/mixed.pdf";
const SERVER = "http://127.0.0.1:4734";
test.use({ serviceWorkers: "block" });

async function fresh(page: Page) {
  await page.goto("/");
  await page.evaluate(() => indexedDB.deleteDatabase("vellum"));
  await page.evaluate(() => { localStorage.removeItem("vellum:pdf-mode"); });
  await page.reload();
}

async function addPdf(page: Page, file = PDF, title = "The Harbour Ledger") {
  await page.setInputFiles("input[type=file]", [file]);
  await expect(page.getByRole("button", { name: title }).first()).toBeVisible({ timeout: 20_000 });
}

async function openPdf(page: Page, title = "The Harbour Ledger") {
  await page.getByRole("button", { name: title }).first().click();
  await expect(page.locator(".pdf-page.drawn").first()).toBeVisible({ timeout: 20_000 });
}

/** Select the first visible run of a phrase in a page's text layer (as a long-press or drag would). */
async function selectPhrase(page: Page, phrase: string, length = 30) {
  await expect.poll(() => page.locator(".pdf-page .textLayer span", { hasText: phrase }).count(), { timeout: 15_000 }).toBeGreaterThan(0);
  await page.evaluate(({ phrase, length }) => {
    const spans = [...document.querySelectorAll(".pdf-page .textLayer span")].filter((s) => (s.textContent || "").includes(phrase));
    const span = spans.find((el) => { const r = el.getBoundingClientRect(); return r.top > 70 && r.bottom < innerHeight - 70; }) || spans[0];
    if (!span?.firstChild) throw new Error(`no visible "${phrase}"`);
    const text = span.firstChild as Text;
    const at = text.data.indexOf(phrase);
    const range = document.createRange();
    range.setStart(text, at);
    range.setEnd(text, Math.min(text.length, at + length));
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  }, { phrase, length });
  await expect(page.getByTestId("pdf-pop")).toBeVisible();
}

test("a PDF is added to the Library with page 1 as its cover, and pdf.js loads only when it is needed", async ({ page }) => {
  const pdfjs: string[] = [];
  page.on("request", (request) => { if (/pdf\.worker|\/pdf-[\w-]+\.js|PdfReaderPage/.test(request.url())) pdfjs.push(request.url()); });
  await fresh(page);
  await page.waitForLoadState("networkidle");
  expect(pdfjs, "no PDF code on the Library's first load").toEqual([]);
  await addPdf(page);
  const card = page.getByTestId("cover-card").filter({ hasText: "The Harbour Ledger" });
  await expect(card).toHaveAttribute("data-kind", "pdf");
  await expect(card.locator(".plate-tag")).toHaveText("PDF");
  await expect.poll(() => card.locator(".plate").evaluate((el) => getComputedStyle(el).backgroundImage)).toContain("blob:");
  // Adding the same file again keeps one book.
  await addPdf(page);
  await expect(page.getByTestId("cover-card")).toHaveCount(1);
  await page.getByTestId("view-list").click();
  await expect(page.getByTestId("list-row")).toContainText("PDF · 13 pages");
  await page.getByTestId("view-grid").click();
  await openPdf(page);
  await expect(page.getByTestId("page-label")).toHaveText("Page 1 of 13");
  expect(pdfjs.some((url) => url.includes("pdf.worker"))).toBe(true);
  const perf = await page.evaluate(() => window.__vellumPerf?.readerOpenMs || 0);
  expect(perf).toBeGreaterThan(0);
  expect(perf).toBeLessThan(4000);
});

test("pages turn, the place is kept across a reload and shows in the Library", async ({ page }, testInfo) => {
  await fresh(page);
  await addPdf(page);
  await openPdf(page);
  const phone = testInfo.project.name === "webkit-iphone";
  await expect(page.locator(".pdf-reader")).toHaveAttribute("data-mode", phone ? "scroll" : "pages");
  if (phone) {
    // Scroll mode: stacked pages fitted to the width. A finger on the page is what marks it as reading on.
    await page.getByTestId("pdf-scroll").dispatchEvent("pointerdown", { isPrimary: false });
    for (let i = 0; i < 6; i++) { await page.getByTestId("pdf-scroll").evaluate((el) => el.scrollBy(0, el.clientHeight)); await page.waitForTimeout(120); }
  } else {
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
  }
  await expect(page.getByTestId("page-label")).not.toHaveText("Page 1 of 13");
  // Settled (a page turn slides).
  let label = "";
  await expect.poll(async () => { const now = (await page.getByTestId("page-label").textContent())!; const same = now === label; label = now; return same; }, { intervals: [400] }).toBe(true);
  await page.waitForTimeout(1200); // the place is written shortly after the reader stops
  await page.reload();
  await expect(page.locator(".pdf-page.drawn").first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("page-label")).toHaveText(label);
  await page.getByRole("button", { name: "Library" }).click();
  await page.getByTestId("tab-reading").click();
  await expect(page.getByTestId("library")).toContainText("The Harbour Ledger");
});

test("a highlight goes to the Vault with its page, and the Vault jumps back to it", async ({ page }) => {
  await fresh(page);
  await addPdf(page);
  await openPdf(page);
  await page.getByRole("button", { name: "Contents" }).click();
  await page.getByTestId("toc").getByRole("button", { name: /Chapter 2\. Lanterns at Dusk/ }).click();
  await expect(page.getByTestId("page-label")).toHaveText(/Page 4 of 13/);
  await selectPhrase(page, "Paragraph 1 of Lanterns", 33);
  await page.getByTestId("pdf-highlight").click();
  await expect(page.getByTestId("pdf-mark").first()).toBeVisible();
  await expect(page.getByTestId("toast")).toHaveText("Saved to your Vault");
  // A note on it, from tapping the kept passage.
  const mark = page.getByTestId("pdf-mark").first();
  const box = (await mark.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.getByTestId("pdf-mark-pop").getByRole("button", { name: "Note" }).click();
  await page.getByTestId("pdf-note-field").fill("Counting as hope #ledger");
  await page.getByTestId("pdf-note-save").click();
  await expect(page.getByTestId("toast")).toHaveText("Note saved");
  // In the Vault: the words, the page, the note.
  await page.getByRole("button", { name: "Library" }).click();
  await page.goto("/vault");
  const item = page.getByText("Paragraph 1 of Lanterns at Dusk", { exact: false }).first();
  await expect(item).toBeVisible();
  await expect(page.getByText(/p\. 4|Page 4/).first()).toBeVisible();
  // Jump back.
  const id = await page.evaluate(() => new Promise<string>((resolve) => {
    const open = indexedDB.open("vellum");
    open.onsuccess = () => { const r = open.result.transaction("highlights").objectStore("highlights").getAll(); r.onsuccess = () => resolve((r.result as { id: string; note?: string }[]).find((h) => h.note?.includes("#ledger"))!.id); };
  }));
  const bookId = await page.evaluate(() => new Promise<string>((resolve) => {
    const open = indexedDB.open("vellum");
    open.onsuccess = () => { const r = open.result.transaction("books").objectStore("books").getAll(); r.onsuccess = () => resolve((r.result as { id: string }[])[0].id); };
  }));
  await page.goto(`/read/${bookId}?hl=${id}`);
  await expect(page.getByTestId("page-label")).toHaveText(/Page 4 of 13/, { timeout: 20_000 });
  await expect(page.locator(".pdf-mark.flash").first()).toBeVisible();
  // Remove it: to the Bin, with Undo.
  await page.waitForTimeout(1900);
  const again = (await page.getByTestId("pdf-mark").first().boundingBox())!;
  await page.mouse.click(again.x + again.width / 2, again.y + again.height / 2);
  await page.getByTestId("pdf-mark-remove").click();
  await expect(page.getByTestId("pdf-mark")).toHaveCount(0);
});

test("zoom: ⌘+ or a trackpad pinch zooms in sharply, Fit goes back", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "pointer zoom is a laptop test; touch pinch is covered in the phone test");
  await fresh(page);
  await addPdf(page);
  await openPdf(page);
  const before = await page.locator(".pdf-page.drawn").first().boundingBox();
  await page.keyboard.press("Control+=");
  await expect(page.getByTestId("pdf-zoom-chip")).toHaveText(/125% · Fit/);
  await page.getByTestId("pdf-zoom-chip").click();
  await expect(page.getByTestId("pdf-zoom-chip")).toHaveCount(0);
  const page1 = page.locator(".pdf-page.drawn").first();
  const box = (await page1.boundingBox())!;
  // A trackpad pinch arrives as ctrl + wheel.
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 3);
  for (let i = 0; i < 6; i++) { await page.keyboard.down("Control"); await page.mouse.wheel(0, -12); await page.keyboard.up("Control"); }
  await expect(page.getByTestId("pdf-zoom-chip")).toHaveText(/\d{3}% · Fit/);
  // Re-rendered for the new size (not a stretched bitmap).
  await expect.poll(async () => page.evaluate((W) => {
    const el = [...document.querySelectorAll(".pdf-page.drawn")].find((p) => { const r = p.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; })!;
    const canvas = el.querySelector("canvas")!;
    const w = el.getBoundingClientRect().width;
    // Bigger on screen, and its bitmap has a full device pixel per CSS pixel at that size.
    return w > W * 1.4 && canvas.width / w >= devicePixelRatio * 0.9;
  }, before!.width)).toBe(true);
  await page.keyboard.press("Control+0");
  await expect(page.getByTestId("pdf-zoom-chip")).toHaveCount(0);
  const after = await page.locator(".pdf-page.drawn").first().boundingBox();
  expect(Math.round(after!.height)).toBe(Math.round(before!.height));
});

test("phone: pinch to zoom keeps the words under the fingers", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "webkit-iphone", "phone only");
  await fresh(page);
  await addPdf(page);
  await openPdf(page);
  await page.getByTestId("pdf-scroll").evaluate((el) => el.scrollBy(0, 700));
  await page.waitForTimeout(300);
  const at = { x: 200, y: 420 };
  const probe = () => page.evaluate(({ x, y }) => {
    const el = document.elementsFromPoint(x, y).find((node) => node.classList.contains("pdf-page")) as HTMLElement;
    const r = el.getBoundingClientRect();
    return { page: el.dataset.page, fx: (x - r.left) / r.width, fy: (y - r.top) / r.height };
  }, at);
  const before = await probe();
  await page.evaluate(({ x, y }) => {
    const el = document.querySelector(".pdf-scroll")!;
    // WebKit has no Touch constructor; the handlers only read identifier/clientX/clientY.
    const touch = (id: number, tx: number) => ({ identifier: id, target: el, clientX: tx, clientY: y, pageX: tx, pageY: y });
    const fire = (type: string, d: number) => {
      const list = [touch(1, x - d / 2), touch(2, x + d / 2)];
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, "touches", { value: type === "touchend" ? [] : list });
      Object.defineProperty(event, "changedTouches", { value: list });
      Object.defineProperty(event, "targetTouches", { value: type === "touchend" ? [] : list });
      el.dispatchEvent(event);
    };
    fire("touchstart", 80);
    for (let i = 1; i <= 6; i++) fire("touchmove", 80 + 20 * i);
    fire("touchend", 200);
  }, at);
  await expect(page.getByTestId("pdf-zoom-chip")).toHaveText(/250%/);
  const after = await probe();
  expect(after.page).toBe(before.page);
  expect(Math.abs(after.fx - before.fx)).toBeLessThan(0.02);
  expect(Math.abs(after.fy - before.fy)).toBeLessThan(0.02);
});

test("pages of different sizes each keep their shape", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "layout maths, one browser is enough");
  await fresh(page);
  await addPdf(page, MIXED, "Mixed Sizes");
  await openPdf(page, "Mixed Sizes");
  await page.getByTestId("pdf-display").click();
  await page.getByTestId("pdf-mode-scroll").click();
  await page.keyboard.press("Escape");
  await expect.poll(() => page.locator(".pdf-page.drawn").count(), { timeout: 10_000 }).toBe(3);
  const ratios = await page.locator(".pdf-page").evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return Math.round((r.width / r.height) * 100) / 100; }));
  expect(ratios).toEqual([0.71, 1.41, 0.71]);
});

// ---- across devices (durable store on port 4734) ----

async function device(browser: Browser, kind: "iphone" | "laptop") {
  const options = kind === "iphone" ? devices["iPhone 14"] : { viewport: { width: 1280, height: 800 } };
  const context = await browser.newContext({ ...options, baseURL: SERVER, serviceWorkers: "block" });
  await context.addInitScript(() => { try { localStorage.setItem("vellum:chrome-hold", "1"); } catch { /* opaque */ } });
  return { context, page: await context.newPage() };
}
async function synced(page: Page) {
  await expect(page.getByTestId("sync-status").first()).toHaveAttribute("data-state", "synced", { timeout: 20_000 });
  await expect(page.getByTestId("sync-status").first()).toHaveAttribute("data-pending", "0", { timeout: 20_000 });
}

test("a PDF added on the laptop opens on the phone, at the page the laptop reached", async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "runs its own two devices");
  test.setTimeout(120_000);
  expect((await (await browser.newContext()).request.post(`${SERVER}/api/__reset`)).ok()).toBe(true);
  const laptop = await device(browser, "laptop");
  await laptop.page.goto("/");
  await addPdf(laptop.page);
  await synced(laptop.page);
  await openPdf(laptop.page);
  for (let i = 0; i < 3; i++) await laptop.page.keyboard.press("ArrowRight");
  // A wide laptop shows spreads: cover, 2–3, 4–5, 6–7.
  await expect(laptop.page.getByTestId("page-label")).toHaveText("Page 6 of 13");
  const reached = "Page 6 of 13";
  await laptop.page.waitForTimeout(1200);
  await laptop.page.getByRole("button", { name: "Library" }).click();
  await synced(laptop.page);

  const phone = await device(browser, "iphone");
  await phone.page.goto("/");
  const card = phone.page.getByTestId("cover-card").filter({ hasText: "The Harbour Ledger" });
  await expect(card).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => card.locator(".plate").evaluate((el) => getComputedStyle(el).backgroundImage), { timeout: 20_000 }).toContain("blob:");
  await openPdf(phone.page);
  await expect(phone.page.getByTestId("page-label")).toHaveText(reached);
  await laptop.context.close();
  await phone.context.close();
});

test("a PDF that arrived from the Share sheet gets its cover and page count from the first device", async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "server-side import, one browser");
  test.setTimeout(90_000);
  const api = (await browser.newContext()).request;
  expect((await api.post(`${SERVER}/api/__reset`)).ok()).toBe(true);
  // What importPdfBook writes: the file plus a record with no cover, no page count, a title from the file name.
  const bytes = readFileSync(MIXED);
  const id = `p-${createHash("sha256").update(bytes).digest("hex").slice(0, 20)}`;
  const sha = createHash("sha256").update(bytes).digest("hex");
  expect((await api.put(`${SERVER}/api/files/${id}/book.pdf`, { data: bytes, headers: { "content-type": "application/octet-stream", "x-sha256": sha } })).ok()).toBe(true);
  const now = Date.now();
  const f: Record<string, [unknown, number]> = {};
  for (const [k, v] of Object.entries({ title: "mixed", author: "", addedAt: now, wordCount: 0, color: "#556677", ink: "#ffffff", progress: 0, spine: [{ href: "book.pdf", title: "mixed", chars: 0 }], toc: [], kind: "pdf", fileSize: bytes.length, fileName: "mixed.pdf", metaFrom: "server" })) f[k] = [v, now];
  expect((await api.post(`${SERVER}/api/sync`, { data: { changes: [{ kind: "book", id, f }], pull: false } })).ok()).toBe(true);

  const laptop = await device(browser, "laptop");
  await laptop.page.goto("/");
  const card = laptop.page.getByTestId("cover-card").filter({ hasText: /Mixed Sizes|mixed/ });
  await expect(card).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => card.locator(".plate").evaluate((el) => getComputedStyle(el).backgroundImage), { timeout: 30_000 }).toContain("blob:");
  // The real title from the file replaced the file name; the page count is known.
  await expect(laptop.page.getByRole("button", { name: "Mixed Sizes" }).first()).toBeVisible();
  await laptop.page.getByTestId("view-list").click();
  await expect(laptop.page.getByTestId("list-row")).toContainText("3 pages");
  await laptop.context.close();
});
