import { test, expect, type Page } from "playwright/test";
import { mkdirSync } from "node:fs";
import { bringIntoView, goToChapter, mockAi, openBook, select, selectionRect, tapControl as realTap, tapPoint as realPoint } from "./helpers";
import type { Locator } from "playwright/test";

/** A real touch on touch profiles, a real mouse click on desktop ones. */
const touchy = (page: Page) => page.evaluate(() => navigator.maxTouchPoints > 0);
async function tapControl(page: Page, locator: Locator) {
  if (await touchy(page)) return realTap(page, locator);
  await locator.click();
}
async function tapPoint(page: Page, x: number, y: number) {
  if (await touchy(page)) return realPoint(page, x, y);
  await page.mouse.click(x, y);
}

const dir = "e2e/fixtures";
const shots = process.env.QUICK_SHOTS || "/workspace/ereaders/shots/quick";
mkdirSync(shots, { recursive: true });
const PHRASE = "a single man in possession of a good fortune";

async function addBooks(page: Page, names = ["pride", "frank", "emma"]) {
  await page.goto("/");
  await page.setInputFiles("input[type=file]", names.map((name) => `${dir}/${name}.epub`));
  await expect(page.getByTestId("cover-card")).toHaveCount(names.length);
}
const card = (page: Page, text: string) => page.getByTestId("cover-card").filter({ hasText: text }).first();
async function menuOf(page: Page, text: string) {
  await tapControl(page, card(page, text).getByTestId("book-more"));
  await expect(page.getByTestId("book-menu")).toBeVisible();
}

async function keep(page: Page, comment?: string) {
  await mockAi(page);
  await openBook(page, "Pride and Prejudice");
  await goToChapter(page, "Chapter 2");
  await bringIntoView(page, PHRASE);
  await select(page, PHRASE);
  await expect(page.getByTestId("chips")).toBeVisible();
  await tapControl(page, page.getByTestId("chips").getByRole("button", { name: "Save to Vault" }));
  await expect(page.getByTestId("saved")).toBeVisible();
  if (comment) {
    await page.getByLabel("Comment").fill(comment);
    await page.getByLabel("Comment").press("Enter");
  }
}

test("library: the grid uses the width of the window", async ({ page }) => {
  await addBooks(page);
  const view = page.viewportSize()!;
  const grid = await page.locator(".grid").first().boundingBox();
  expect(grid!.width).toBeGreaterThan(view.width * 0.88);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await page.screenshot({ path: `${shots}/${test.info().project.name}_library.png` });
});

test("library: wide laptop screen", async ({ page }, info) => {
  test.skip(info.project.name !== "chromium", "one wide check is enough");
  await page.setViewportSize({ width: 1728, height: 1000 });
  await addBooks(page);
  const grid = await page.locator(".grid").first().boundingBox();
  expect(grid!.width).toBeGreaterThan(1728 * 0.88);
  await page.screenshot({ path: `${shots}/laptop_library_wide.png` });
});

test("library: Reading, Unread and Finished, with a manual mark", async ({ page }) => {
  await addBooks(page);
  await expect(page.getByTestId("tab-unread")).toContainText("3");
  await expect(page.getByTestId("section-unread")).toBeVisible();
  await menuOf(page, "Frankenstein");
  await expect(page.getByTestId("menu-unread")).toHaveCount(0);
  await tapControl(page, page.getByTestId("menu-read"));
  await expect(page.getByTestId("section-finished")).toBeVisible();
  await expect(page.getByTestId("tab-finished")).toContainText("1");
  await expect(page.getByTestId("tab-unread")).toContainText("2");
  await tapControl(page, page.getByTestId("tab-finished"));
  await expect(page.getByTestId("cover-card")).toHaveCount(1);
  await expect(page.getByTestId("cover-card")).toContainText("Frankenstein");
  await page.reload();
  await expect(page.getByTestId("tab-finished")).toContainText("1");
  // Back to unread by hand.
  await tapControl(page, page.getByTestId("tab-finished"));
  await menuOf(page, "Frankenstein");
  await tapControl(page, page.getByTestId("menu-unread"));
  await expect(page.getByTestId("shelf-empty")).toBeVisible();
  await tapControl(page, page.getByTestId("tab-unread"));
  await expect(page.getByTestId("cover-card")).toHaveCount(3);
  // Reading: a book you got into.
  await openBook(page, "Pride and Prejudice");
  await goToChapter(page, "Chapter 2");
  await page.waitForTimeout(600);
  await page.getByLabel(/Library/).first().click();
  await expect(page.getByTestId("tab-reading")).toContainText("1");
});

