// v44 (iPad first): the curl keeps working right after a chapter change, Contents marks where you are and closes on an
// outside tap, margin notes are listed on the book's notes page.
import { expect, test, type Page } from "playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { makeEpub } from "../tests/fixture";
import { openBook } from "./helpers";

mkdirSync("e2e/fixtures", { recursive: true });
writeFileSync("e2e/fixtures/v44-book.epub", makeEpub({ title: "Cross Book", author: "Test Author", chapters: 3, paragraphs: 14 }));
test.use({ serviceWorkers: "block", hasTouch: true });
const touchProject = (name: string) => /ipad|iphone/.test(name);
const label = (page: Page) => page.getByTestId("page-label");

async function fresh(page: Page) {
  await page.goto("/");
  await page.evaluate(() => { indexedDB.deleteDatabase("vellum"); localStorage.clear(); });
  await page.reload();
  await page.setInputFiles("input[type=file]", ["e2e/fixtures/v44-book.epub"]);
  await openBook(page, "Cross Book");
}
async function swipe(page: Page, from: number, to: number, hold = false) {
  await page.evaluate(async ({ from, to, hold }) => {
    const doc = (document.querySelector("iframe[data-testid=page]") as HTMLIFrameElement).contentDocument!;
    const w = doc.documentElement.clientWidth;
    const y = doc.documentElement.clientHeight * 0.55;
    const target = doc.getElementById("flow")!;
    const p = (x: number) => ({ pointerType: "touch", isPrimary: true, pointerId: 61, bubbles: true, cancelable: true, clientX: x, clientY: y });
    target.dispatchEvent(new PointerEvent("pointerdown", p(w * from)));
    for (let i = 1; i <= 12; i++) {
      await new Promise((r) => requestAnimationFrame(r));
      target.dispatchEvent(new PointerEvent("pointermove", p(w * (from + ((to - from) * i) / 12))));
    }
    if (!hold) target.dispatchEvent(new PointerEvent("pointerup", p(w * to)));
  }, { from, to, hold });
}
const release = (page: Page, at: number) => page.evaluate((at) => {
  const doc = (document.querySelector("iframe[data-testid=page]") as HTMLIFrameElement).contentDocument!;
  doc.getElementById("flow")!.dispatchEvent(new PointerEvent("pointerup", { pointerType: "touch", isPrimary: true, pointerId: 61, bubbles: true, clientX: doc.documentElement.clientWidth * at, clientY: 300 }));
}, at);
async function toChapter(page: Page, name: string) {
  await page.getByRole("button", { name: "Contents" }).click();
  await page.getByTestId("toc").getByRole("button", { name, exact: true }).click();
  await expect(page.locator(".chapter")).toHaveText(name);
}

test("curl: the first swipe after a chapter change still curls (never falls back to the slide)", async ({ page }, info) => {
  test.skip(!touchProject(info.project.name), "touch screens");
  await fresh(page);
  await page.evaluate(() => localStorage.setItem("vellum:page-turn", "curl"));
  await toChapter(page, "Chapter 2");
  await page.waitForTimeout(1200);
  await swipe(page, 0.2, 0.8); // back across the chapter boundary
  await expect(page.locator(".chapter")).toHaveText("Chapter 1");
  if (process.env.IDLE) await page.waitForTimeout(2500);
  // At once (nothing idle yet): hold a swipe and look for the curl.
  await swipe(page, 0.2, 0.7, true);
  await expect.poll(() => page.getByTestId("curl-fx").evaluate((el) => el.classList.contains("on")), { timeout: 4000 }).toBe(true);
  await release(page, 0.7);
  await page.waitForTimeout(700);
  expect(await page.evaluate(() => localStorage.getItem("vellum:page-turn"))).toBe("curl");
});

test("contents: marks the chapter you are in and closes on a tap outside, without turning the page", async ({ page }, info) => {
  test.skip(!touchProject(info.project.name), "touch screens");
  await fresh(page);
  await toChapter(page, "Chapter 2");
  await expect(label(page)).toHaveText(/Page \d+/);
  const where = await label(page).textContent();
  await page.getByRole("button", { name: "Contents" }).click();
  await expect(page.getByTestId("toc").locator("button.on")).toHaveText("Chapter 2");
  await expect(page.getByTestId("toc").locator("button.on")).toHaveAttribute("aria-current", "location");
  // A tap on the page outside the panel closes it and does nothing else.
  await page.evaluate(async () => {
    const doc = (document.querySelector("iframe[data-testid=page]") as HTMLIFrameElement).contentDocument!;
    const x = doc.documentElement.clientWidth * 0.9, y = doc.documentElement.clientHeight * 0.5;
    const target = doc.elementFromPoint(x, y) || doc.body;
    const init = { pointerType: "touch", isPrimary: true, pointerId: 52, bubbles: true, cancelable: true, clientX: x, clientY: y };
    target.dispatchEvent(new PointerEvent("pointerdown", init));
    await new Promise((r) => setTimeout(r, 30));
    target.dispatchEvent(new PointerEvent("pointerup", init));
    target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: x, clientY: y, detail: 1 }));
  });
  await expect(page.getByTestId("toc")).toHaveCount(0);
  await page.waitForTimeout(500);
  await expect(label(page)).toHaveText(where!);
  await expect(page.locator(".chapter")).toHaveText("Chapter 2");
});

test("notes page lists the handwritten margin notes and opens their page", async ({ page }, info) => {
  test.skip(!touchProject(info.project.name), "touch screens");
  await fresh(page);
  const bookId = await page.evaluate(async () => {
    const db: IDBDatabase = await new Promise((res, rej) => { const r = indexedDB.open("vellum"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const id: string = await new Promise((res) => { const r = db.transaction("books").objectStore("books").getAllKeys(); r.onsuccess = () => res(String(r.result[0])); });
    db.close();
    return id;
  });
  await page.evaluate(async (bookId) => {
    const db: IDBDatabase = await new Promise((res, rej) => { const r = indexedDB.open("vellum"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const note = { id: `${bookId}.m1.test0001`, bookId, spineIndex: 1, anchor: { start: 40, prefix: "It is a truth universally" }, strokes: [{ p: "AAAA", t: "pen", c: "ink" }], layout: "m1", createdAt: 1, updatedAt: 1 };
    await new Promise<void>((res) => { const tx = db.transaction("margins", "readwrite"); tx.objectStore("margins").put(note, note.id); tx.oncomplete = () => res(); });
    db.close();
    window.dispatchEvent(new CustomEvent("vellum:margins"));
  }, bookId);
  await page.waitForTimeout(300);
  await page.getByRole("button", { name: "Highlights" }).click();
  await expect(page.getByTestId("margin-notes")).toBeVisible();
  await expect(page.getByTestId("margin-note")).toHaveCount(1);
  await page.getByTestId("margin-note").click();
  await expect(page.getByTestId("highlights")).toHaveCount(0);
  await expect(page.locator(".chapter")).toHaveText("Chapter 2");
});
