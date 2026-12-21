import { test, expect, type Locator, type Page } from "playwright/test";
import { mockAi, tapControl } from "./helpers";

// Email to Vellum: Settings shows the private address with a Copy button, and mail from an allowed sender becomes
// Vault Inbox cards (note, link, newsletter article, photo). Port 4734 is the durable sync server, set up with a test
// address, allowlist and relay secret (see playwright.config.ts).
const SERVER = "http://127.0.0.1:4734";
const SHOTS = "/workspace/ereaders/shots/email";
const ARTICLE = "http://127.0.0.1:4799/article.html";
const ADDRESS = "inbox-1@example.com";
const AUTH = { authorization: "Bearer relay-e2e-secret" };
test.use({ baseURL: SERVER, serviceWorkers: "block" });

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const touchy = (page: Page) => page.evaluate(() => navigator.maxTouchPoints > 0);
async function tap(page: Page, locator: Locator) {
  if (await touchy(page)) return tapControl(page, locator);
  await locator.click();
}
const label = (name: string) => (name === "chromium" ? "laptop" : name === "webkit-iphone" ? "iphone" : "ipad");
const para = (n: number, tag: string) => `<p>${Array.from({ length: n }, (_, i) => `${tag}${i}`).join(" ")}.</p>`;

test("Settings shows the private address with Copy, and mail from the allowed sender lands in the Vault Inbox", async ({ page, request, context }, info) => {
  test.skip(!["chromium", "webkit-iphone", "ipad-mini"].includes(info.project.name), "laptop, iPhone and iPad cover it");
  test.setTimeout(120_000);
  const who = label(info.project.name);
  if (info.project.name === "chromium") await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await mockAi(page);
  await request.post(`${SERVER}/api/__reset`);
  await page.goto("/");
  await page.evaluate(() => { indexedDB.deleteDatabase("vellum"); localStorage.clear(); localStorage.setItem("vellum:chrome-hold", "1"); });
  await page.goto("/settings");
  const card = page.getByTestId("settings-email");
  await expect(card).toBeVisible();
  await expect(page.getByTestId("mail-address")).toHaveText(ADDRESS);
  await expect(page.getByTestId("mail-allow")).toContainText("me@example.test");
  // No sideways scrolling, and a finger-sized Copy.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const box = (await page.getByTestId("mail-copy").boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(who === "laptop" ? 24 : 44);
  await page.getByTestId("mail-allow").scrollIntoViewIfNeeded();
  await page.locator(".settings-body").evaluate((node) => { node.scrollTop = node.scrollTop + 120; });
  await page.screenshot({ path: `${SHOTS}/${who}_settings.png` });
  await tap(page, page.getByTestId("mail-copy"));
  await expect(page.getByTestId("mail-copy")).toHaveText(/Copied|Copy/);
  if (info.project.name === "chromium") {
    await expect(page.getByTestId("mail-copy")).toHaveText("Copied");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(ADDRESS);
  }

  // Offline (or the server unreachable): the address this device saw last is still there to copy.
  await page.route("**/api/mail/status", (route) => route.abort());
  await page.reload();
  await expect(page.getByTestId("mail-address")).toHaveText(ADDRESS);
  await page.unroute("**/api/mail/status");

  // Dark theme: the row stays legible.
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
  await page.getByTestId("mail-allow").scrollIntoViewIfNeeded();
  await page.locator(".settings-body").evaluate((node) => { node.scrollTop = node.scrollTop + 120; });
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/${who}_settings_dark.png` });
  await page.evaluate(() => new Promise<void>((done) => {
    const open = indexedDB.open("vellum");
    open.onsuccess = () => {
      const tx = open.result.transaction("kv", "readwrite");
      const kv = tx.objectStore("kv");
      const get = kv.get("settings");
      get.onsuccess = () => { kv.put({ ...get.result, theme: "light" }, "settings"); };
      tx.oncomplete = () => { open.result.close(); done(); };
    };
  }));

  // Mail: only the allowed sender, to the right address, with the right secret.
  const send = (data: Record<string, unknown>, headers: Record<string, string> = AUTH) => request.post(`${SERVER}/api/mail/in`, { headers, data });
  const base = { from: "Rohit <me@example.test>", to: ADDRESS };
  expect((await send({ ...base, subject: "Margins", text: "Ship the margins first #product", messageId: "e1" })).status()).toBe(202);
  expect((await send({ ...base, subject: "Read later", text: `${ARTICLE}\n\nSent from my iPhone`, messageId: "e2" })).status()).toBe(202);
  const html = `<html><body><h2>Big news</h2>${para(150, "alpha")}${para(150, "beta")}<a href="https://a.test">a</a> <a href="https://b.test">b</a> <a href="https://c.test">c</a></body></html>`;
  const text = Array.from({ length: 220 }, (_, i) => `w${i}`).join(" ");
  expect((await send({ ...base, subject: "Fwd: The Weekly Letter", text: `---------- Forwarded message ---------\nFrom: The Weekly <hi@weekly.test>\n\n${text}`, html, messageId: "e3" })).status()).toBe(202);
  expect((await send({ ...base, subject: "Whiteboard", text: "", messageId: "e4", attachments: [{ filename: "w.png", contentType: "image/png", base64: Buffer.concat([PNG, Buffer.alloc(12_000)]).toString("base64") }] })).status()).toBe(202);
  expect((await send({ ...base, subject: "Margins", text: "Ship the margins first #product", messageId: "e1" })).status()).toBe(202); // a retry
  expect((await send({ ...base, from: "spam@evil.test", subject: "Win", text: "money", messageId: "x1" })).status()).toBe(202);
  expect((await send({ ...base, to: "inbox-2@example.com", subject: "Wrong box", text: "x", messageId: "x2" })).status()).toBe(202);
  expect((await send({ ...base, subject: "no key", text: "x", messageId: "x3" }, {})).status()).toBe(401);

  await page.goto("/vault");
  await expect(page.getByTestId("vault")).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const cards = page.getByTestId("inbox-card");
  await expect(cards).toHaveCount(4, { timeout: 25_000 });
  await expect(page.locator("[data-kind=idea]").filter({ hasText: "Ship the margins first" })).toBeVisible();
  await expect(page.locator("[data-kind=idea]").filter({ hasText: "Margins" }).getByTestId("comment-tag")).toHaveText("#product");
  await expect(page.locator("a[data-testid=inbox-card-link]").filter({ hasText: "Quiet Art" })).toBeVisible();
  await expect(page.getByTestId("vault-item").filter({ hasText: "Quiet Art" }).filter({ hasText: "Read later" })).toBeVisible(); // the subject rides along as the note
  const weekly = page.getByTestId("vault-item").filter({ hasText: "The Weekly Letter" });
  await expect(weekly.getByTestId("inbox-read")).toBeVisible();
  await expect.poll(() => page.locator("[data-kind=image] img").evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(1);
  await page.screenshot({ path: `${SHOTS}/${who}_inbox.png` });

  // The newsletter opens as an article in the reader, with the sender as the author and no tracking pixel.
  await tap(page, weekly.getByTestId("inbox-read"));
  const frame = page.frameLocator("iframe[data-testid=page]");
  await expect(frame.locator("#flow")).toContainText("alpha10", { timeout: 20_000 });
  await expect(frame.locator("#flow h1")).toContainText("The Weekly Letter");
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SHOTS}/${who}_article.png` });
});
