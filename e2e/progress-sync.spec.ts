import { test, expect, devices, chromium, type Browser, type BrowserContext, type Page } from "playwright/test";
import { mockAi, tapControl, tapPoint } from "./helpers";

// Reading position across devices (phase 2, feature 1). Port 4734 is the durable sync server.
const SERVER = "http://127.0.0.1:4734";
const SHOTS = "/workspace/ereaders/shots/progress";
const ARTICLE = "http://127.0.0.1:4799/long-article.html";
test.use({ baseURL: SERVER, serviceWorkers: "block" });

const IPAD = {
  userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
  deviceScaleFactor: 2, isMobile: true, hasTouch: true, viewport: { width: 744, height: 1133 }, screen: { width: 744, height: 1133 },
};
const LAPTOP = { viewport: { width: 1280, height: 800 }, userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15" };

// The laptop is a desktop Chromium; the iPhone and iPad are the project's (mobile) WebKit.
let desktop: Browser | null = null;
test.afterAll(async () => { await desktop?.close(); desktop = null; });
async function device(browser: Browser, kind: "laptop" | "iphone" | "ipad"): Promise<{ context: BrowserContext; page: Page }> {
  const options = kind === "ipad" ? IPAD : kind === "iphone" ? devices["iPhone 14"] : LAPTOP;
  if (kind === "laptop") desktop ??= await chromium.launch();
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
/** Coming back to the app (focus) runs a sync at once, like waking the phone. */
async function wake(page: Page) {
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
}
async function tap(page: Page, locator: ReturnType<Page["locator"]>) {
  if ((page.viewportSize()?.width || 0) < 1000) await tapControl(page, locator);
  else await locator.click();
}
async function chapterViaContents(page: Page, name: string) {
  await tap(page, page.getByRole("button", { name: "Contents" }));
  await tap(page, page.getByTestId("toc").getByRole("button", { name, exact: true }));
  await expect(page.locator(".chapter")).toHaveText(name);
}
async function libraryPercent(page: Page, title: string) {
  return (await page.getByTestId("cover-card").filter({ hasText: title }).locator(".pct").textContent())?.trim() || "";
}

test("a book's place follows you between laptop, iPhone and iPad; a newer place is offered, not forced", async ({ browser }, info) => {
  test.skip(info.project.name !== "webkit-iphone", "one run covers all three devices");
  test.setTimeout(180_000);
  const laptop = await device(browser, "laptop");
  expect((await laptop.page.request.post(`${SERVER}/api/__reset`)).ok()).toBe(true);
  await laptop.page.goto("/");
  await laptop.page.setInputFiles("input[type=file]", ["e2e/fixtures/pride.epub"]);
  await expect(laptop.page.getByTestId("cover-card")).toHaveCount(1);
  await laptop.page.getByRole("button", { name: "Pride and Prejudice" }).first().click();
  await expect(laptop.page.getByTestId("page-label")).toHaveText(/Page \d+/, { timeout: 15_000 });
  await chapterViaContents(laptop.page, "Chapter 2");
  await synced(laptop.page);

  // iPhone: a fresh device lands where the laptop left off, and the library shows the same percent.
  const phone = await device(browser, "iphone");
  await phone.page.goto("/");
  await expect(phone.page.getByTestId("cover-card")).toHaveCount(1, { timeout: 20_000 });
  await synced(phone.page);
  await laptop.page.getByRole("button", { name: "Library", exact: true }).click();
  const laptopPct = await libraryPercent(laptop.page, "Pride");
  expect(laptopPct).toMatch(/\d+%/);
  await expect.poll(() => libraryPercent(phone.page, "Pride"), { timeout: 20_000 }).toBe(laptopPct);
  await laptop.page.getByRole("button", { name: "Pride and Prejudice" }).first().click();
  await expect(laptop.page.locator(".chapter")).toHaveText("Chapter 2", { timeout: 15_000 });

  await tapControl(phone.page, phone.page.getByRole("button", { name: "Pride and Prejudice" }).first());
  await expect(phone.page.locator(".chapter")).toHaveText("Chapter 2", { timeout: 15_000 });
  await expect(phone.page.getByTestId("page-label")).toHaveText(/Page \d+/);
  await expect(phone.page.getByTestId("resume")).toHaveCount(0);
  // Read on with real taps on the right edge, then jump ahead.
  const size = phone.page.viewportSize()!;
  await tapPoint(phone.page, size.width - 24, size.height / 2);
  await chapterViaContents(phone.page, "Chapter 3");
  await synced(phone.page);

  // The laptop, still open at Chapter 2, is offered the iPhone's place when it syncs.
  await wake(laptop.page);
  const card = laptop.page.getByTestId("resume");
  await expect(card).toBeVisible({ timeout: 20_000 });
  await expect(card).toContainText(/Continue from \d+% on iPhone\?/);
  await expect(card).toContainText("Chapter 3");
  await laptop.page.waitForTimeout(400); // let the card settle in
  await laptop.page.screenshot({ path: `${SHOTS}/laptop_resume_card.png` });
  await expect(laptop.page.locator(".chapter")).toHaveText("Chapter 2"); // never forced
  await card.getByTestId("resume-go").click();
  await expect(laptop.page.locator(".chapter")).toHaveText("Chapter 3", { timeout: 15_000 });
  await expect(card).toHaveCount(0);

  // Laptop reads on; the iPhone is offered the laptop's place and can stay.
  await laptop.page.keyboard.press("ArrowRight");
  await chapterViaContents(laptop.page, "Chapter 4");
  await synced(laptop.page);
  await wake(phone.page);
  const phoneCard = phone.page.getByTestId("resume");
  await expect(phoneCard).toBeVisible({ timeout: 20_000 });
  await expect(phoneCard).toContainText(/on Mac\?/);
  await phone.page.waitForTimeout(400);
  await phone.page.screenshot({ path: `${SHOTS}/iphone_resume_card.png` });
  await tapControl(phone.page, phoneCard.getByTestId("resume-stay"));
  await expect(phoneCard).toHaveCount(0);
  await expect(phone.page.locator(".chapter")).toHaveText("Chapter 3");
  // Dismissed: the same place is not offered again.
  await wake(phone.page);
  await phone.page.waitForTimeout(1500);
  await expect(phoneCard).toHaveCount(0);

  // iPad, opened fresh, lands at the newest place (the laptop's Chapter 4), same percent as the laptop.
  await laptop.page.getByRole("button", { name: "Library", exact: true }).click();
  const latestPct = await libraryPercent(laptop.page, "Pride");
  const ipad = await device(browser, "ipad");
  await ipad.page.goto("/");
  await expect(ipad.page.getByTestId("cover-card")).toHaveCount(1, { timeout: 20_000 });
  await synced(ipad.page);
  await expect.poll(() => libraryPercent(ipad.page, "Pride"), { timeout: 20_000 }).toBe(latestPct);
  await tapControl(ipad.page, ipad.page.getByRole("button", { name: "Pride and Prejudice" }).first());
  await expect(ipad.page.locator(".chapter")).toHaveText("Chapter 4", { timeout: 15_000 });
  await ipad.page.screenshot({ path: `${SHOTS}/ipad_landed_latest.png` });

  // Merely opening the book on the stale iPhone again does not overwrite the newer place.
  await tapControl(phone.page, phone.page.getByRole("button", { name: "Library", exact: true }));
  await synced(phone.page);
  await expect.poll(() => libraryPercent(phone.page, "Pride"), { timeout: 20_000 }).toBe(latestPct);
  await phone.page.screenshot({ path: `${SHOTS}/iphone_library_same_percent.png` });

  // iPad in the dark theme, reading: the laptop goes back to Chapter 1; the iPad is offered it, taps Continue with a real touch.
  await laptop.page.getByRole("button", { name: "Pride and Prejudice" }).first().click();
  await expect(laptop.page.locator(".chapter")).toHaveText("Chapter 4", { timeout: 15_000 });
  await chapterViaContents(laptop.page, "Chapter 1");
  await synced(laptop.page);
  await wake(ipad.page);
  const ipadCard = ipad.page.getByTestId("resume");
  await expect(ipadCard).toBeVisible({ timeout: 20_000 });
  await expect(ipadCard).toContainText("Continue from the beginning on Mac?");
  await ipad.page.waitForTimeout(400);
  await ipad.page.screenshot({ path: `${SHOTS}/ipad_resume_card.png` });
  await tapControl(ipad.page, ipadCard.getByTestId("resume-go"));
  await expect(ipad.page.locator(".chapter")).toHaveText("Chapter 1", { timeout: 15_000 });
  await expect(ipadCard).toHaveCount(0);
  await Promise.all([laptop.context.close(), phone.context.close(), ipad.context.close()]);
});

test("an article read to the end is 100% on every device", async ({ browser }, info) => {
  test.skip(info.project.name !== "webkit-iphone", "one run covers both devices");
  test.setTimeout(150_000);
  const laptop = await device(browser, "laptop");
  expect((await laptop.page.request.post(`${SERVER}/api/__reset`)).ok()).toBe(true);
  await laptop.page.goto("/");
  await laptop.page.getByRole("button", { name: "Add link" }).click();
  await laptop.page.getByLabel("Article link").fill(ARTICLE);
  await laptop.page.getByTestId("link-form").getByRole("button", { name: "Open" }).click();
  await expect(laptop.page.getByTestId("reader")).toHaveAttribute("data-kind", "article", { timeout: 20_000 });
  await expect(laptop.page.getByTestId("page-label")).toHaveText(/\d+%/, { timeout: 15_000 });
  await laptop.page.waitForTimeout(1200);
  // Scroll to the very end, the way a reader would.
  for (let i = 0; i < 60; i++) {
    await laptop.page.mouse.move(640, 400);
    await laptop.page.mouse.wheel(0, 900);
    await laptop.page.waitForTimeout(40);
  }
  await expect(laptop.page.getByTestId("page-label")).toHaveText("100%", { timeout: 10_000 });
  await laptop.page.screenshot({ path: `${SHOTS}/laptop_article_end.png` });
  await laptop.page.getByRole("button", { name: "Library", exact: true }).click();
  await synced(laptop.page);
  const row = (page: Page) => page.locator("[data-testid=cover-card], [data-testid=list-row]").first();
  await expect(row(laptop.page)).toContainText(/100%|Done/);

  const phone = await device(browser, "iphone");
  await phone.page.goto("/");
  await synced(phone.page);
  await expect(row(phone.page)).toContainText(/100%|Done/, { timeout: 20_000 });
  await phone.page.screenshot({ path: `${SHOTS}/iphone_library_article_100.png` });
  await tapControl(phone.page, row(phone.page).locator("button").first());
  await expect(phone.page.getByTestId("reader")).toHaveAttribute("data-kind", "article", { timeout: 20_000 });
  await expect(phone.page.getByTestId("page-label")).toHaveText("100%", { timeout: 15_000 });
  await phone.page.screenshot({ path: `${SHOTS}/iphone_article_end.png` });
  await Promise.all([laptop.context.close(), phone.context.close()]);
});
