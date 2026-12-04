import { readFileSync } from "node:fs";
import { test, expect, type Locator, type Page } from "playwright/test";
import { mockAi, tapControl } from "./helpers";

// Reading the text on a page photo or a screenshot (phase 2, feature 5). Port 4734 is the durable server; its Gemini
// is the fake upstream on 4798 (fake key), so no real AI is called.
const SERVER = "http://127.0.0.1:4734";
const FAKE = "http://127.0.0.1:4798";
const SHOTS = "/workspace/ereaders/shots/ocr";
const PNG = readFileSync(new URL("./fixtures/shared-page.png", import.meta.url));
// Not a real HEIC: test browsers cannot decode HEIC anyway, which is the case this covers.
const HEIC = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypheic"), Buffer.alloc(64, 7)]);
test.use({ baseURL: SERVER, serviceWorkers: "block" });

const touchy = (page: Page) => page.evaluate(() => navigator.maxTouchPoints > 0);
async function tap(page: Page, locator: Locator) {
  if (await touchy(page)) return tapControl(page, locator);
  await locator.click();
}
const label = (name: string) => (name === "chromium" ? "laptop" : name === "webkit-iphone" ? "iphone" : "ipad");
const scans = async (page: Page) => (await (await page.request.get(`${FAKE}/__scan-last`)).json()) as { mimeType: string; bytes: number; key: boolean; count: number } | null;

