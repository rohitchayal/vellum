import { test, expect, type Locator, type Page } from "playwright/test";
import { tapControl } from "./helpers";

// ERE-19 B1: the iPhone tab bar (Library and Vault) with the create button beside it.
test.use({ serviceWorkers: "block" });
const FIX = "e2e/fixtures";
const touchy = (page: Page) => page.evaluate(() => navigator.maxTouchPoints > 0);
async function tap(page: Page, locator: Locator) {
  if (await touchy(page)) return tapControl(page, locator);
  await locator.click();
}

async function fresh(page: Page) {
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true, model: "mock", companion: true } }));
  await page.goto("/");
  await page.evaluate(() => indexedDB.deleteDatabase("vellum"));
  await page.reload();
  await page.setInputFiles("input[type=file]", [`${FIX}/pg1342.epub`]);
  await expect(page.getByTestId("cover-card")).toHaveCount(1, { timeout: 60_000 });
}

test("iPhone: tab bar with Library and Vault; + opens capture; hidden while reading, typing and in sheets", async ({ page }, info) => {
  test.skip(info.project.name !== "webkit-iphone", "the tab bar is iPhone only");
  test.setTimeout(90_000);
  await fresh(page);
  const bar = page.getByTestId("tab-bar");
  await expect(bar).toBeVisible();
  // Three tabs (Library · Inbox · Vault), Library current; 44 pt targets, 10–11 pt labels; the bar sits at the bottom, inside the screen.
  const tabs = bar.locator(".tab");
  await expect(tabs).toHaveText(["Library", "Inbox", "Vault"]);
  await expect(page.getByTestId("nav-search")).toHaveCount(0);
  await expect(page.getByTestId("nav-library")).toHaveAttribute("aria-current", "page");
  for (const tab of await tabs.all()) {
    const box = (await tab.boundingBox())!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    const size = parseFloat(await tab.locator("span").evaluate((el) => getComputedStyle(el).fontSize));
    expect(size).toBeGreaterThanOrEqual(10);
    expect(size).toBeLessThanOrEqual(11);
  }
  const create = page.getByTestId("capture-open");
  await expect(create).toHaveCount(1);
  const cbox = (await create.boundingBox())!;
  const vp = page.viewportSize()!;
  expect(cbox.width).toBeGreaterThanOrEqual(44);
  expect(cbox.x + cbox.width).toBeLessThanOrEqual(vp.width);
  expect(cbox.y + cbox.height).toBeLessThanOrEqual(vp.height);
  await expect(page.locator(".capture-fab")).toHaveCount(0); // no Material FAB on iPhone
  await expect(page.getByTestId("library").getByRole("button", { name: "Vault", exact: true })).toHaveCount(0);

  // + opens the capture sheet; the bar steps aside while it is open.
  await tap(page, create);
  await expect(page.getByTestId("capture-sheet")).toBeVisible();
  await expect(bar).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("capture-sheet")).toHaveCount(0);
  await expect(bar).toBeVisible();

  // Vault tab: no back link (the tab bar is the way back).
  await tap(page, page.getByTestId("nav-vault"));
  await expect(page.getByTestId("vault")).toBeVisible();
  await expect(page.getByTestId("nav-vault")).toHaveAttribute("aria-current", "page");
  await expect(page.getByText("‹ Library")).toHaveCount(0);
  // Typing hides it (the keyboard would cover it).
  await page.getByLabel("Search the Vault").focus();
  await expect(bar).toHaveCount(0);
  await page.getByLabel("Search the Vault").blur();
  await expect(bar).toBeVisible();

  // The Vault search box finds books as well as passages; an empty query is the normal Vault.
  await expect(page.getByRole("heading", { name: "Vault", level: 1 })).toBeVisible();
  await page.getByLabel("Search the Vault").fill("pride");
  await expect(page.getByTestId("search-book")).toContainText("Pride and Prejudice");
  await page.getByLabel("Search the Vault").fill("");
  await expect(page.getByTestId("search-books")).toHaveCount(0);
  await page.getByLabel("Search the Vault").blur();

  // Settings stays reachable: the gear on Library.
  await tap(page, page.getByTestId("nav-library"));
  await tap(page, page.getByTestId("open-settings"));
  await expect(page.getByTestId("settings-page")).toBeVisible();
  await expect(bar).toBeVisible();

  // Reading: no tab bar at all.
  await tap(page, page.getByTestId("nav-library"));
  await tap(page, page.getByRole("button", { name: /Pride and Prejudice/ }).first());
  await expect(page.getByTestId("reader")).toBeVisible();
  await expect(bar).toHaveCount(0);
  expect(await page.evaluate(() => document.scrollingElement!.scrollWidth <= document.scrollingElement!.clientWidth)).toBe(true);
});

test("no tab bar on iPad or the laptop", async ({ page }, info) => {
  test.skip(!["chromium", "ipad-mini", "ipad-mini-landscape"].includes(info.project.name), "iPad and laptop");
  await page.goto("/");
  await expect(page.getByTestId("library")).toBeVisible();
  await expect(page.getByTestId("tab-bar")).toHaveCount(0);
});
