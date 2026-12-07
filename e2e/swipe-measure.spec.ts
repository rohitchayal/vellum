// Page-turn measurements on iPad (opt-in: SWIPE_MEASURE=1, SWIPE_OUT=<dir>). Synthetic touch pointers: Playwright has no swipe.
import { expect, test, type Page } from "playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { makeEpub } from "../tests/fixture";
import { mockAi, openBook } from "./helpers";

test.skip(process.env.SWIPE_MEASURE !== "1", "measurement run is opt-in (SWIPE_MEASURE=1)");
test.use({ serviceWorkers: "block", hasTouch: true, storageState: process.env.SWIPE_LIVE === "1" ? "test-results/live-state.json" : { cookies: [], origins: [] } });
test.setTimeout(180_000);

const OUT = process.env.SWIPE_OUT || "/workspace/ereaders/scratch/swipe-shots/run";
mkdirSync("e2e/fixtures", { recursive: true });
writeFileSync("e2e/fixtures/swipe-book.epub", makeEpub({ title: "Swipe Book", author: "Test Author", chapters: 4, paragraphs: 14 }));

async function recorder(page: Page, on: boolean) {
  return page.evaluate((on) => {
    const w = window as unknown as { __rec?: { frames: number[]; run: boolean; last: number } };
    if (on) {
      w.__rec = { frames: [], run: true, last: performance.now() };
      const tick = (now: number) => { const r = w.__rec!; if (!r.run) return; r.frames.push(now - r.last); r.last = now; requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
      return null;
    }
    const r = w.__rec!; r.run = false;
    const f = r.frames.slice(1).sort((a, b) => a - b);
    const mean = f.reduce((s, x) => s + x, 0) / Math.max(1, f.length);
    return { frames: f.length, meanMs: +mean.toFixed(2), p95Ms: +(f[Math.floor(f.length * 0.95)] || 0).toFixed(2), maxMs: +(f[f.length - 1] || 0).toFixed(2), over25: f.filter((x) => x > 25).length };
  }, on);
}

async function drag(page: Page, from: number, to: number, release = true, steps = 12) {
  await page.evaluate(async ({ from, to, release, steps }) => {
    const doc = document.querySelector("iframe")!.contentDocument!;
    const w = doc.documentElement.clientWidth;
    const init = { pointerType: "touch", isPrimary: true, pointerId: 23, bubbles: true, cancelable: true, clientY: 300 };
    doc.body.dispatchEvent(new PointerEvent("pointerdown", { ...init, clientX: w * from }));
    for (let i = 1; i <= steps; i++) {
      doc.body.dispatchEvent(new PointerEvent("pointermove", { ...init, clientX: w * (from + ((to - from) * i) / steps) }));
      await new Promise((r) => requestAnimationFrame(r));
    }
    if (release) doc.body.dispatchEvent(new PointerEvent("pointerup", { ...init, clientX: w * to }));
  }, { from, to, release, steps });
}

const label = (page: Page) => page.getByTestId("page-label");
/** The window is placed and shown (a boundary turn keeps the frame out of sight until then). */
const placed = (page: Page) => page.waitForFunction(() => { const f = document.querySelector("iframe") as HTMLIFrameElement; return f.style.visibility !== "hidden" && !document.querySelector("[data-testid=content-loading]"); });
const chromeShown = (page: Page) => page.evaluate(() => document.querySelector("[data-testid=reader-bar]")!.classList.contains("shown"));

test("measure iPad page turns", async ({ page }, info) => {
  const dir = `${OUT}/${info.project.name}`;
  mkdirSync(dir, { recursive: true });
  await mockAi(page);
  // TURN=curl|slide measures one page-turn style (default: the device's own).
  if (process.env.TURN) await page.addInitScript((turn) => { try { localStorage.setItem("vellum:page-turn", turn); } catch { /* opaque origin */ } }, process.env.TURN);
  // Against the hosted app: nothing may reach the store (the test book stays in this throwaway browser).
  if (process.env.SWIPE_LIVE === "1") await page.route(/\/api\/(sync|files)/, (route) => route.abort());
  await page.goto("/");
  await page.evaluate(() => indexedDB.deleteDatabase("vellum"));
  await page.reload();
  // Optional: measure in a given theme, with or without grain (SWIPE_THEME=dusk SWIPE_GRAIN=1).
  if (process.env.SWIPE_THEME) {
    await page.evaluate((patch) => new Promise<void>((done, fail) => {
      const open = indexedDB.open("vellum");
      open.onerror = () => fail(open.error);
      open.onsuccess = () => {
        const tx = open.result.transaction("kv", "readwrite");
        const kv = tx.objectStore("kv");
        const get = kv.get("settings");
        get.onsuccess = () => { kv.put({ ...(get.result || { fontSize: 20, view: "grid" }), ...patch, auto: false }, "settings"); };
        tx.oncomplete = () => { open.result.close(); done(); };
      };
    }), { theme: process.env.SWIPE_THEME, grain: process.env.SWIPE_GRAIN === "1" });
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", process.env.SWIPE_THEME);
  }
  await page.setInputFiles("input[type=file]", ["e2e/fixtures/swipe-book.epub"]);
  await openBook(page, "Swipe Book");
  const result: Record<string, unknown> = {};
  result.openMs = await page.evaluate(() => (window as unknown as { __vellumPerf?: { openMs?: number } }).__vellumPerf?.openMs);
  // Let the chrome leave by itself (3 s), then start.
  await page.waitForTimeout(4200);
  await page.waitForTimeout(600);
  result.chromeAfterIdle = await chromeShown(page);
  await page.screenshot({ path: `${dir}/01-page.png` });
  // Mid-drag frames.
  await drag(page, 0.85, 0.55, false, 8);
  await page.screenshot({ path: `${dir}/02-mid-drag.png` });
  await page.evaluate(() => { const doc = document.querySelector("iframe")!.contentDocument!; doc.body.dispatchEvent(new PointerEvent("pointerup", { pointerType: "touch", isPrimary: true, pointerId: 23, bubbles: true, clientX: doc.documentElement.clientWidth * 0.3, clientY: 300 })); });
  await page.waitForTimeout(700);
  // In-window swipe, frame timing.
  const before = await label(page).textContent();
  await recorder(page, true);
  await drag(page, 0.85, 0.25);
  await page.waitForTimeout(600);
  result.swipeInWindow = await recorder(page, false);
  result.swipeTurnedPage = (await label(page).textContent()) !== before;
  result.turnMs = await page.evaluate(() => (window as unknown as { __vellumPerf?: { turnMs?: number } }).__vellumPerf?.turnMs);
  // Six swipes back and forth inside the window, recorded together (steadier than one).
  await recorder(page, true);
  for (let i = 0; i < 6; i++) { if (i % 2 === 0) await drag(page, 0.2, 0.8); else await drag(page, 0.85, 0.25); await page.waitForTimeout(450); }
  result.swipeRepeat = await recorder(page, false);
  // Six tap turns (edge taps) back and forth.
  await recorder(page, true);
  for (let i = 0; i < 6; i++) {
    await page.evaluate(async (fx) => {
      const doc = document.querySelector("iframe")!.contentDocument!;
      const x = doc.documentElement.clientWidth * fx; const y = 400;
      const init = { pointerType: "touch", isPrimary: true, pointerId: 51, bubbles: true, cancelable: true, clientX: x, clientY: y };
      doc.body.dispatchEvent(new PointerEvent("pointerdown", init)); await new Promise((r) => setTimeout(r, 40)); doc.body.dispatchEvent(new PointerEvent("pointerup", init));
    }, i % 2 === 0 ? 0.06 : 0.94);
    await page.waitForTimeout(450);
  }
  result.tapRepeat = await recorder(page, false);
  // Vertical drag: the first touchmove is held (no vertical scroll), and the page does not move.
  result.vertical = await page.evaluate(async () => {
    const doc = document.querySelector("iframe")!.contentDocument!;
    const target = doc.getElementById("flow")!;
    const scroller = doc.getElementById("scroller")!;
    const mk = (y: number) => ({ identifier: 5, target, clientX: 300, clientY: y });
    const touchEv = (type: string, init: { touches: unknown[]; changedTouches: unknown[]; targetTouches?: unknown[] }) => {
      const ev = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(ev, "touches", { value: init.touches });
      Object.defineProperty(ev, "changedTouches", { value: init.changedTouches });
      return ev;
    };
    const p = { pointerType: "touch", isPrimary: true, pointerId: 31, bubbles: true, cancelable: true, clientX: 300 };
    target.dispatchEvent(new PointerEvent("pointerdown", { ...p, clientY: 300 }));
    target.dispatchEvent(touchEv("touchstart", { touches: [mk(300)], targetTouches: [mk(300)], changedTouches: [mk(300)] }));
    const prevented: boolean[] = [];
    for (const y of [303, 310, 340, 420]) {
      target.dispatchEvent(new PointerEvent("pointermove", { ...p, clientY: y }));
      const ev = touchEv("touchmove", { touches: [mk(y)], targetTouches: [mk(y)], changedTouches: [mk(y)] });
      target.dispatchEvent(ev);
      prevented.push(ev.defaultPrevented);
    }
    target.dispatchEvent(new PointerEvent("pointerup", { ...p, clientY: 420 }));
    target.dispatchEvent(touchEv("touchend", { touches: [], changedTouches: [mk(420)] }));
    const cs = getComputedStyle(scroller);
    return { prevented, touchAction: cs.touchAction, docTouchAction: getComputedStyle(doc.documentElement).touchAction, scrollTop: scroller.scrollTop };
  });
  await page.waitForTimeout(400);
  // Go to the last page of chapter 1, chrome hidden, then cross into chapter 2 with a swipe.
  for (let i = 0; i < 40; i++) {
    const t = await label(page).textContent();
    const pages = await page.evaluate(() => { const doc = document.querySelector("iframe")!.contentDocument!; const s = doc.getElementById("scroller")!; return { left: s.scrollLeft, w: s.scrollWidth }; });
    const chap = await page.locator(".running-head, .chapter").first().textContent();
    if (i > 0 && /Chapter 1/.test(chap || "") && pages.left + 2000 >= pages.w) { /* near end */ }
    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(120);
    const now = await page.locator(".chapter").textContent();
    if (now && !/Chapter 1/.test(now)) { await placed(page); await page.waitForTimeout(300); await page.keyboard.press("ArrowLeft"); await expect(page.locator(".chapter")).toHaveText("Chapter 1"); await placed(page); break; }
    void t;
  }
  await page.waitForTimeout(4200); // chrome away again
  result.chromeBeforeCross = await chromeShown(page);
  await page.screenshot({ path: `${dir}/03-last-page-ch1.png` });
  await drag(page, 0.85, 0.5, false, 8);
  await page.screenshot({ path: `${dir}/04-cross-mid-drag.png` });
  await page.evaluate(() => { const doc = document.querySelector("iframe")!.contentDocument!; doc.body.dispatchEvent(new PointerEvent("pointerup", { pointerType: "touch", isPrimary: true, pointerId: 23, bubbles: true, clientX: doc.documentElement.clientWidth * 0.2, clientY: 300 })); });
  await expect(page.locator(".chapter")).toHaveText("Chapter 2");
  await placed(page);
  await page.waitForTimeout(900);
  // Now a full timed crossing back and forth: frames, how long until the new chapter shows, and a frame sequence.
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator(".chapter")).toHaveText("Chapter 1");
  await placed(page);
  await page.waitForTimeout(1000);
  await page.waitForTimeout(3500);
  await recorder(page, true);
  await drag(page, 0.85, 0.25);
  await expect(page.locator(".chapter")).toHaveText("Chapter 2");
  await placed(page);
  await page.waitForTimeout(500);
  result.swipeCross = await recorder(page, false);
  result.crossTurnMs = await page.evaluate(() => (window as unknown as { __vellumPerf?: { turnMs?: number; openMs?: number } }).__vellumPerf);
  result.chromeAfterCross = await chromeShown(page);
  // Back to the end of chapter 1 (a swipe back across), then the same crossing again for a frame sequence.
  await drag(page, 0.2, 0.8);
  await expect(page.locator(".chapter")).toHaveText("Chapter 1");
  await placed(page);
  await page.waitForTimeout(1200);
  result.backCrossChapter = await page.locator(".chapter").textContent();
  const t0 = Date.now();
  await drag(page, 0.85, 0.25);
  const seq: string[] = [];
  for (let i = 0; i < 6; i++) { const p = `${dir}/05-cross-seq-${i}-${Date.now() - t0}ms.png`; await page.screenshot({ path: p }); seq.push(p); }
  await expect(page.locator(".chapter")).toHaveText("Chapter 2");
  await page.waitForTimeout(500);
  result.openingFlash = await page.getByTestId("content-loading").count();
  await page.screenshot({ path: `${dir}/06-after-cross.png` });
  writeFileSync(`${dir}/result.json`, JSON.stringify(result, null, 2));
  console.log(info.project.name, JSON.stringify(result));
});
