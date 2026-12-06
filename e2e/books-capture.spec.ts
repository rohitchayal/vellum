import { test, expect, devices, chromium, type Browser, type BrowserContext, type Page } from "playwright/test";
import { mockAi } from "./helpers";
import { makeEpub } from "../tests/fixture";
import { readFileSync } from "node:fs";

// Books shared from the iOS Shortcut: an EPUB file goes into the Library; Apple Books shares only the title and authors,
// which becomes a Library entry with no file yet (the lookup is the fixture on port 4799); an EPUB shared later fills it in.
// Port 4734 is the durable sync server.
const SERVER = "http://127.0.0.1:4734";
const SHOTS = "/workspace/ereaders/shots/books";
test.use({ baseURL: SERVER, serviceWorkers: "block" });

let desktop: Browser | null = null;
test.afterAll(async () => { await desktop?.close(); desktop = null; });
async function device(browser: Browser, kind: "laptop" | "iphone"): Promise<{ context: BrowserContext; page: Page }> {
  if (kind === "laptop") desktop ??= await chromium.launch();
  const options = kind === "iphone" ? devices["iPhone 14"] : { viewport: { width: 1280, height: 800 } };
  const context = await (kind === "laptop" ? desktop! : browser).newContext({ ...options, baseURL: SERVER, serviceWorkers: "block" });
  await context.addInitScript(() => { try { localStorage.setItem("vellum:chrome-hold", "1"); } catch { /* opaque origin */ } });
  const page = await context.newPage();
  await mockAi(page);
  return { context, page };
}
async function synced(page: Page) {
  await expect(page.getByTestId("sync-status").first()).toHaveAttribute("data-state", "synced", { timeout: 20_000 });
  await expect(page.getByTestId("sync-status").first()).toHaveAttribute("data-pending", "0", { timeout: 20_000 });
}
const card = (page: Page) => page.getByRole("button", { name: "Still Born" }).first();
const epub = () => makeEpub({ title: "Still Born", author: "Guadalupe Nettel", cover: false });

async function shortcut(page: Page) {
  expect((await page.request.post(`${SERVER}/api/__reset`)).ok()).toBe(true);
  const made = await (await page.request.post(`${SERVER}/api/capture/tokens`, { data: { label: "iPhone" } })).json();
  return {
    send: (options: { form?: Record<string, string | { name: string; mimeType: string; buffer: Buffer }>; data?: string; headers?: Record<string, string> }) =>
      page.request.post(`${SERVER}/api/capture`, { headers: { authorization: `Bearer ${made.token}`, "user-agent": "BackgroundShortcutRunner", ...(options.headers || {}) }, ...(options.form ? { multipart: options.form } : { data: options.data }) }),
  };
}