test("a page photo or screenshot becomes a quote card with its source, keeping the image", async ({ page }, info) => {
  test.skip(!["chromium", "webkit-iphone", "ipad-mini"].includes(info.project.name), "laptop, iPhone and iPad cover it");
  test.setTimeout(120_000);
  const calls = await mockAi(page);
  const who = label(info.project.name);
  await page.request.post(`${SERVER}/api/__reset`);
  await page.goto("/");
  await page.evaluate(() => indexedDB.deleteDatabase("vellum"));
  await page.reload();
  await tap(page, page.getByRole("button", { name: "Vault" }));
  await expect(page.getByTestId("vault")).toBeVisible();
  const before = (await scans(page))?.count || 0;

  // Pick a photo from the paste box (the iPhone offers the library or the camera here).
  const chooser = page.waitForEvent("filechooser");
  await tap(page, page.getByTestId("capture-open"));
  await tap(page, page.getByTestId("inbox-photo"));
  await (await chooser).setFiles({ name: "IMG_2041.png", mimeType: "image/png", buffer: PNG });
  await expect(page.getByTestId("inbox-photo-preview")).toBeVisible();
  await tap(page, page.getByTestId("inbox-note"));
  await page.keyboard.type("#slow");
  await page.screenshot({ path: `${SHOTS}/${who}_composer_photo.png` });
  await tap(page, page.getByTestId("inbox-photo-read"));

  // The sheet reads it (one call), offers the paragraphs and the book it saw on the page.
  const sheet = page.getByTestId("scan-sheet");
  await expect(sheet).toBeVisible();
  const paras = sheet.getByTestId("scan-para");
  await expect(paras).toHaveCount(3, { timeout: 15_000 });
  await expect(sheet.getByTestId("scan-work")).toHaveValue("On Reading Slowly");
  await expect(sheet.getByTestId("scan-author")).toHaveValue("Ada Marlow");
  await expect(sheet.getByTestId("scan-detected")).toHaveText("Read off the page: On Reading Slowly · Ada Marlow");
  const sent = await scans(page);
  expect(sent?.count).toBe(before + 1);
  expect(sent?.mimeType).toBe("image/jpeg"); // pasted images are made JPEG (and no larger than needed) in the browser
  expect(sent?.key).toBe(true);
  await page.waitForTimeout(400); // the sheet's slide-in
  await page.screenshot({ path: `${SHOTS}/${who}_pick_passage.png` });

  // Leave the last paragraph out, then keep only the first sentence (a selection in the box wins).
  await tap(page, paras.nth(2));
  await expect(paras.nth(2)).toHaveAttribute("aria-pressed", "false");
  const box = sheet.getByTestId("scan-passage");
  await expect(box).toHaveValue(/^A book read slowly[\s\S]*conversation\.$/);
  await box.evaluate((node: HTMLTextAreaElement) => { node.focus(); node.setSelectionRange(0, node.value.indexOf(".") + 1); });
  await tap(page, sheet.getByTestId("scan-save"));
  await expect(sheet).toBeHidden();
  await expect(page.getByTestId("vault-notice")).toHaveText("Quote kept, with the photo");
  const quote = page.getByTestId("vault-item").filter({ has: page.locator("[data-kind=quote]") });
  await expect(quote.locator("blockquote > span")).toHaveText("A book read slowly is a different book.");
  await expect(quote.getByTestId("quote-source")).toHaveText("— Ada Marlow, On Reading Slowly");
  await expect.poll(() => quote.locator(".quote-photo img").evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(900);
  await expect(quote).toContainText("#slow");
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/${who}_quote_card.png` });

  // Picking again reuses the reading: no second call.
  await tap(page, quote.getByTestId("scan-again"));
  await expect(sheet.getByTestId("scan-para")).toHaveCount(3);
  await expect(sheet.getByTestId("scan-save")).toHaveText("Update quote");
  expect((await scans(page))?.count).toBe(before + 1);
  await tap(page, sheet.getByTestId("scan-cancel"));
  await expect(sheet).toBeHidden();

  // A HEIC photo from the Shortcut: kept as it is, read by the server as HEIC; browsers that cannot show it say so.
  const made = await (await page.request.post(`${SERVER}/api/capture/tokens`, { data: { label: "iPhone" } })).json();
  const shared = await page.request.post(`${SERVER}/api/capture`, { headers: { authorization: `Bearer ${made.token}`, "content-type": "image/heic" }, data: HEIC });
  expect(shared.status()).toBe(201);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const heic = page.getByTestId("vault-item").filter({ has: page.locator("[data-kind=image]") });
  await expect(heic).toHaveCount(1, { timeout: 20_000 });
  await expect(heic.locator(".photo-off")).toBeVisible();
  await expect(heic.locator(".photo-off")).toContainText("HEIC photo");
  await tap(page, heic.getByTestId("scan-read"));
  await expect(sheet.getByTestId("scan-para")).toHaveCount(3, { timeout: 15_000 });
  expect((await scans(page))?.mimeType).toBe("image/heic");
  await tap(page, sheet.getByTestId("scan-save"));
  await expect(page.getByTestId("vault-item").filter({ has: page.locator("[data-kind=quote]") })).toHaveCount(2);

  // Dark theme: the sheet and the quote cards.
  await page.evaluate(() => new Promise<void>((done, fail) => {
    const open = indexedDB.open("vellum");
    open.onerror = () => fail(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction("kv", "readwrite");
      const kv = tx.objectStore("kv");
      const get = kv.get("settings");
      get.onsuccess = () => { kv.put({ ...(get.result || { fontSize: 20, view: "grid" }), theme: "dark", auto: false }, "settings"); };
      tx.oncomplete = () => { open.result.close(); done(); };
    };
  }));
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.locator("[data-kind=quote]")).toHaveCount(2);
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/${who}_quotes_dark.png` });
  await tap(page, page.getByTestId("scan-again").last());
  await expect(sheet.getByTestId("scan-para")).toHaveCount(3);
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SHOTS}/${who}_pick_passage_dark.png` });
  await tap(page, sheet.getByRole("button", { name: "Close" }));
  expect(calls.length).toBe(0);
});

test("reading fails gently and can be tried again", async ({ page }, info) => {
  test.skip(info.project.name !== "chromium", "one browser is enough");
  await mockAi(page);
  await page.request.post(`${SERVER}/api/__reset`);
  await page.goto("/");
  await page.evaluate(() => indexedDB.deleteDatabase("vellum"));
  await page.reload();
  await page.getByRole("button", { name: "Vault" }).click();
  let fail = true;
  await page.route("**/api/scan", (route) => (fail ? route.fulfill({ status: 502, json: { message: "The text could not be read just now. Try again in a moment." } }) : route.continue()));
  const chooser = page.waitForEvent("filechooser");
  await page.getByTestId("capture-open").click();
  await page.getByTestId("inbox-photo").click();
  await (await chooser).setFiles({ name: "page.png", mimeType: "image/png", buffer: PNG });
  await page.getByTestId("inbox-photo-read").click();
  await expect(page.getByTestId("scan-error")).toContainText("Try again in a moment");
  fail = false;
  await page.getByTestId("scan-error").getByRole("button", { name: "Try again" }).click();
  await expect(page.getByTestId("scan-para")).toHaveCount(3);
  // Keeping it as an image is fine too: the reading stays on the card.
  await page.getByTestId("scan-cancel").click();
  await expect(page.locator("[data-kind=image]").getByTestId("scan-read")).toHaveText("Pick the passage");
});
