// Live check (hosted app, throwaway browser: sync and file traffic is blocked so nothing reaches the store).
import { expect, test } from "playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { makeEpub } from "../tests/fixture";
import { mockAi, openBook } from "./helpers";
test.skip(process.env.SWIPE_LIVE !== "1", "live only");
test.use({ serviceWorkers: "block", hasTouch: true, storageState: "test-results/live-state.json" });
mkdirSync("e2e/fixtures", { recursive: true });
writeFileSync("e2e/fixtures/live-v.epub", makeEpub({ title: "Live Check", author: "T", chapters: 2, paragraphs: 14 }));

test("live: version, headers, swipe-only, curl default", async ({ page }, info) => {
  await page.route(/\/api\/(sync|files)/, (route) => route.abort());
  await mockAi(page);
  await page.goto("/");
  const meta = await page.evaluate(async () => {
    const v = await (await fetch("/api/version")).json();
    const sw = await (await fetch("/sw.js")).text();
    const html = await fetch("/");
    return { version: v.version, cache: /vellum-shell-v(\d+)/.exec(sw)?.[1], htmlCache: html.headers.get("cache-control"), swCache: (await fetch("/sw.js")).headers.get("cache-control") };
  });
  console.log("LIVE", info.project.name, JSON.stringify(meta));
  expect(meta.cache).toBe(String(meta.version));
  expect(meta.htmlCache).toBe("no-cache");
  await page.goto("/settings");
  await expect(page.getByTestId("app-version")).toHaveText(`Version ${meta.version}`);
  await page.goto("/");
  await page.evaluate(() => indexedDB.deleteDatabase("vellum"));
  await page.reload();
  await page.setInputFiles("input[type=file]", ["e2e/fixtures/live-v.epub"]);
  await openBook(page, "Live Check");
  await page.waitForTimeout(2000);
  const label = page.getByTestId("page-label");
  const turnStyle = await page.evaluate(() => localStorage.getItem("vellum:page-turn"));
  const tapTurns = await (async () => {
    for (let i = 0; i < 6; i++) { await page.touchscreen.tap(700 > (page.viewportSize()?.width || 0) ? (page.viewportSize()!.width - 20) : 720, 500); await page.waitForTimeout(80); }
    await page.waitForTimeout(400);
    return (await label.textContent()) !== "Page 1";
  })();
  await page.evaluate(async () => {
    const doc = (document.querySelector("iframe[data-testid=page]") as HTMLIFrameElement).contentDocument!;
    const w = doc.documentElement.clientWidth, t = doc.getElementById("flow")!;
    const p = (x: number) => ({ pointerType: "touch", isPrimary: true, pointerId: 61, bubbles: true, cancelable: true, clientX: x, clientY: 500 });
    t.dispatchEvent(new PointerEvent("pointerdown", p(w * 0.9)));
    for (let i = 1; i <= 12; i++) { await new Promise((r) => requestAnimationFrame(r)); t.dispatchEvent(new PointerEvent("pointermove", p(w * (0.9 - 0.04 * i)))); }
  });
  const curling = await page.evaluate(() => document.querySelector("[data-testid=curl-fx]")?.classList.contains("on") ?? false);
  await page.evaluate(() => { const doc = (document.querySelector("iframe[data-testid=page]") as HTMLIFrameElement).contentDocument!; doc.getElementById("flow")!.dispatchEvent(new PointerEvent("pointerup", { pointerType: "touch", isPrimary: true, pointerId: 61, bubbles: true, clientX: 100, clientY: 500 })); });
  await expect(label).toHaveText("Page 2");
  console.log("LIVE", info.project.name, JSON.stringify({ turnStyle, tapTurns, curling, touchAction: await page.evaluate(() => getComputedStyle(document.documentElement).touchAction) }));
});
