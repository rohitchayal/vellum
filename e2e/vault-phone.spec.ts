import { expect, test, type Page, type TestInfo } from "playwright/test";
import { bringIntoView, goToChapter, mockAi, openBook, phoneProject, select } from "./helpers";

/**
 * Rohit's iPhone Vault (t109): the Apple Books note sheet, the + never covering Export or Save,
 * a solid "N matches" bar, and a lighter Connected to.
 */
test.use({ serviceWorkers: "block" });
const PHRASE = "a single man in possession of a good fortune";
const OTHER = "must be in want of a wife";
const THIRD = "Chapter 2, passage 3";
const dir = "e2e/fixtures";
const phone = (info: TestInfo) => phoneProject(info.project.name);

async function fresh(page: Page) {
  await mockAi(page);
  await page.goto("/");
  await page.evaluate(() => indexedDB.deleteDatabase("vellum"));
  await page.reload();
}

async function keep(page: Page, phrase: string, note: string) {
  await bringIntoView(page, phrase);
  await select(page, phrase);
  await page.getByTestId("chips").getByRole("button", { name: "Save to Vault" }).click();
  await expect(page.getByTestId("saved")).toBeVisible();
  await page.getByTestId("comment").fill(note);
  if (await page.getByTestId("note-done").count()) await page.getByTestId("note-done").click();
  else await page.getByTestId("comment").press("Enter");
  if (await page.getByTestId("chips").count()) await page.keyboard.press("Escape");
  await expect(page.getByTestId("chips")).toHaveCount(0);
}

async function openVault(page: Page) {
  if (await page.getByTestId("chips").count()) await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /Library/ }).first().click();
  await page.getByRole("button", { name: "Vault" }).click();
  await expect(page.getByTestId("vault")).toBeVisible();
}

async function keyboard(page: Page, h: number) {
  await page.evaluate((h) => {
    const view = window.visualViewport!;
    const full = window.innerHeight;
    Object.defineProperty(view, "height", { configurable: true, get: () => full - h });
    view.dispatchEvent(new Event("resize"));
  }, h);
  await page.waitForTimeout(150);
}

