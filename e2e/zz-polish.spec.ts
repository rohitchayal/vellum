import { test, expect, type Page } from "playwright/test";
import { mockAi, openBook } from "./helpers";
test.use({ serviceWorkers: "block", hasTouch: true });
test.skip(!process.env.POLISH, "screenshots for design review only");
const out = "/workspace/ereaders/scratch/swipe-shots/v42";
async function hold(page: Page, from: number, to: number) {
  await page.evaluate(async ({ from, to }) => {
    const doc = (document.querySelector("iframe[data-testid=page]") as HTMLIFrameElement).contentDocument!;
    const w = doc.documentElement.clientWidth, y = doc.documentElement.clientHeight * 0.6;
    const t = doc.getElementById("flow")!;
    const p = (x: number) => ({ pointerType: "touch", isPrimary: true, pointerId: 61, bubbles: true, cancelable: true, clientX: x, clientY: y });
    t.dispatchEvent(new PointerEvent("pointerdown", p(w * from)));
    for (let i = 1; i <= 12; i++) { await new Promise((r) => requestAnimationFrame(r)); t.dispatchEvent(new PointerEvent("pointermove", p(w * (from + ((to - from) * i) / 12)))); }
  }, { from, to });
}
const up = (page: Page) => page.evaluate(() => { const doc = (document.querySelector("iframe[data-testid=page]") as HTMLIFrameElement).contentDocument!; doc.getElementById("flow")!.dispatchEvent(new PointerEvent("pointercancel", { pointerType: "touch", isPrimary: true, pointerId: 61, bubbles: true, clientX: 300, clientY: 300 })); });
for (const theme of ["day", "night"]) test(`curl ${theme}`, async ({ page }, info) => {
  test.skip(!/ipad|iphone/.test(info.project.name));
  await mockAi(page);
  await page.goto("/");
  await page.evaluate(() => { indexedDB.deleteDatabase("vellum"); localStorage.clear(); });
  await page.reload();
  await page.setInputFiles("input[type=file]", ["e2e/fixtures/pride.epub"]);
  await openBook(page, "Pride and Prejudice");
  if (theme === "night") { await page.getByRole("button", { name: "Aa" }).click(); await page.getByRole("radio", { name: "Dark", exact: true }).click(); await page.keyboard.press("Escape"); await page.getByTestId("settings-backdrop").click({ force: true, timeout: 1500 }).catch(() => undefined); }
  await page.waitForTimeout(1500);
  for (const [a, b, n] of [[0.95, 0.75, "early"], [0.95, 0.4, "mid"], [0.95, 0.05, "late"]] as const) {
    await hold(page, a, b); await page.screenshot({ path: `${out}/${info.project.name}-${theme}-fwd-${n}.png` }); await up(page); await page.waitForTimeout(700);
  }
  // Back curls need a page behind: turn once (a full swipe) first.
  await hold(page, 0.95, 0.1); await page.evaluate(() => { const doc = (document.querySelector("iframe[data-testid=page]") as HTMLIFrameElement).contentDocument!; doc.getElementById("flow")!.dispatchEvent(new PointerEvent("pointerup", { pointerType: "touch", isPrimary: true, pointerId: 61, bubbles: true, clientX: 60, clientY: 300 })); });
  await page.waitForTimeout(1200);
  await hold(page, 0.05, 0.55); await page.screenshot({ path: `${out}/${info.project.name}-${theme}-back-mid.png` }); await up(page); await page.waitForTimeout(700);
  await expect(page.getByTestId("page-label")).toBeVisible();
});
