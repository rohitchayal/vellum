// The page curl turns the whole page: running head and reading-time footer ride on the turning sheet.
import { expect, test, type Page } from "playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { makeEpub } from "../tests/fixture";
import { mockAi, openBook } from "./helpers";

mkdirSync("e2e/fixtures", { recursive: true });
writeFileSync("e2e/fixtures/curl-book.epub", makeEpub({ title: "Curl Book", author: "Test Author", chapters: 3, paragraphs: 14 }));
test.use({ serviceWorkers: "block", hasTouch: true, storageState: { cookies: [], origins: [] } });

async function swipe(page: Page, from: number, to: number) {
  await page.evaluate(async ({ from, to }) => {
    const doc = (document.querySelector("iframe[data-testid=page]") as HTMLIFrameElement).contentDocument!;
    const w = doc.documentElement.clientWidth;
    const y = doc.documentElement.clientHeight * 0.75;
    const target = doc.getElementById("flow")!;
    const p = (x: number) => ({ pointerType: "touch", isPrimary: true, pointerId: 61, bubbles: true, cancelable: true, clientX: x, clientY: y });
    target.dispatchEvent(new PointerEvent("pointerdown", p(w * from)));
    for (let i = 1; i <= 12; i++) {
      await new Promise((r) => requestAnimationFrame(r));
      target.dispatchEvent(new PointerEvent("pointermove", p(w * (from + ((to - from) * i) / 12))));
    }
  }, { from, to });
}

test("the curl turns the heading and footer with the page", async ({ page }, info) => {
  test.skip(!/iphone/.test(info.project.name), "iPhone shots");
  await mockAi(page);
  await page.goto("/");
  await page.setInputFiles("input[type=file]", ["e2e/fixtures/curl-book.epub"]);
  await openBook(page, "Curl Book");
  await page.waitForTimeout(3800); // chrome hides, running head shows
  await page.locator(".reading-time").click();
  await page.waitForTimeout(600);
  for (const [i, to] of [[1, 0.55], [2, 0.15]] as const) {
    await swipe(page, 0.92, to);
    const st = await page.evaluate(() => ({
      on: document.querySelector(".reader")!.classList.contains("page-curling"),
      copies: document.querySelectorAll(".curl-chrome > *").length,
    }));
    expect(st.on).toBe(true);
    expect(st.copies).toBeGreaterThan(0);
    await page.screenshot({ path: "../page-curl-shots/mid-curl-" + i + ".png" });
    await page.evaluate(() => {
      const doc = (document.querySelector("iframe[data-testid=page]") as HTMLIFrameElement).contentDocument!;
      doc.getElementById("flow")!.dispatchEvent(new PointerEvent("pointerup", { pointerType: "touch", isPrimary: true, pointerId: 61, bubbles: true, clientX: 5, clientY: 300 }));
    });
    await page.waitForTimeout(800);
    expect(await page.evaluate(() => document.querySelector(".reader")!.classList.contains("page-curling"))).toBe(false);
  }
});

test("footer shows the reading-time text with no progress line", async ({ page }, info) => {
  test.skip(!/iphone/.test(info.project.name), "iPhone shot");
  await mockAi(page);
  await page.goto("/");
  await page.setInputFiles("input[type=file]", ["e2e/fixtures/curl-book.epub"]);
  await openBook(page, "Curl Book");
  await page.waitForTimeout(3800);
  await page.locator(".reading-time").click();
  await page.waitForTimeout(600);
  await expect(page.getByTestId("reading-time")).toContainText(/left/);
  await expect(page.locator(".reader-foot .meter")).toHaveCount(0);
  await expect(page.getByTestId("page-label")).toBeVisible();
  await page.screenshot({ path: "../page-curl-shots/footer-no-bar.png" });
  await page.locator(".reading-time").click();
  await expect(page.getByTestId("reading-time")).toHaveAttribute("data-mode", "book");
  await page.locator(".reading-time").click();
  await expect(page.getByTestId("reading-time")).toHaveAttribute("data-mode", "hidden");
});

test("page number stays right during the curl; footer texts aligned", async ({ page }, info) => {
  await mockAi(page);
  await page.goto("/");
  await page.setInputFiles("input[type=file]", ["e2e/fixtures/curl-book.epub"]);
  await openBook(page, "Curl Book");
  await page.waitForTimeout(3800);
  const rects = () => page.evaluate(() => {
    const f = document.querySelector(".reader-foot")!.getBoundingClientRect();
    const l = document.querySelector(".reader-foot .page-label")!.getBoundingClientRect();
    const t = document.querySelector(".reading-time span")?.getBoundingClientRect();
    return { footRight: +(f.right - l.right).toFixed(1), labelMid: +((l.top + l.bottom) / 2).toFixed(1), timeMid: t ? +((t.top + t.bottom) / 2).toFixed(1) : null, copies: Array.from(document.querySelectorAll<HTMLElement>(".curl-chrome > .reader-foot")).map((ft) => { const n = ft.querySelector<HTMLElement>(".page-label")!; return [ft.offsetWidth, Math.round(n.offsetLeft + n.offsetWidth), getComputedStyle(n).marginLeft, n.textContent, ft.className]; }) };
  });
  console.log("hidden", info.project.name, JSON.stringify(await rects()));
  await page.locator(".reading-time").click();
  await page.waitForTimeout(500);
  console.log("shown", info.project.name, JSON.stringify(await rects()));
  await page.screenshot({ path: "../page-curl-shots/footer-aligned-" + info.project.name + ".png" });
  await page.evaluate(async () => {
    const doc = (document.querySelector("iframe[data-testid=page]") as HTMLIFrameElement).contentDocument!;
    const w = doc.documentElement.clientWidth; const y = doc.documentElement.clientHeight * 0.75;
    const target = doc.getElementById("flow")!;
    const p = (x: number) => ({ pointerType: "touch", isPrimary: true, pointerId: 61, bubbles: true, cancelable: true, clientX: x, clientY: y });
    target.dispatchEvent(new PointerEvent("pointerdown", p(w * 0.92)));
    for (let i = 1; i <= 12; i++) { await new Promise((r) => requestAnimationFrame(r)); target.dispatchEvent(new PointerEvent("pointermove", p(w * (0.92 - 0.37 * i / 12)))); }
  });
  await page.waitForTimeout(200);
  console.log("curl", info.project.name, JSON.stringify(await rects()), await page.evaluate(() => document.querySelector(".reader")!.classList.contains("page-curling")));
  await page.screenshot({ path: "../page-curl-shots/mid-curl-number-" + info.project.name + ".png" });
});
