// iPad: while a word's popup (or any selection) is open, a tap on the page only closes it, never turns the page.
// A lookup leaves no colour behind and keeps nothing: yellow is only for passages saved to the Vault.
import { expect, test, type Page } from "playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { makeEpub } from "../tests/fixture";
import { highlightCount, mockAi, openBook, select } from "./helpers";

mkdirSync("e2e/fixtures", { recursive: true });
writeFileSync("e2e/fixtures/popup-book.epub", makeEpub({ title: "Popup Book", author: "Test Author", chapters: 3, paragraphs: 14 }));
test.use({ serviceWorkers: "block", hasTouch: true, ...(process.env.SWIPE_LIVE === "1" ? { storageState: "test-results/live-state.json" } : {}) });

const label = (page: Page) => page.getByTestId("page-label");
const tint = (page: Page) => page.evaluate(() => {
  const view = document.querySelector("iframe")!.contentWindow as unknown as { CSS?: { highlights?: { get: (name: string) => { size: number } | undefined } } };
  return { kept: view.CSS?.highlights?.get("vellum")?.size || 0, sel: view.CSS?.highlights?.get("vellum-sel")?.size || 0 };
});
const storedHighlights = (page: Page) => page.evaluate(() => new Promise<number>((resolve) => {
  const open = indexedDB.open("vellum");
  open.onsuccess = () => {
    const db = open.result;
    if (!db.objectStoreNames.contains("highlights")) { resolve(0); return; }
    const req = db.transaction("highlights").objectStore("highlights").count();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(-1);
  };
  open.onerror = () => resolve(-1);
}));

/** A finger tap inside the page (synthetic touch pointers and the click that follows, as iOS sends them). */
async function tapPage(page: Page, fx: number) {
  await page.evaluate(async (fx) => {
    const doc = document.querySelector("iframe")!.contentDocument!;
    const x = doc.documentElement.clientWidth * fx;
    // Tap the page, not the popup: pick a height whose spot (in the app's coordinates) is clear of any open popup.
    const frame = document.querySelector("iframe")!.getBoundingClientRect();
    const pop = document.querySelector("[data-testid=chips]")?.getBoundingClientRect();
    const clear = (fy: number) => { if (!pop) return true; const ox = frame.left + x, oy = frame.top + doc.documentElement.clientHeight * fy; return ox < pop.left - 8 || ox > pop.right + 8 || oy < pop.top - 8 || oy > pop.bottom + 8; };
    const y = doc.documentElement.clientHeight * ([0.5, 0.88, 0.12, 0.7, 0.3].find(clear) ?? 0.5);
    const target = doc.elementFromPoint(x, y) || doc.body;
    const init = { pointerType: "touch", isPrimary: true, pointerId: 41, bubbles: true, cancelable: true, clientX: x, clientY: y };
    target.dispatchEvent(new PointerEvent("pointerdown", init));
    await new Promise((r) => setTimeout(r, 40));
    target.dispatchEvent(new PointerEvent("pointerup", init));
    await new Promise((r) => setTimeout(r, 30));
    target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: x, clientY: y, detail: 1 }));
  }, fx);
}

test("a tap with the meaning popup open only closes it; the lookup leaves no colour and keeps nothing", async ({ page }, info) => {
  test.skip(!/ipad|iphone/.test(info.project.name), "touch layouts");
  await mockAi(page);
  // Against the hosted app: nothing may reach the store (the test book stays in this throwaway browser).
  if (process.env.SWIPE_LIVE === "1") await page.route(/\/api\/(sync|files)/, (route) => route.abort());
  await page.goto("/");
  await page.evaluate(() => indexedDB.deleteDatabase("vellum"));
  await page.reload();
  await page.setInputFiles("input[type=file]", ["e2e/fixtures/popup-book.epub"]);
  await openBook(page, "Popup Book");
  await page.keyboard.press("ArrowRight");
  await expect(label(page)).toHaveText("Page 2");
  for (const [fx, name] of [[0.92, "forward"], [0.06, "back"], [0.5, "middle"]] as const) {
    await select(page, "acknowledged");
    const chips = page.getByTestId("chips");
    await expect(chips.getByRole("button", { name: "Meaning" })).toBeVisible();
    await chips.getByRole("button", { name: "Meaning" }).click();
    await expect(page.getByTestId("inline-answer")).toBeVisible();
    await page.waitForTimeout(600); // the native range has collapsed into the app's own tint
    expect((await tint(page)).sel).toBe(1);
    expect((await tint(page)).kept).toBe(0);
    await tapPage(page, fx);
    await expect(chips).toHaveCount(0);
    await page.waitForTimeout(450);
    await expect(label(page), `a ${name} tap with the popup open`).toHaveText("Page 2");
    expect(await tint(page)).toEqual({ kept: 0, sel: 0 });
  }
  // Nothing open: the edge tap turns the page again (on touch screens only a swipe turns, so the tap just shows the bar).
  await tapPage(page, 0.92);
  if (/ipad|iphone/.test(test.info().project.name)) { await page.waitForTimeout(450); await expect(label(page)).toHaveText("Page 2"); }
  else await expect(label(page)).toHaveText("Page 3");
  expect(await highlightCount(page)).toBe(0);
  expect(await storedHighlights(page)).toBe(0);
  // The transient tint is not the kept (yellow) colour.
  const css = await page.evaluate(() => document.querySelector("iframe")!.contentDocument!.getElementById("vellum-prefs")!.textContent || "");
  const kept = (css.match(/::highlight\(vellum\)\{background:([^;]+);/) || [])[1];
  const sel = (css.match(/::highlight\(vellum-sel\)\{background:([^;]+);/) || [])[1];
  expect(kept).toBeTruthy();
  expect(sel).toBeTruthy();
  expect(sel).not.toContain(kept!);
});