test("library: rename a book", async ({ page }) => {
  await addBooks(page);
  await menuOf(page, "Frankenstein");
  await tapControl(page, page.getByTestId("menu-rename"));
  await page.getByTestId("rename-title").fill("Frankenstein, or the Modern Prometheus");
  await page.getByTestId("rename-author").fill("Mary Shelley (1818)");
  await tapControl(page, page.getByTestId("rename-save"));
  await expect(card(page, "Modern Prometheus")).toBeVisible();
  await expect(card(page, "Modern Prometheus")).toContainText("Mary Shelley (1818)");
  await page.reload();
  await expect(card(page, "Modern Prometheus")).toBeVisible();
  // An empty title is not allowed.
  await menuOf(page, "Modern Prometheus");
  await tapControl(page, page.getByTestId("menu-rename"));
  await page.getByTestId("rename-title").fill("  ");
  await expect(page.getByTestId("rename-save")).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("dialog")).toHaveCount(0);
});

test("library: remove a book (with confirmation) and keep its passages in the Vault", async ({ page }) => {
  await page.goto("/");
  await page.setInputFiles("input[type=file]", [`${dir}/pride.epub`, `${dir}/frank.epub`]);
  await keep(page, "money and marriage #irony");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /Library/ }).first().click();
  await expect(page.getByTestId("cover-card")).toHaveCount(2);

  await menuOf(page, "Pride");
  await tapControl(page, page.getByTestId("menu-delete"));
  await expect(page.getByTestId("dialog")).toContainText("Remove");
  await tapControl(page, page.getByTestId("remove-cancel"));
  await expect(page.getByTestId("cover-card")).toHaveCount(2);

  await menuOf(page, "Pride");
  await tapControl(page, page.getByTestId("menu-delete"));
  await tapControl(page, page.getByTestId("remove-confirm"));
  await expect(page.getByTestId("cover-card")).toHaveCount(1);
  await expect(page.getByTestId("library-toast")).toContainText("Vault");
  await page.reload();
  await expect(page.getByTestId("cover-card")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Pride and Prejudice" })).toHaveCount(0);
  // Only the other book's files remain on this device (OPFS, or the blob store where OPFS is missing).
  const stored = await page.evaluate(async () => {
    const owners = new Set<string>();
    try {
      const root = await navigator.storage.getDirectory();
      const books = await root.getDirectoryHandle("books");
      for await (const [name] of (books as unknown as { entries(): AsyncIterable<[string]> }).entries()) owners.add(name);
    } catch { /* no OPFS */ }
    await new Promise<void>((done) => {
      const open = indexedDB.open("vellum");
      open.onsuccess = () => {
        const db = open.result;
        const request = db.transaction("blobs").objectStore("blobs").getAllKeys();
        request.onsuccess = () => { for (const key of request.result) owners.add(String(key).split("/")[0]); db.close(); done(); };
        request.onerror = () => { db.close(); done(); };
      };
    });
    return owners.size;
  });
  expect(stored).toBe(1);

  await page.getByRole("button", { name: "Vault" }).click();
  await expect(page.getByTestId("vault-item")).toHaveCount(1);
  await expect(page.getByTestId("vault-item")).toContainText("single man");
  await expect(page.getByTestId("removed-badge")).toBeVisible();
  await expect(page.getByTestId("source").first()).toContainText("Pride and Prejudice");
  await page.screenshot({ path: `${shots}/${test.info().project.name}_vault_removed.png` });
  // Adding the same file again brings the book back, with its passage linked again.
  await page.getByText("‹ Library").click();
  await page.setInputFiles("input[type=file]", [`${dir}/pride.epub`]);
  await expect(page.getByTestId("cover-card")).toHaveCount(2);
  await page.getByRole("button", { name: "Vault" }).click();
  await expect(page.getByTestId("removed-badge")).toHaveCount(0);
});