test("an Apple Books share becomes a book with no file yet, and an EPUB shared later fills it in", async ({ browser }, info) => {
  test.skip(!["chromium", "webkit-iphone"].includes(info.project.name), "the phone and the laptop cover it");
  test.setTimeout(150_000);
  const phone = await device(browser, "iphone");
  const laptop = await device(browser, "laptop");
  const tag = info.project.name === "webkit-iphone" ? "iphone" : "laptop";
  try {
    const { send } = await shortcut(phone.page);
    await phone.page.goto("/");
    await expect(phone.page.getByText("No books yet")).toBeVisible();
    await synced(phone.page);

    // What Apple Books sends for his book (a Form `url` field with only title and authors).
    const apple = await send({ form: { url: "Still Born\nGuadalupe Nettel, Rosalind Harvey" } });
    expect(apple.status()).toBe(201);
    expect((await apple.json()).message).toBe("Added to your Library: Still Born (no file yet: add the EPUB to read it)");
    await phone.page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(card(phone.page)).toBeVisible({ timeout: 20_000 });
    await expect(phone.page.getByTestId("waiting-tag")).toHaveText("No file yet");
    await phone.page.waitForTimeout(600);
    await phone.page.screenshot({ path: `${SHOTS}/${tag}_library.png` });
    // It is not an Inbox card, and it stays after a reload.
    await phone.page.reload();
    await expect(card(phone.page)).toBeVisible({ timeout: 20_000 });
    await synced(phone.page);

    // Opening it explains plainly, and offers the EPUB.
    await card(phone.page).click();
    const page = phone.page.getByTestId("waiting-book");
    await expect(page).toBeVisible();
    await expect(page.getByTestId("waiting-title")).toHaveText("Still Born");
    await expect(page).toContainText("Guadalupe Nettel, Rosalind Harvey");
    await expect(page).toContainText("Apple Books only shares a book’s title and author, not the book itself.");
    await expect(page).not.toContainText(/locked|DRM/i);
    await expect(page.getByTestId("waiting-add")).toHaveText("Add the EPUB");
    await expect.poll(() => page.locator(".waiting-cover").evaluate((node) => getComputedStyle(node).backgroundImage)).toContain("blob:");
    await phone.page.waitForTimeout(400);
    await phone.page.screenshot({ path: `${SHOTS}/${tag}_waiting.png` });

    // The laptop gets the same entry; a wrong file is refused with a reason.
    await laptop.page.goto("/");
    await expect(card(laptop.page)).toBeVisible({ timeout: 20_000 });
    await expect(laptop.page.getByTestId("waiting-tag")).toBeVisible();
    await laptop.page.screenshot({ path: `${SHOTS}/wide_${tag}_library.png` });
    await card(laptop.page).click();
    await expect(laptop.page.getByTestId("waiting-book")).toBeVisible();
    await expect(laptop.page.locator(".waiting-cover")).toBeVisible();
    await laptop.page.waitForTimeout(400);
    await laptop.page.screenshot({ path: `${SHOTS}/wide_${tag}_waiting.png` });
    await laptop.page.getByTestId("waiting-back").click();
    await page.getByTestId("waiting-file").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("not a book") });
    await expect(page.getByTestId("waiting-error")).toBeVisible();

    // The EPUB itself is shared later (Files › Share › Send to Vellum): it fills the entry in, no second book.
    const shared = await send({ form: { file: { name: "Still Born.epub", mimeType: "application/epub+zip", buffer: Buffer.from(epub()) } } });
    expect((await shared.json())).toMatchObject({ kind: "book", attached: true, message: "Book added to your Library: Still Born" });
    await phone.page.goto("/");
    await expect(card(phone.page)).toBeVisible({ timeout: 20_000 });
    await expect(phone.page.getByTestId("waiting-tag")).toHaveCount(0);
    await expect(phone.page.getByTestId("cover-card")).toHaveCount(1);
    await synced(phone.page);
    await card(phone.page).click();
    await expect(phone.page.getByTestId("reader")).toBeVisible({ timeout: 20_000 });
    await expect(phone.page.getByTestId("page-label")).toHaveText(/Page \d+/, { timeout: 20_000 });
    await phone.page.getByRole("button", { name: "Library", exact: true }).click();
    await laptop.page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(laptop.page.getByTestId("waiting-tag")).toHaveCount(0, { timeout: 20_000 });
    await expect(laptop.page.getByTestId("cover-card")).toHaveCount(1);
    await card(laptop.page).click();
    await expect(laptop.page.getByTestId("reader")).toBeVisible({ timeout: 20_000 });
  } finally {
    await phone.context.close();
    await laptop.context.close();
  }
});