test("phone: editing a Vault note opens the Apple Books sheet, and iPad/laptop stay roomy", async ({ page }, info) => {
  await fresh(page);
  await page.setInputFiles("input[type=file]", [`${dir}/pride.epub`]);
  await openBook(page, "Pride and Prejudice");
  await goToChapter(page, "Chapter 2");
  await keep(page, PHRASE, "First look #reel");
  await openVault(page);
  const item = page.getByTestId("vault-item").first();
  await item.getByTestId("card-more").click();
  await item.getByRole("button", { name: /comment/i }).click();

  if (phone(info)) {
    const sheet = page.getByTestId("vault-note-sheet");
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole("heading", { name: "Note" })).toBeVisible();
    await expect(page.getByTestId("note-quote")).toContainText(PHRASE);
    const field = sheet.getByLabel("Comment");
    await expect(field).toBeFocused();
    expect(parseFloat(await field.evaluate((el) => getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
    const done = (await page.getByTestId("note-done").boundingBox())!;
    expect(Math.min(done.width, done.height)).toBeGreaterThanOrEqual(44);
    // The floating + is gone while the sheet (and the field) is open.
    await expect(page.locator(".capture-fab")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Cancel" })).toHaveCount(0);
    // Return saves and leaves the sheet; ✓ closes it.
    await field.fill("Irony, from the first line #reel");
    await field.press("Enter");
    await expect(sheet).toBeVisible();
    await expect(field).not.toBeFocused();
    await keyboard(page, 336);
    await page.waitForTimeout(300);
    const view = page.viewportSize()!;
    const card = (await sheet.boundingBox())!;
    expect(card.y + card.height).toBeLessThanOrEqual(view.height - 336 + 2);
    expect(card.y).toBeGreaterThan(8);
    const box = (await field.boundingBox())!;
    expect(box.y + 24).toBeLessThanOrEqual(view.height - 336);
    await keyboard(page, 0);
    await page.getByTestId("note-done").click();
    await expect(sheet).toHaveCount(0);
    await expect(item.getByTestId("item-comment")).toContainText("Irony, from the first line");
    // The + comes back once the sheet is gone.
    await expect(page.getByTestId("capture-open")).toBeVisible();
  } else {
    const field = item.getByLabel("Comment");
    await expect(field).toBeFocused();
    const height = await field.evaluate((el) => (el as HTMLTextAreaElement).getBoundingClientRect().height);
    expect(height).toBeGreaterThanOrEqual(5 * 16 * 1.4); // never under about five lines
    await field.fill("A roomy note on iPad and laptop #reel");
    // The + is hidden while the field is focused, so it cannot cover Save.
    await expect(page.locator(".capture-fab")).toHaveCount(0);
    const save = item.getByRole("button", { name: "Save", exact: true });
    await expect(save).toBeVisible();
    await save.click();
    await expect(item.getByTestId("item-comment")).toContainText("A roomy note");
  }
});

test("the sticky matches row stays solid, Connected to is quiet, and the last source menu button clears the +", async ({ page }, info) => {
  await fresh(page);
  await page.setInputFiles("input[type=file]", [`${dir}/pride.epub`, `${dir}/frank.epub`]);
  await openBook(page, "Pride and Prejudice");
  await goToChapter(page, "Chapter 2");
  await keep(page, PHRASE, "First #reel");
  await keep(page, OTHER, "Second #reel");
  await keep(page, THIRD, "Third #reel");
  await page.getByRole("button", { name: /Library/ }).first().click();
  await openBook(page, "Frankenstein");
  // Any sentence will do so the Vault has a second source (its Export sits lower in the list).
  await select(page, "Chapter 1, passage 1");
  if (await page.getByTestId("chips").getByRole("button", { name: "Save to Vault" }).count()) {
    await page.getByTestId("chips").getByRole("button", { name: "Save to Vault" }).click();
    await expect(page.getByTestId("saved")).toBeVisible();
    await page.getByTestId("comment").fill("A second source #reel");
    if (await page.getByTestId("note-done").count()) await page.getByTestId("note-done").click();
    else await page.keyboard.press("Enter");
  }
  await openVault(page);
  const search = page.getByLabel("Search the Vault");
  await search.fill("#reel");
  await expect(page.getByTestId("result-count")).toContainText(/matches/);
  // Blur the search so the + can come back — then check the last Export clears it.
  await search.blur();
  await page.waitForTimeout(100);

  // Connected to: no shouty label, no boxed quote, at most two lines then +N more; 44pt, ≥13px.
  const connected = page.getByTestId("connected").first();
  await expect(connected).toBeVisible();
  await expect(connected.getByText("Connected to")).toHaveCount(0);
  const links = connected.getByTestId("connection");
  expect(await links.count()).toBeLessThanOrEqual(2);
  await expect(connected.getByRole("button", { name: /\+\d+ more/ })).toBeVisible();
  const row = (await links.first().boundingBox())!;
  expect(row.height).toBeGreaterThanOrEqual(44);
  const size = parseFloat(await links.first().locator(".connection-title").evaluate((el) => getComputedStyle(el).fontSize));
  expect(size).toBeGreaterThanOrEqual(13);
  // Visual rhythm is compact (~28–32px between row origins) while the 44pt hit areas overlap.
  const second = (await links.nth(1).boundingBox())!;
  const rhythm = Math.round(second.y - row.y);
  expect(rhythm).toBeGreaterThanOrEqual(26);
  expect(rhythm).toBeLessThanOrEqual(36);

  // The search and "N matches" sit above the list, not in it: scrolling never tucks a title under the bar.
  const list = page.locator(".vault-list");
  const title = page.locator(".source-head h2").first();
  const bar = page.locator(".vault-search");
  const before = (await bar.boundingBox())!;
  await title.scrollIntoViewIfNeeded();
  await list.evaluate((node) => { node.scrollTop += 80; });
  await page.waitForTimeout(100);
  const barBox = (await bar.boundingBox())!;
  const listBox = (await list.boundingBox())!;
  expect(Math.abs(barBox.y - before.y)).toBeLessThanOrEqual(1);
  expect(barBox.y + barBox.height).toBeLessThanOrEqual(listBox.y + 2);
  const paint = await bar.evaluate((node) => {
    const style = getComputedStyle(node);
    const color = style.backgroundColor;
    const m = color.match(/rgba?\(([^)]+)\)/);
    const parts = (m?.[1] || "").split(",").map((x) => parseFloat(x.trim()));
    const alpha = parts.length === 4 ? parts[3] : 1;
    return { alpha, image: style.backgroundImage };
  });
  expect(paint.alpha, "the matches bar must be an opaque surface").toBeGreaterThanOrEqual(0.99);
  expect(paint.image === "none" || !paint.image.includes("gradient")).toBeTruthy();

  // The last Export sits clear of the floating +. On a laptop the + lives in the
  // left sidebar, not under the list, so only the overlap check applies there.
  if (!info.project.name.startsWith("ipad")) {
    await expect(page.getByTestId("capture-open")).toBeVisible();
    const lastExport = page.getByTestId("source-more").last();
    await lastExport.scrollIntoViewIfNeeded();
    await page.waitForTimeout(100);
    const exp = (await lastExport.boundingBox())!;
    const fab = (await page.getByTestId("capture-open").boundingBox())!;
    const overlap = !(exp.x + exp.width <= fab.x || fab.x + fab.width <= exp.x || exp.y + exp.height <= fab.y || fab.y + fab.height <= exp.y);
    expect(overlap, "the + must not cover the source menu button").toBe(false);
    const laptop = !info.project.name.includes("iphone") && !info.project.name.startsWith("ipad");
    if (!laptop) expect(exp.y + exp.height).toBeLessThanOrEqual(fab.y + 1);
  }
});
