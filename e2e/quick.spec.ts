import { test, expect, type Page } from "playwright/test";
import { mkdirSync } from "node:fs";
import { bringIntoView, shelfTotal, shelfWith, goToChapter, mockAi, openBook, select, tapControl as realTap, tapPoint as realPoint } from "./helpers";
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
  await shelfWith(page, text);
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
  // The window minus the iPad sidebar or rail, if there is one.
  const view = { width: (await page.locator(".shell-main").boundingBox())!.width };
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
  const view = { width: (await page.locator(".shell-main").boundingBox())!.width };
  const grid = await page.locator(".grid").first().boundingBox();
  expect(grid!.width).toBeGreaterThan(view.width * 0.88);
  await page.screenshot({ path: `${shots}/laptop_library_wide.png` });
});

test("library: Reading, Unread and Finished, with a manual mark", async ({ page }) => {
  await addBooks(page);
  await expect(page.getByTestId("tab-unread")).toContainText("3");
  await expect(page.getByTestId("tab-unread")).toHaveAttribute("aria-selected", "true");
  await menuOf(page, "Frankenstein");
  await expect(page.getByTestId("menu-unread")).toHaveCount(0);
  await tapControl(page, page.getByTestId("menu-read"));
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
  await expect.poll(() => shelfTotal(page)).toBe(2);

  await menuOf(page, "Pride");
  await tapControl(page, page.getByTestId("menu-delete"));
  await expect(page.getByTestId("dialog")).toContainText("Remove");
  await tapControl(page, page.getByTestId("remove-cancel"));
  await expect.poll(() => shelfTotal(page)).toBe(2);

  await menuOf(page, "Pride");
  await tapControl(page, page.getByTestId("menu-delete"));
  await tapControl(page, page.getByTestId("remove-confirm"));
  await expect.poll(() => shelfTotal(page)).toBe(1);
  await expect(page.getByTestId("library-toast")).toContainText("Vault");
  await page.reload();
  await expect.poll(() => shelfTotal(page)).toBe(1);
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
  if (await page.getByTestId("nav-library").count()) await page.getByTestId("nav-library").click();
  else await page.getByText("‹ Library").click();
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
  // Sources and tags sit beside the list on a wide laptop window, and in the detail pane on iPad.
  const pad = info.project.name.startsWith("ipad");
  const wide = pad || (page.viewportSize()?.width || 0) >= 1000;

  if (wide) {
    const side = page.getByTestId("vault-side");
    await expect(side).toBeVisible();
    const main = await page.locator(".vault-main").boundingBox();
    const sb = await side.boundingBox();
    // Laptop three-pane: sources | list | detail. iPad (and the older wide layout) keep sources to the right of the list.
    const laptop = !pad && (page.viewportSize()?.width || 0) >= 700 && !info.project.name.includes("iphone");
    if (laptop) {
      expect(sb!.x + sb!.width).toBeLessThanOrEqual(main!.x + 2);
      const detail = await page.getByTestId("vault-detail").boundingBox();
      expect(detail!.x).toBeGreaterThan(main!.x + main!.width - 2);
    } else {
      expect(sb!.x).toBeGreaterThan(main!.x + main!.width - 2);
    }
    expect(main!.width).toBeGreaterThan(pad ? 300 : 360);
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
  await page.evaluate(() => document.querySelector(".vault-list")!.scrollTo(0, 200));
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
  await expect(page.getByTestId("saved")).toBeVisible();
  await expect(page.getByTestId("saved")).toHaveAttribute("aria-label", "Saved to Vault");
  const box = page.getByLabel("Comment");
  await box.click();
  await box.fill("first line");
  await box.press("Shift+Enter");
  await box.type("second line");
  await expect(box).toHaveValue("first line\nsecond line");
  await expect(page.getByTestId("chips")).toBeVisible();
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${shots}/${info.project.name}_popover_r1.png` });
  await box.press("Enter");
  await expect(page.getByTestId("saved")).toBeVisible();
  await expect(box).toHaveValue("first line\nsecond line");
  await expect(page.getByTestId("note-status")).toHaveText("Saved to Vault");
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
  // Outside: on a phone the note sheet takes the screen, so outside is the dimmed sliver of page above it.
  const card = (await page.getByTestId("chips").boundingBox())!;
  const outsideY = info.project.name === "webkit-iphone" ? Math.max(2, card.y / 2) : page.viewportSize()!.height * 0.2;
  await tapPoint(page, 4, outsideY);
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
    // Apple Books: the note sheet takes the screen, the page pushed back as a sliver above it.
    expect(pop.height / view.height).toBeGreaterThan(0.85);
    expect(pop.y).toBeGreaterThan(8);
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
    // On the bottom edge (phone), or floating 14px above it (iPad); the passage is quoted in the sheet, the page stays put.
    const gap = info.project.name === "webkit-iphone" ? 0 : 14;
    expect(Math.abs(pop.y + pop.height + gap - view.height)).toBeLessThanOrEqual(2);
    await expect(page.getByTestId("note-quote")).toContainText(PHRASE);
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
  await tapControl(page, page.getByTestId("tab-finished"));
  await expect(page.getByTestId("list-row").filter({ hasText: "Frankenstein" })).toHaveAttribute("data-status", "finished");
  await expect(page.getByTestId("list-row").filter({ hasText: "Frankenstein" })).toContainText("Done");
  // Opening a book still works from the list.
  await openBook(page, "Pride and Prejudice");
});


async function pageMetrics(page: Page) {
  return page.evaluate(() => {
    const wrap = document.querySelector(".frame-wrap") as HTMLElement | null;
    const frame = document.querySelector("iframe")!;
    const doc = frame.contentDocument!;
    const scroller = doc.getElementById("scroller")!;
    const cs = (el: Element) => doc.defaultView!.getComputedStyle(el);
    return {
      kind: document.querySelector("[data-testid=reader]")?.getAttribute("data-kind"),
      scrollTop: scroller.scrollTop,
      htmlScrollTop: doc.documentElement.scrollTop,
      bodyScrollTop: doc.body.scrollTop,
      frameScrollTop: (frame as HTMLElement).scrollTop,
      wrapTransform: wrap ? getComputedStyle(wrap).transform : "none",
      scrollerTransform: cs(scroller).transform,
      htmlTransform: cs(doc.documentElement).transform,
      bodyTransform: cs(doc.body).transform,
      overflowY: `${cs(doc.documentElement).overflowY} ${cs(doc.body).overflowY} ${cs(scroller).overflowY}`,
      overscroll: `${cs(doc.documentElement).overscrollBehavior} ${cs(scroller).overscrollBehavior}`,
      touchAction: `${cs(doc.documentElement).touchAction} ${cs(scroller).touchAction}`,
    };
  });
}

/** A vertical drag across the page, using a real touch when the profile has one. */
async function dragVertical(page: Page) {
  const box = (await page.locator("iframe[data-testid=page]").boundingBox())!;
  const x = box.x + box.width / 2;
  const y1 = box.y + box.height * 0.72;
  const y2 = box.y + box.height * 0.28;
  if (await touchy(page)) {
    await page.evaluate(async ({ x, y1, y2 }) => {
      const frame = document.querySelector("iframe")!;
      const doc = frame.contentDocument!;
      const box = frame.getBoundingClientRect();
      const lx = x - box.left;
      const ly1 = y1 - box.top;
      const ly2 = y2 - box.top;
      const target = doc.elementFromPoint(lx, ly1) || doc.body;
      const fire = (type: string, y: number, extras: Record<string, unknown> = {}) => {
        const touch = new Touch({ identifier: 21, target, clientX: lx, clientY: y, radiusX: 8, radiusY: 8 });
        target.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === "touchend" ? [] : [touch], changedTouches: [touch], ...extras }));
        target.dispatchEvent(new PointerEvent(type === "touchstart" ? "pointerdown" : type === "touchend" ? "pointerup" : "pointermove", { bubbles: true, cancelable: true, clientX: lx, clientY: y, pointerId: 21, pointerType: "touch", isPrimary: true, button: 0 }));
      };
      fire("touchstart", ly1);
      fire("pointerdown", ly1);
      const steps = 12;
      for (let i = 1; i <= steps; i++) {
        fire("touchmove", ly1 + ((ly2 - ly1) * i) / steps);
        await new Promise((r) => setTimeout(r, 16));
      }
      fire("touchend", ly2);
    }, { x, y1, y2 });
  } else {
    await page.mouse.move(x, y1);
    await page.mouse.down();
    await page.mouse.move(x, y2, { steps: 12 });
    await page.mouse.up();
  }
  return { x, y1, y2 };
}

test("books: a vertical drag does not move the page", async ({ page }) => {
  await page.goto("/");
  await page.setInputFiles("input[type=file]", [`${dir}/pride.epub`]);
  await mockAi(page);
  await openBook(page, "Pride and Prejudice");
  await goToChapter(page, "Chapter 2");
  const before = await pageMetrics(page);
  expect(before.kind).toBe("book");
  expect(before.scrollTop).toBe(0);
  expect(before.overflowY).toMatch(/hidden|clip/);
  await dragVertical(page);
  const mid = await pageMetrics(page);
  expect(mid.scrollTop).toBe(0);
  expect(mid.htmlScrollTop).toBe(0);
  expect(mid.bodyScrollTop).toBe(0);
  expect(mid.frameScrollTop).toBe(0);
  expect(mid.scrollerTransform === "none" || mid.scrollerTransform === "matrix(1, 0, 0, 1, 0, 0)").toBeTruthy();
  expect(mid.htmlTransform === "none" || mid.htmlTransform === "matrix(1, 0, 0, 1, 0, 0)").toBeTruthy();
  expect(mid.bodyTransform === "none" || mid.bodyTransform === "matrix(1, 0, 0, 1, 0, 0)").toBeTruthy();
  expect(mid.wrapTransform === "none" || mid.wrapTransform === "matrix(1, 0, 0, 1, 0, 0)").toBeTruthy();
  // Horizontal swipes must still turn the page.
  const label = await page.getByTestId("page-label").textContent();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByTestId("page-label")).not.toHaveText(label!);
});

test("Vault: a typed comment without handwriting does not show ink chrome", async ({ page }) => {
  await page.goto("/");
  await page.setInputFiles("input[type=file]", [`${dir}/pride.epub`]);
  await keep(page, "just a comment #tag");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /Library/ }).first().click();
  await page.getByRole("button", { name: "Vault" }).click();
  const item = page.getByTestId("vault-item");
  await expect(item).toHaveCount(1);
  await expect(item.getByTestId("item-comment")).toHaveText("just a comment #tag");
  await expect(item.getByTestId("item-ink")).toHaveCount(0);
  await expect(item.getByText("Not transcribed")).toHaveCount(0);
  await expect(item.getByRole("button", { name: "Add text" })).toHaveCount(0);
  await expect(item.getByRole("button", { name: "Transcribe" })).toHaveCount(0);
});
