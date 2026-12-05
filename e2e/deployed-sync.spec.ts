import { test, expect, devices, type Page } from "playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { makeEpub } from "../tests/fixture";
import { bringIntoView, goToChapter, openBook, select } from "./helpers";

// Cross-device check against the hosted store with a throw-away book. It never touches settings.
// The book's id is written to test-results/live-sync-book-id.txt so it can be purged from the server afterwards.
const SHOTS = "/workspace/ereaders/shots";
mkdirSync(SHOTS, { recursive: true });
mkdirSync("test-results", { recursive: true });
const STATE = "test-results/deployed-state.json";
const IPAD = {
  browserName: "webkit" as const,
  userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  viewport: { width: 744, height: 1133 },
};

const synced = async (page: Page) => {
  await expect(page.getByTestId("sync-status").first()).toHaveAttribute("data-state", "synced", { timeout: 30_000 });
  await expect(page.getByTestId("sync-status").first()).toHaveAttribute("data-pending", "0", { timeout: 30_000 });
};
const poke = (page: Page) => page.evaluate(() => { window.dispatchEvent(new Event("online")); document.dispatchEvent(new Event("visibilitychange")); });

test("a book and a highlight made on an iPad reach an iPhone through the live server", async ({ browser, baseURL }, info) => {
  test.skip(info.project.name !== "ipad-mini", "one run, two emulated devices");
  test.setTimeout(180_000);
  const tag = Math.random().toString(36).slice(2, 8);
  const title = `Sync Probe ${tag}`;
  writeFileSync("e2e/fixtures/sync-probe.epub", makeEpub({ title, author: "Test Author", chapters: 4 }));
  const ctxOptions = { baseURL, storageState: STATE, serviceWorkers: "block" as const };
  const ipad = await browser.newContext({ ...IPAD, ...ctxOptions });
  const iphone = await browser.newContext({ ...devices["iPhone 14"], ...ctxOptions });
  const a = await ipad.newPage();
  const b = await iphone.newPage();

  await a.goto("/");
  await synced(a);
  await a.setInputFiles("input[type=file]", ["e2e/fixtures/sync-probe.epub"]);
  await expect(a.getByRole("button", { name: title }).first()).toBeVisible();
  const bookId = await a.evaluate(
    (t) => new Promise<string>((resolve) => {
      const open = indexedDB.open("vellum");
      open.onsuccess = () => { const r = open.result.transaction("books").objectStore("books").getAll(); r.onsuccess = () => { open.result.close(); resolve((r.result as { id: string; title: string }[]).find((x) => x.title === t)!.id); }; };
    }),
    title,
  );
  writeFileSync("test-results/live-sync-book-id.txt", bookId);
  await synced(a);
  await openBook(a, title);
  await goToChapter(a, "Chapter 2");
  const phrase = "a single man in possession of a good fortune";
  await bringIntoView(a, phrase);
  await select(a, phrase);
  await a.getByTestId("chips").getByRole("button", { name: "Save to Vault" }).click();
  await expect(a.getByTestId("saved")).toBeVisible();
  await a.getByLabel("Comment").fill(`from the iPad ${tag}`);
  await a.getByLabel("Comment").press("Enter");
  await a.getByRole("button", { name: /Library/ }).click();
  await synced(a);

  await b.goto("/");
  await expect(b.getByRole("button", { name: title }).first()).toBeVisible({ timeout: 30_000 });
  await synced(b);
  await b.getByRole("button", { name: "Vault" }).click();
  await b.getByRole("searchbox", { name: "Search the Vault" }).fill(tag);
  await expect(b.getByTestId("vault-item")).toHaveCount(1);
  await expect(b.getByTestId("vault-item")).toContainText(phrase);
  await expect(b.getByTestId("item-comment")).toContainText(`from the iPad ${tag}`);
  await b.screenshot({ path: `${SHOTS}/live_sync_iphone_vault.png` });
  // The book file comes down from the server when opened.
  await b.getByRole("button", { name: /Library/ }).first().click();
  await b.getByRole("button", { name: title }).first().click();
  await expect(b.getByTestId("page-label")).toHaveText(/Page \d+/, { timeout: 45_000 });
  await b.getByRole("button", { name: /Library/ }).click();
  // And back the other way: a comment edited on the iPhone shows on the iPad.
  await b.getByRole("button", { name: "Vault" }).click();
  await b.getByRole("searchbox", { name: "Search the Vault" }).fill(tag);
  const card = b.getByTestId("vault-item");
  await card.getByTestId("card-more").click();
  await card.getByRole("button", { name: "Edit comment" }).click();
  await b.getByLabel("Comment").fill(`edited on the iPhone ${tag}`);
  const sheet = b.getByTestId("vault-note-sheet");
  if (await sheet.count()) await sheet.getByTestId("note-done").click();
  else await card.getByRole("button", { name: "Save", exact: true }).click();
  await synced(b);
  await a.getByRole("button", { name: "Vault" }).click();
  await poke(a);
  await a.getByRole("searchbox", { name: "Search the Vault" }).fill(tag);
  await expect(a.getByTestId("item-comment")).toContainText(`edited on the iPhone ${tag}`, { timeout: 30_000 });
  await a.screenshot({ path: `${SHOTS}/live_sync_ipad_vault_after_iphone_edit.png` });
  await ipad.close();
  await iphone.close();
});
