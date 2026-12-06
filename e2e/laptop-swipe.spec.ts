// Laptop: a two-finger trackpad swipe (horizontal wheel) moves the page with the fingers and turns it; a vertical
// scroll does nothing in a book; arrow keys and clicks still turn; a click while a popup is open only closes it.
import { expect, test, type Page } from "playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { makeEpub } from "../tests/fixture";
import { highlightCount, mockAi, openBook, select } from "./helpers";

mkdirSync("e2e/fixtures", { recursive: true });
writeFileSync("e2e/fixtures/laptop-book.epub", makeEpub({ title: "Laptop Book", author: "Test Author", chapters: 3, paragraphs: 14 }));
test.use({ serviceWorkers: "block", ...(process.env.SWIPE_LIVE === "1" ? { storageState: "test-results/live-state.json" } : {}) });

const label = (page: Page) => page.getByTestId("page-label");
const chapter = (page: Page) => page.locator(".chapter");
const flowX = (page: Page) => page.evaluate(() => {
  const doc = document.querySelector("iframe")!.contentDocument!;
  return new DOMMatrix(getComputedStyle(doc.getElementById("flow")!).transform).m41;
});
/** A trackpad push: `n` wheel events of `dx`/`dy` px a frame apart (like macOS sends them). */
async function push(page: Page, dx: number, dy: number, n: number) {
  for (let i = 0; i < n; i++) { await page.mouse.wheel(dx, dy); await page.waitForTimeout(16); }
}

test("laptop: a trackpad swipe slides the page; vertical scroll does nothing; a click with a popup open only closes it", async ({ page }, info) => {
  test.skip(!/^(chromium|webkit)$/.test(info.project.name), "laptop layouts");
  await mockAi(page);
  if (process.env.SWIPE_LIVE === "1") await page.route(/\/api\/(sync|files)/, (route) => route.abort());
  await page.goto("/");
  await page.evaluate(() => indexedDB.deleteDatabase("vellum"));
  await page.reload();
  await page.setInputFiles("input[type=file]", ["e2e/fixtures/laptop-book.epub"]);
  await openBook(page, "Laptop Book");
  await expect(label(page)).toHaveText("Page 1");
  const box = (await page.locator("iframe[data-testid=page]").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);

  // Vertical: nothing moves, nothing scrolls, no turn.
  await push(page, 0, 60, 10);
  await page.waitForTimeout(400);
  await expect(label(page)).toHaveText("Page 1");
  expect(await page.evaluate(() => ({ win: window.scrollY, top: document.querySelector("iframe")!.contentDocument!.getElementById("scroller")!.scrollTop }))).toEqual({ win: 0, top: 0 });
  expect(await flowX(page)).toBe(0);

  // A small push follows the fingers, then springs back.
  await push(page, 6, 0, 4);
  expect(await flowX(page)).toBeLessThan(-10);
  await page.waitForTimeout(600);
  expect(await flowX(page)).toBe(0);
  await expect(label(page)).toHaveText("Page 1");

  // A real swipe turns one page (its momentum does not turn more).
  await push(page, 40, 0, 6);
  await push(page, 20, 0, 10); // momentum
  await page.waitForTimeout(700);
  await expect(label(page)).toHaveText("Page 2");
  expect(await flowX(page)).toBe(0);
  // Back the other way.
  await push(page, -40, 0, 8);
  await page.waitForTimeout(700);
  await expect(label(page)).toHaveText("Page 1");

  // Keys and clicks still turn at once.
  await page.keyboard.press("ArrowRight");
  await expect(label(page)).toHaveText("Page 2");
  await page.mouse.click(box.x + box.width * 0.95, box.y + box.height * 0.5);
  await expect(label(page)).toHaveText("Page 3");
  await page.keyboard.press("ArrowLeft");
  await expect(label(page)).toHaveText("Page 2");

  // A click with the popup open only closes it.
  await select(page, "acknowledged");
  const chips = page.getByTestId("chips");
  await expect(chips.getByRole("button", { name: "Meaning" })).toBeVisible();
  const pop = (await chips.boundingBox())!;
  const x = pop.x > box.x + box.width / 2 ? box.x + box.width * 0.05 : box.x + box.width * 0.95;
  await page.mouse.click(x, box.y + box.height * 0.9);
  await expect(chips).toHaveCount(0);
  await page.waitForTimeout(400);
  await expect(label(page)).toHaveText("Page 2");
  expect(await highlightCount(page)).toBe(0);

  // Swipe across into the next chapter: it slides in and the chrome stays away.
  for (let i = 0; i < 40 && /Chapter 1/.test((await chapter(page).textContent()) || ""); i++) {
    await push(page, 40, 0, 6);
    await page.waitForTimeout(500);
  }
  await expect(chapter(page)).toHaveText("Chapter 2");
  await expect(label(page)).toHaveText("Page 1");
  await page.waitForTimeout(500);
  await expect(label(page)).toHaveText("Page 1");
  expect(await flowX(page)).toBe(0);
});
