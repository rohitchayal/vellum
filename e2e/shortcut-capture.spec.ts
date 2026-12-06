import { readFileSync } from "node:fs";
import { test, expect, type Locator, type Page } from "playwright/test";
import { mockAi, tapControl } from "./helpers";

// The iOS Shortcut capture endpoint (phase 2, feature 4): a per-device key, made in the app, lets a Shortcut
// post a link, text or an image into the Vault inbox. Port 4734 is the durable sync server.
const SERVER = "http://127.0.0.1:4734";
const SHOTS = "/workspace/ereaders/shots/shortcut";
const ARTICLE = "http://127.0.0.1:4799/article.html";
const LONG = "http://127.0.0.1:4799/long-article.html";
const MISSING = "http://127.0.0.1:4799/nothing-here.html";
const PNG = readFileSync(new URL("./fixtures/shared-page.png", import.meta.url));
test.use({ baseURL: SERVER, serviceWorkers: "block" });

const touchy = (page: Page) => page.evaluate(() => navigator.maxTouchPoints > 0);
async function tap(page: Page, locator: Locator) {
  if (await touchy(page)) return tapControl(page, locator);
  await locator.click();
}
const label = (name: string) => (name === "chromium" ? "laptop" : name === "webkit-iphone" ? "iphone" : "ipad");
const deviceName = (who: string) => (who === "laptop" ? "Mac" : who === "iphone" ? "iPhone" : "iPad");
async function synced(page: Page) {
  await expect(page.getByTestId("sync-status").first()).toHaveAttribute("data-state", "synced", { timeout: 20_000 });
}

