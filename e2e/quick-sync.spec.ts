import { test, expect, type Browser, type BrowserContext, type Page } from "playwright/test";
import { mockAi, shelfTotal, shelfWith, openBook, select, bringIntoView, goToChapter } from "./helpers";

// Removing, renaming and marking a book reach the other device and the server (port 4734, see playwright.config.ts).
const SERVER = "http://127.0.0.1:4734";
test.use({ baseURL: SERVER, serviceWorkers: "block" });
test.skip(({ browserName }) => browserName !== "chromium", "Two desktop devices are enough for the sync checks.");

async function device(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, baseURL: SERVER, serviceWorkers: "block" });
  await context.addInitScript(() => { try { localStorage.setItem("vellum:chrome-hold", "1"); } catch { /* opaque origin */ } });
  const page = await context.newPage();
  await mockAi(page);
  return { context, page };
}
async function synced(page: Page) {
  await expect(page.getByTestId("sync-status").first()).toHaveAttribute("data-state", "synced", { timeout: 20_000 });
  await expect(page.getByTestId("sync-status").first()).toHaveAttribute("data-pending", "0", { timeout: 20_000 });
}
async function files(page: Page) {
  return ((await (await page.request.get(`${SERVER}/api/files`)).json()) as { files: { book_id: string; name: string }[] }).files;
}

test("remove, rename and mark-read sync to the other device and the server; passages stay", async ({ browser }) => {
  const a = await device(browser);
  await a.page.request.post(`${SERVER}/api/__reset`);
  await a.page.goto("/");
  await a.page.setInputFiles("input[type=file]", ["e2e/fixtures/pride.epub", "e2e/fixtures/frank.epub"]);
  await expect(a.page.getByTestId("cover-card")).toHaveCount(2);
  await synced(a.page);
  await expect.poll(async () => (await files(a.page)).length).toBeGreaterThanOrEqual(2);

  // Keep a passage from Pride and Prejudice.
  await openBook(a.page, "Pride and Prejudice");
  await goToChapter(a.page, "Chapter 2");
  await bringIntoView(a.page, "a single man in possession of a good fortune");
  await select(a.page, "a single man in possession of a good fortune");
  await a.page.getByTestId("chips").getByRole("button", { name: "Save to Vault" }).click();
  await expect(a.page.getByTestId("saved")).toBeVisible();
  await a.page.keyboard.press("Escape");
  await a.page.getByRole("button", { name: /Library/ }).first().click();
  await synced(a.page);

  // The second device sees both books.
  const b = await device(browser);
  await b.page.goto("/");
  await expect.poll(() => shelfTotal(b.page), { timeout: 20_000 }).toBe(2);

  // The server refuses to free files of a book that is still in the library.
  const live = (await files(a.page))[0].book_id; // still in the library
  expect((await a.page.request.delete(`${SERVER}/api/files/${live}`)).status()).toBe(409);

  // Rename and mark on A.
  await shelfWith(a.page, "Frankenstein");
  const frank = a.page.getByTestId("cover-card").filter({ hasText: "Frankenstein" });
  await frank.hover();
  await frank.getByTestId("book-more").click();
  await a.page.getByTestId("menu-rename").click();
  await a.page.getByTestId("rename-title").fill("Frankenstein (1818)");
  await a.page.getByTestId("rename-save").click();
  await frank.hover();
  await a.page.getByTestId("cover-card").filter({ hasText: "Frankenstein (1818)" }).getByTestId("book-more").click();
  await a.page.getByTestId("menu-read").click();
  await synced(a.page);
  await b.page.getByTestId("tab-finished").click();
  await expect(b.page.getByTestId("cover-card").filter({ hasText: "Frankenstein (1818)" })).toBeVisible({ timeout: 25_000 });

  // Remove Pride and Prejudice on A: confirmation first.
  await shelfWith(a.page, "Pride");
  const pride = a.page.getByTestId("cover-card").filter({ hasText: "Pride" });
  const before = new Set((await files(a.page)).map((file) => file.book_id));
  expect(before.size).toBe(2);
  await pride.hover();
  await pride.getByTestId("book-more").click();
  await a.page.getByTestId("menu-delete").click();
  await expect(a.page.getByTestId("dialog")).toBeVisible();
  await a.page.getByTestId("remove-confirm").click();
  await expect.poll(() => shelfTotal(a.page)).toBe(1);
  await synced(a.page);
  // Its files are gone from the server (the other book's remain).
  await expect.poll(async () => new Set((await files(a.page)).map((file) => file.book_id)).size, { timeout: 20_000 }).toBe(1);

  // B drops it, frees the local files, and the Vault still holds the passage.
  await expect.poll(() => shelfTotal(b.page), { timeout: 25_000 }).toBe(1);
  await b.page.getByRole("button", { name: "Vault" }).click();
  await expect(b.page.getByTestId("vault-item")).toHaveCount(1);
  await expect(b.page.getByTestId("removed-badge")).toBeVisible({ timeout: 15_000 });
  await a.context.close();
  await b.context.close();
});
