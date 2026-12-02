import { test, expect } from "playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { makeEpub } from "../tests/fixture";
import { bringIntoView, goToChapter, openBook, select } from "./helpers";

// Smoke test of a hosted Vellum (see playwright.deployed.config.ts). Live Gemini, real service worker.
const SHOTS = "/workspace/ereaders/shots";
mkdirSync(SHOTS, { recursive: true });
mkdirSync("e2e/fixtures", { recursive: true });
writeFileSync("e2e/fixtures/pride.epub", makeEpub({ title: "Pride and Prejudice", author: "Jane Austen", chapters: 4 }));

// These smoke tests change settings and add books; keep them on the device. The sync check (deployed-sync.spec.ts) is the only one that talks to the store.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const real = window.fetch.bind(window);
    window.fetch = (input, init) => (/\/api\/(sync|files)/.test(String(input instanceof Request ? input.url : input)) ? Promise.reject(new TypeError("store blocked in the smoke test")) : real(input, init));
  });
});

test("the gate: no session means no app and no API", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  const response = await page.goto("/");
  expect(response!.status()).toBe(401);
  await expect(page.getByPlaceholder("Password")).toBeVisible();
  expect((await page.request.get("/api/health")).status()).toBe(401);
  expect((await page.request.post("/api/companion", { data: { intent: "explain" } })).status()).toBe(401);
  await page.getByPlaceholder("Password").fill("definitely-not-it");
  await page.getByRole("button", { name: "Open" }).click();
  await expect(page.getByText("That is not the password.")).toBeVisible();
  expect(baseURL!.startsWith("https://")).toBe(true);
  await context.close();
});

test("open a book, select, one live chip streams, save to Vault, reading settings", async ({ page }, info) => {
  test.setTimeout(150_000);
  const consoleErrors: string[] = [];
  page.on("pageerror", (error) => consoleErrors.push(error.message));
  await page.goto("/");
  await expect(page.getByText("No books yet")).toBeVisible();
  // Service worker comes up behind the cookie gate.
  const sw = await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    return Boolean(reg.active);
  });
  expect(sw).toBe(true);
  expect((await (await page.request.get("/api/health")).json()).companion).toBe(true);

  await page.setInputFiles("input[type=file]", ["e2e/fixtures/pride.epub"]);
  await openBook(page, "Pride and Prejudice");
  await goToChapter(page, "Chapter 2");
  const phrase = "a single man in possession of a good fortune";
  await bringIntoView(page, phrase);
  await select(page, phrase);
  const pop = page.getByTestId("chips");
  await expect(pop.getByRole("button", { name: "Explain simply" })).toBeVisible();

  // Streaming: the answer grows in more than one step while the typing cue is gone.
  const started = Date.now();
  await pop.getByRole("button", { name: "Explain simply" }).click();
  const answer = page.getByTestId("inline-answer");
  await expect(answer).not.toHaveText(/^\s*$/, { timeout: 30_000 });
  const firstMs = Date.now() - started;
  const sizes = new Set<number>();
  for (let i = 0; i < 80; i++) {
    sizes.add((await answer.innerText()).length);
    if ((await page.getByTestId("typing").count()) === 0 && (await answer.locator(".caret").count()) === 0) break;
    await page.waitForTimeout(100);
  }
  await expect(answer.locator(".caret")).toHaveCount(0, { timeout: 30_000 });
  const text = (await answer.innerText()).trim();
  expect(text.length).toBeGreaterThan(30);
  expect(text).not.toMatch(/could not answer|key was rejected|not configured|Sign in required/i);
  console.log(`DEPLOYED ${info.project.name} first=${firstMs}ms distinctSizes=${sizes.size} chars=${text.length}`);
  expect(sizes.size).toBeGreaterThan(2);
  await page.screenshot({ path: `${SHOTS}/deployed_${info.project.name.replace(/-/g, "_")}_answer.png` });

  // Save to Vault with a comment.
  await pop.getByRole("button", { name: "Save to Vault" }).click();
  await expect(page.getByTestId("saved")).toBeVisible();
  await page.getByLabel("Comment").fill("Deployed smoke note");
  await page.getByLabel("Comment").press("Enter");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Highlights" }).click();
  await page.getByRole("button", { name: "Vault" }).click();
  await expect(page.getByTestId("vault-item")).toHaveCount(1);
  await expect(page.getByTestId("vault-item")).toContainText("Deployed smoke note");
  await page.screenshot({ path: `${SHOTS}/deployed_${info.project.name.replace(/-/g, "_")}_vault.png` });
  await page.keyboard.press("Escape");

  // Reading settings.
  await page.goto("/");
  await page.getByRole("button", { name: "Pride and Prejudice" }).first().click();
  await expect(page.getByTestId("page-label")).toHaveText(/Page \d+/, { timeout: 15_000 });
  await page.getByRole("button", { name: "Aa" }).click();
  await expect(page.getByTestId("settings")).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/deployed_${info.project.name.replace(/-/g, "_")}_settings.png` });
  await page.getByTestId("settings").getByRole("button", { name: "Done" }).click();
  await expect(page.getByTestId("settings")).toHaveCount(0);
  expect(consoleErrors).toEqual([]);
});