test("a capture key sends links, text and images from a Shortcut into the Vault inbox, and can be revoked", async ({ page, request }, info) => {
  test.skip(!["chromium", "webkit-iphone", "ipad-mini"].includes(info.project.name), "laptop, iPhone and iPad cover it");
  test.setTimeout(120_000);
  const calls = await mockAi(page);
  const who = label(info.project.name);
  await request.post(`${SERVER}/api/__reset`);
  await page.goto("/");
  await page.evaluate(() => indexedDB.deleteDatabase("vellum"));
  await page.reload();
  await tap(page, page.getByRole("button", { name: "Vault" }));
  await expect(page.getByTestId("vault")).toBeVisible();
  await tap(page, page.getByTestId("vault-more"));
  await tap(page, page.getByTestId("vault-shortcut"));
  await expect(page.getByTestId("shortcut-page")).toBeVisible();
  await expect(page.getByTestId("sc-keys")).toContainText("No keys yet.");
  await expect(page.getByTestId("sc-endpoint")).toHaveText(`${SERVER}/api/capture`);

  // Make a key for this device. It is shown once (masked in the screenshots).
  await tap(page, page.getByTestId("sc-label"));
  await page.getByTestId("sc-label").fill(`Rohit's ${deviceName(who)}`);
  await tap(page, page.getByTestId("sc-make"));
  const tokenBox = page.getByTestId("sc-token");
  await expect(tokenBox).toHaveText(/^vc_[a-f0-9]{12}\.[A-Za-z0-9_-]{32}$/);
  const token = (await tokenBox.textContent())!;
  await expect(page.getByTestId("sc-key")).toHaveCount(1);
  await expect(page.getByTestId("sc-key")).toContainText(`Rohit's ${deviceName(who)}`);
  await page.screenshot({ path: `${SHOTS}/${who}_key_made.png`, mask: [tokenBox], maskColor: "#e9dfcf" });

  // The page scrolls by itself (the app shell does not), so the steps are reachable by a finger.
  const body = page.locator(".shortcut-body");
  expect(await body.evaluate((node) => getComputedStyle(node).overflowY)).toBe("auto");
  if (who === "iphone") expect(await body.evaluate((node) => node.scrollHeight > node.clientHeight + 200)).toBe(true);

  // The page's own test sends a card with the key.
  await tap(page, page.getByTestId("sc-test"));
  await expect(page.getByTestId("sc-note")).toHaveText("Test sent. It is waiting in your Vault inbox.");
  await expect(page.getByTestId("sc-key")).toContainText("1 sent");

  // What the Shortcut sends: a shared link (as text), a quote, a JSON note, a photo (raw and as a form).
  const auth = { authorization: `Bearer ${token}` };
  // A readable page goes straight into the Library as an article (text body, or a Form with url); one that cannot be read stays an Inbox link card.
  const article = await request.post(`${SERVER}/api/capture`, { headers: { ...auth, "content-type": "text/plain" }, data: `The Quiet Art of Attention\n${ARTICLE}` });
  expect(article.status()).toBe(201);
  expect((await article.json()).message).toBe("Article saved to your Library: The Quiet Art of Attention");
  const long = await request.post(`${SERVER}/api/capture`, { headers: auth, form: { url: LONG } });
  expect((await long.json()).message).toBe("Article saved to your Library: On Slow Reading");
  const link = await request.post(`${SERVER}/api/capture`, { headers: { ...auth, "content-type": "text/plain" }, data: MISSING });
  expect(link.status()).toBe(201);
  expect((await link.json()).kind).toBe("link");
  const quote = await request.post(`${SERVER}/api/capture`, { headers: { ...auth, "content-type": "text/plain; charset=utf-8" }, data: "“Attention is the rarest and purest form of generosity.” — Simone Weil" });
  expect((await quote.json()).kind).toBe("quote");
  const json = await request.post(`${SERVER}/api/capture`, { headers: auth, data: { text: "Read the margins first", note: "#method", as: "idea" } });
  expect((await json.json()).kind).toBe("idea");
  const image = await request.post(`${SERVER}/api/capture`, { headers: { ...auth, "content-type": "image/png" }, data: PNG });
  expect(image.status()).toBe(201);
  expect((await image.json()).message).toBe("Image kept · in your Vault inbox");
  const form = await request.post(`${SERVER}/api/capture`, { headers: auth, multipart: { image: { name: "IMG_0001.png", mimeType: "image/png", buffer: PNG }, note: "page 12" } });
  expect((await form.json()).kind).toBe("image");

  // No key, a wrong key, or the session gate alone: refused.
  expect((await request.post(`${SERVER}/api/capture`, { headers: { "content-type": "text/plain" }, data: "x" })).status()).toBe(401);
  expect((await request.post(`${SERVER}/api/capture`, { headers: { authorization: `Bearer ${token.slice(0, -2)}xx`, "content-type": "text/plain" }, data: "x" })).status()).toBe(401);
  expect((await request.post(`${SERVER}/api/capture`, { headers: { ...auth, "content-type": "image/tiff" }, data: PNG })).status()).toBe(415);

  // The cards arrive in the Vault inbox on the next sync.
  await tap(page, page.getByTestId("sc-hide"));
  await tap(page, page.getByRole("button", { name: "‹ Vault" }));
  await expect(page.getByTestId("vault")).toBeVisible();
  await synced(page);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const cards = page.getByTestId("inbox-card");
  await expect(cards).toHaveCount(6, { timeout: 20_000 });
  const linkCard = page.getByTestId("vault-item").filter({ has: page.locator("[data-kind=link]") });
  await expect(linkCard.getByTestId("inbox-card-link")).toContainText("nothing-here");
  await expect(page.locator("[data-kind=quote] cite")).toHaveText("— Simone Weil");
  await expect(page.locator("[data-kind=idea]").filter({ hasText: "Read the margins first" })).toBeVisible();
  // One field: the Shortcut's comment on an idea joins its body, and its #tag is live.
  await expect(page.locator("[data-kind=idea]").filter({ hasText: "Read the margins first" }).getByTestId("comment-tag")).toHaveText("#method");
  const images = page.locator("[data-kind=image] img");
  await expect(images).toHaveCount(2);
  await expect.poll(() => images.first().evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(900);
  await expect(page.locator("[data-kind=image]").first()).toContainText(`Shared from Rohit's ${deviceName(who)}`);
  await images.first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/${who}_vault_inbox.png` });

  // The two articles are in the Library, readable, with no Inbox card of their own.
  await tap(page, page.getByRole("button", { name: "Library", exact: true }));
  await expect(page.getByRole("button", { name: "The Quiet Art of Attention" }).first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("button", { name: "On Slow Reading" }).first()).toBeVisible();
  await tap(page, page.getByRole("button", { name: "The Quiet Art of Attention" }).first());
  await expect(page.getByTestId("reader")).toHaveAttribute("data-kind", "article", { timeout: 20_000 });
  await expect(page.frameLocator("iframe[data-testid=page]").locator("#flow")).toContainText("rarest and purest form of generosity", { timeout: 20_000 });
  await page.goto("/");
  await tap(page, page.getByRole("button", { name: "Vault" }));

  // Dark theme (this device's reading settings): the Vault image card and the Shortcut page stay legible.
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
  await expect(page.locator("[data-kind=image] img").first()).toBeVisible();
  await page.locator("[data-kind=image]").first().scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/${who}_vault_dark.png` });

  // Revoke: the Shortcut stops at once.
  await tap(page, page.getByTestId("vault-more"));
  await tap(page, page.getByTestId("vault-shortcut"));
  await expect(page.getByTestId("sc-key")).toContainText("8 sent");
  await tap(page, page.getByTestId("sc-revoke"));
  await page.screenshot({ path: `${SHOTS}/${who}_revoke_confirm_dark.png` });
  await page.getByText("Build the Shortcut").scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/${who}_steps_dark.png` });
  await tap(page, page.getByTestId("sc-revoke-yes"));
  await expect(page.getByTestId("sc-keys")).toContainText("No keys yet.");
  expect((await request.post(`${SERVER}/api/capture`, { headers: { ...auth, "content-type": "text/plain" }, data: "after revoke" })).status()).toBe(401);
  expect(calls.length).toBe(0);
});