test("adding the EPUB from the no-file book itself makes it readable, and the entry keeps its id", async ({ browser }, info) => {
  test.skip(!["chromium", "webkit-iphone"].includes(info.project.name), "the phone and the laptop cover it");
  test.setTimeout(120_000);
  const phone = await device(browser, "iphone");
  try {
    const { send } = await shortcut(phone.page);
    await phone.page.goto("/");
    await synced(phone.page);
    await send({ data: "Still Born\nGuadalupe Nettel, Rosalind Harvey", headers: { "content-type": "text/plain" } });
    await phone.page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(card(phone.page)).toBeVisible({ timeout: 20_000 });
    await card(phone.page).click();
    const id = decodeURIComponent(new URL(phone.page.url()).pathname.split("/").pop()!);
    await phone.page.getByTestId("waiting-file").setInputFiles({ name: "Still Born.epub", mimeType: "application/epub+zip", buffer: Buffer.from(epub()) });
    await expect(phone.page.getByTestId("waiting-book")).toHaveCount(0, { timeout: 20_000 });
    await synced(phone.page);
    expect(new URL(phone.page.url()).pathname).toContain(id);
    await expect(phone.page.getByTestId("reader")).toBeVisible({ timeout: 20_000 });
    await phone.page.getByRole("button", { name: "Library", exact: true }).click();
    await expect(phone.page.getByTestId("waiting-tag")).toHaveCount(0);
    const exported = await (await phone.page.request.get(`${SERVER}/api/export`)).json() as { records: { kind: string; id: string; f: Record<string, [unknown, number]> }[]; files: { book_id: string; name: string }[] };
    const books = exported.records.filter((record) => record.kind === "book");
    expect(books).toHaveLength(1);
    expect(books[0]!.id).toBe(id);
    expect(books[0]!.f.noFile?.[0] ?? null).toBeNull();
    expect(exported.files.some((file) => file.book_id === id && file.name === "book.epub")).toBe(true);
  } finally {
    await phone.context.close();
  }
});

test("a shared EPUB lands in the Library with its cover, and so does a shared PDF (not the Inbox)", async ({ browser }, info) => {
  test.skip(!["chromium", "webkit-iphone"].includes(info.project.name), "the phone and the laptop cover it");
  test.setTimeout(120_000);
  const phone = await device(browser, "iphone");
  try {
    const { send } = await shortcut(phone.page);
    await phone.page.goto("/");
    await synced(phone.page);
    const book = await send({ form: { url: { name: "Shortcut Input", mimeType: "application/epub+zip", buffer: Buffer.from(makeEpub({ title: "A Shared Novel", author: "Ann Other" })) } } });
    expect((await book.json()).message).toBe("Book added to your Library: A Shared Novel");
    const pdf = await send({ form: { file: { name: "Paper.pdf", mimeType: "application/pdf", buffer: Buffer.concat([readFileSync("e2e/pdf/harbour.pdf"), Buffer.from(`\n% ${Date.now()}-${Math.random()}\n`)]) } } }); // its own bytes: the durable server keeps other runs' PDFs
    expect(await pdf.json()).toMatchObject({ kind: "book", message: "Book added to your Library: The Harbour Ledger" });
    await phone.page.evaluate(() => window.dispatchEvent(new Event("focus")));
    const novel = phone.page.getByRole("button", { name: "A Shared Novel" }).first();
    await expect(novel).toBeVisible({ timeout: 20_000 });
    await novel.click();
    await expect(phone.page.getByTestId("reader")).toBeVisible({ timeout: 20_000 });
    await expect(phone.page.getByTestId("page-label")).toHaveText(/Page \d+/, { timeout: 20_000 });
    await phone.page.getByRole("button", { name: "Library", exact: true }).click();
    await phone.page.getByRole("button", { name: "Vault" }).click();
    await expect(phone.page.getByTestId("vault")).toBeVisible();
    await phone.page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(phone.page.locator("[data-kind=file]")).toHaveCount(0);
    await phone.page.getByRole("button", { name: "Library", exact: true }).click();
    await expect(phone.page.locator('.cover-card[data-kind="pdf"]').first()).toContainText("The Harbour Ledger", { timeout: 20_000 });
  } finally {
    await phone.context.close();
  }
});