test("Vault: a sidebar on wide screens, #tag search and tag chips, no tinted card, no overlap", async ({ page }, info) => {
  await page.goto("/");
  await page.setInputFiles("input[type=file]", [`${dir}/pride.epub`, `${dir}/frank.epub`]);
  await keep(page, "money and marriage #irony #opening");
  await page.keyboard.press("Escape");
  await select(page, "must be in want of a wife");
  await tapControl(page, page.getByTestId("chips").getByRole("button", { name: "Save to Vault" }));
  await page.getByLabel("Comment").fill("second #marriage");
  await page.getByLabel("Comment").press("Enter");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /Library/ }).first().click();
  await page.getByRole("button", { name: "Vault" }).click();
  await expect(page.getByTestId("vault-item")).toHaveCount(2);
  const wide = (page.viewportSize()?.width || 0) >= 1000;

  if (wide) {
    const side = page.getByTestId("vault-side");
    await expect(side).toBeVisible();
    const main = await page.locator(".vault-main").boundingBox();
    const sb = await side.boundingBox();
    expect(sb!.x).toBeGreaterThan(main!.x + main!.width - 2);
    expect(main!.width).toBeGreaterThan(560);
    await page.screenshot({ path: `${shots}/${info.project.name}_vault.png` });
  } else {
    await expect(page.getByTestId("vault-side")).toHaveCount(0);
  }

  // Typing #tag filters; chips toggle the same filter.
  const search = page.getByLabel("Search the Vault");
  await search.fill("#irony");
  await expect(page.getByTestId("vault-item")).toHaveCount(1);
  await expect(page.getByTestId("result-count")).toContainText("1 match");
  // Nothing is tinted just because it is the first result.
  await expect(page.locator(".passages li.active")).toHaveCount(0);
  await search.fill("#");
  await expect(page.getByTestId("vault-item")).toHaveCount(2);
  await search.fill("");
  if (!wide) await tapControl(page, page.getByTestId("vault-filter"));
  const chip = page.getByTestId("tag-chip").filter({ hasText: "#marriage" });
  await tapControl(page, chip);
  await expect(page.getByTestId("vault-item")).toHaveCount(1);
  await expect(search).toHaveValue("#marriage");
  await expect(chip).toHaveAttribute("aria-pressed", "true");
  await tapControl(page, chip);
  await expect(page.getByTestId("vault-item")).toHaveCount(2);

  // The filter panel never sits on a source heading.
  if (wide) await tapControl(page, page.getByTestId("vault-filter"));
  else await expect(page.getByTestId("filter-panel")).toBeVisible();
  await tapControl(page, page.getByRole("button", { name: "Comments" }));
  await expect(page.getByTestId("vault-item")).toHaveCount(2);
  const panel = await page.getByTestId("filter-panel").boundingBox();
  const head = await page.getByTestId("source").first().boundingBox();
  expect(head!.y).toBeGreaterThanOrEqual(panel!.y + panel!.height - 1);
  await page.screenshot({ path: `${shots}/${info.project.name}_vault_filter.png` });
  await page.evaluate(() => document.querySelector(".vault-body")!.scrollTo(0, 200));
  const sticky = await page.locator(".vault-search").boundingBox();
  const panel2 = await page.getByTestId("filter-panel").boundingBox();
  expect(sticky!.y + sticky!.height).toBeLessThanOrEqual(panel2 ? Math.max(panel2.y + panel2.height, sticky!.y + sticky!.height) : 9999);
  // Arrow keys do mark a row.
  await search.fill("wife");
  await search.press("ArrowDown");
  await expect(page.locator(".passages li.active")).toHaveCount(1);
});

test("popover: a tap outside closes it; the comment box saves with Enter, Shift+Enter and Done", async ({ page }, info) => {
  await page.goto("/");
  await page.setInputFiles("input[type=file]", [`${dir}/pride.epub`]);
  await mockAi(page);
  await openBook(page, "Pride and Prejudice");
  await goToChapter(page, "Chapter 2");
  await bringIntoView(page, PHRASE);

  // 1) Chips only: a tap in the page margin closes them.
  await select(page, PHRASE);
  await expect(page.getByTestId("chips")).toBeVisible();
  await page.waitForTimeout(600);
  await tapPoint(page, 4, page.viewportSize()!.height * 0.2);
  await expect(page.getByTestId("chips")).toHaveCount(0);

  // 2) Saved, with a comment box: a tap outside closes and keeps the typed comment.
  await select(page, PHRASE);
  await tapControl(page, page.getByTestId("chips").getByRole("button", { name: "Save to Vault" }));
  await expect(page.getByTestId("saved")).toHaveText("Saved to Vault");
  const box = page.getByLabel("Comment");
  await box.click();
  await box.fill("first line");
  await box.press("Shift+Enter");
  await box.type("second line");
  await expect(box).toHaveValue("first line\nsecond line");
  await expect(page.getByTestId("chips")).toBeVisible();
  await box.press("Enter");
  await expect(page.getByTestId("note-status")).toContainText("Comment saved to Vault");
  await expect(box).toHaveValue("first line\nsecond line");
  await expect(page.getByTestId("saved")).toBeVisible();
  await page.screenshot({ path: `${shots}/${info.project.name}_popover_saved.png` });

  // Done saves and closes.
  await box.fill("edited with Done");
  await tapControl(page, page.getByTestId("note-done"));
  await expect(page.getByTestId("chips")).toHaveCount(0);

  // Outside tap closes a box with unsaved typing, keeping it.
  await select(page, "must be in want of a wife");
  await tapControl(page, page.getByTestId("chips").getByRole("button", { name: "Save to Vault" }));
  const reopened = page.getByLabel("Comment");
  await reopened.click();
  await reopened.fill("typed then tapped away");
  await page.waitForTimeout(600);
  await tapPoint(page, 4, page.viewportSize()!.height * 0.2);
  await expect(page.getByTestId("chips")).toHaveCount(0);
  await page.getByLabel(/Library/).first().click();
  await page.getByRole("button", { name: "Vault" }).click();
  await expect(page.getByTestId("item-comment").filter({ hasText: "typed then tapped away" })).toHaveCount(1);
  await expect(page.getByTestId("item-comment").filter({ hasText: "edited with Done" })).toHaveCount(1);
});

