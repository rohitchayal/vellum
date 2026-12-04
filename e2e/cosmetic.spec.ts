import { expect, test, type Page, type TestInfo } from "playwright/test";
import { mkdirSync } from "node:fs";
import { bringIntoView, goToChapter, mockAi, openBook, select, selectionRect } from "./helpers";

const ROUND = process.env.COSMETIC_ROUND || "r1";
const shots = `/workspace/ereaders/shots/cosmetic/${ROUND}`;
mkdirSync(shots, { recursive: true });
const PHRASE = "a single man in possession of a good fortune";
test.use({ serviceWorkers: "block" });

const settle = (page: Page) => page.waitForTimeout(450);
const slug = (info: TestInfo) => info.project.name.replace(/-/g, "_");
const touch = (info: TestInfo) => ["webkit-iphone", "ipad-mini", "ipad-mini-landscape"].includes(info.project.name);

async function openPride(page: Page) {
  await mockAi(page);
  await page.goto("/");
  await page.evaluate(() => indexedDB.deleteDatabase("vellum"));
  await page.reload();
  await page.setInputFiles("input[type=file]", ["e2e/fixtures/pride.epub"]);
  await openBook(page, "Pride and Prejudice");
  await goToChapter(page, "Chapter 2");
}

async function tapAt(page: Page, info: TestInfo, x: number, y: number) {
  if (touch(info)) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
}

async function keptCentre(page: Page) {
  return page.evaluate(() => {
    const frame = document.querySelector("iframe")!;
    const view = frame.contentWindow as unknown as { CSS: { highlights: Map<string, Set<Range>> } };
    const range = [...view.CSS.highlights.get("vellum")!][0];
    const rect = [...range.getClientRects()].find((r) => r.width > 1)!;
    const box = frame.getBoundingClientRect();
    return { x: box.left + rect.left + rect.width / 2, y: box.top + rect.top + rect.height / 2 };
  });
}

test("cosmetic tour: chips, answer X, kept menu, vault, brightness, companion", async ({ page }, info) => {
  test.setTimeout(120_000);
  const tag = slug(info);
  await openPride(page);

  await bringIntoView(page, PHRASE);
  await select(page, PHRASE);
  const pop = page.getByTestId("chips");
  await expect(pop).toBeVisible();
  await settle(page);
  const rect = await selectionRect(page);
  const box = (await pop.boundingBox())!;
  const gap = box.y >= rect.bottom ? box.y - rect.bottom : rect.top - (box.y + box.height);
  expect(gap).toBeGreaterThanOrEqual(0);
  expect(gap).toBeLessThan(48);
  expect(await pop.evaluate((e) => e.classList.contains("docked"))).toBe(false);
  await page.screenshot({ path: `${shots}/${tag}_chips.png` });

  await pop.getByRole("button", { name: "Learn more" }).click();
  await expect(page.getByTestId("inline-answer")).toBeVisible();
  await expect(page.getByTestId("close-answer")).toBeVisible();
  await expect(page.getByTestId("answer")).toContainText("Austen opens");
  await settle(page);
  await page.screenshot({ path: `${shots}/${tag}_answer_x.png` });
  await page.getByTestId("close-answer").click();
  await expect(page.getByTestId("inline-answer")).toHaveCount(0);
  await expect(pop).toBeVisible();

  await pop.getByRole("button", { name: "Save to Vault" }).click();
  await expect(page.getByTestId("saved")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(pop).toHaveCount(0);
  const at = await keptCentre(page);
  await tapAt(page, info, at.x, at.y);
  const menu = page.getByTestId("kept-menu");
  await expect(menu).toBeVisible();
  const menuBox = (await page.getByTestId("chips").boundingBox())!;
  const sel = await selectionRect(page);
  const overlaps = menuBox.y < sel.bottom - 1 && menuBox.y + menuBox.height > sel.top + 1;
  expect(overlaps, `kept menu covers the highlight (menu ${menuBox.y}-${menuBox.y + menuBox.height} vs ${sel.top}-${sel.bottom})`).toBe(false);
  await settle(page);
  await page.screenshot({ path: `${shots}/${tag}_kept_menu.png` });

  await menu.getByRole("menuitem", { name: "Delete" }).click();
  await expect(page.getByTestId("toast")).toContainText("Highlight deleted");
  await expect(page.getByTestId("kept-menu")).toHaveCount(0);
  await page.screenshot({ path: `${shots}/${tag}_delete_toast.png` });
  await page.getByTestId("toast-undo").click();

  await page.getByTestId("brightness-open").click();
  await expect(page.getByTestId("brightness-pop")).toBeVisible();
  await page.getByTestId("brightness-pop").getByLabel("Brightness").fill("35");
  await settle(page);
  await page.screenshot({ path: `${shots}/${tag}_reader_brightness.png` });
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("brightness-pop")).toHaveCount(0);
  await page.getByTestId("brightness-open").click();
  await page.getByTestId("brightness-pop").getByLabel("Brightness").fill("100");
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Companion" }).click();
  await expect(page.getByTestId("companion-close")).toBeVisible();
  await expect(page.getByTestId("companion-input")).toHaveAttribute("placeholder", "Ask…");
  await expect(page.getByText("Ask about this page")).toHaveCount(0);
  await settle(page);
  await page.screenshot({ path: `${shots}/${tag}_companion.png` });
  await page.getByTestId("companion-close").click();

  await page.getByLabel("Library").click();
  await expect(page.getByTestId("library")).toBeVisible();
  await expect(page.getByTestId("dimmer")).toHaveCount(0);
  await settle(page);
  await page.screenshot({ path: `${shots}/${tag}_library_undimmed.png` });

  await page.getByRole("button", { name: "Vault" }).click();
  await expect(page.getByTestId("vault")).toBeVisible();
  await expect(page.getByTestId("vault-filter")).toBeVisible();
  await expect(page.getByRole("button", { name: "Comments" })).toHaveCount(0);
  await settle(page);
  await page.screenshot({ path: `${shots}/${tag}_vault.png` });
  await page.getByTestId("vault-filter").click();
  await expect(page.getByRole("button", { name: "Comments" })).toBeVisible();
  await expect(page.getByLabel("Sort")).toBeVisible(); // Sort shares the Filter sheet
  await settle(page);
  await page.screenshot({ path: `${shots}/${tag}_vault_filters.png` });
});