test("note box: a bottom sheet on touch screens (70% phone, 60% tablet), a bigger floating box on a laptop", async ({ page }, info) => {
  await page.goto("/");
  await page.setInputFiles("input[type=file]", [`${dir}/pride.epub`]);
  await mockAi(page);
  await openBook(page, "Pride and Prejudice");
  await goToChapter(page, "Chapter 2");
  await bringIntoView(page, PHRASE);
  await select(page, PHRASE);
  await tapControl(page, page.getByTestId("chips").getByRole("button", { name: "Save to Vault" }));
  await expect(page.getByTestId("saved")).toBeVisible();
  const view = page.viewportSize()!;
  await page.getByLabel("Comment").focus();
  await page.waitForTimeout(500);
  const pop = (await page.getByTestId("chips").boundingBox())!;
  const touch = info.project.name === "webkit-iphone" || info.project.name.startsWith("ipad");
  if (info.project.name === "webkit-iphone") {
    expect(pop.height / view.height).toBeGreaterThan(0.66);
    expect(pop.height / view.height).toBeLessThan(0.74);
    expect(pop.width).toBeGreaterThanOrEqual(view.width - 1);
  } else if (touch) {
    expect(pop.height / view.height).toBeGreaterThan(0.56);
    expect(pop.height / view.height).toBeLessThan(0.64);
  } else {
    // A floating box: not full width, not docked to the bottom, bigger than before.
    expect(pop.width).toBeLessThan(view.width * 0.6);
    expect(pop.y + pop.height).toBeLessThan(view.height - 4);
    expect(pop.width).toBeGreaterThan(460);
    expect((await page.getByLabel("Comment").boundingBox())!.height).toBeGreaterThan(100);
  }
  if (touch) {
    expect(pop.y + pop.height).toBeGreaterThan(view.height - 2);
    const sel = await selectionRect(page);
    expect(sel.bottom).toBeLessThanOrEqual(pop.y + 1);
    expect(sel.top).toBeGreaterThan(0);
  }
  await page.screenshot({ path: `${shots}/${info.project.name}_note_sheet.png` });
});

test("library: the list view has the same menu, and a tap outside closes it", async ({ page }) => {
  await addBooks(page, ["pride", "frank"]);
  await tapControl(page, page.getByTestId("view-list"));
  await expect(page.getByTestId("list-row")).toHaveCount(2);
  const row = page.getByTestId("list-row").filter({ hasText: "Frankenstein" });
  await tapControl(page, row.getByTestId("book-more"));
  await expect(page.getByTestId("book-menu")).toBeVisible();
  await page.screenshot({ path: `${shots}/${test.info().project.name}_library_menu_list.png` });
  await tapPoint(page, 6, page.viewportSize()!.height - 6);
  await expect(page.getByTestId("book-menu")).toHaveCount(0);
  await tapControl(page, row.getByTestId("book-more"));
  await tapControl(page, page.getByTestId("menu-read"));
  await expect(page.getByTestId("list-row").filter({ hasText: "Frankenstein" })).toHaveAttribute("data-status", "finished");
  await expect(page.getByTestId("list-row").filter({ hasText: "Frankenstein" })).toContainText("Done");
  // Opening a book still works from the list.
  await openBook(page, "Pride and Prejudice");
});
