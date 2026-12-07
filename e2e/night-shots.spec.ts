// Night-theme screenshots on iPad (opt-in: NIGHT_SHOTS=1, NIGHT_OUT=<dir>). The same page of the same book in each variant.
import { expect, test, type Page } from "playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { makeEpub } from "../tests/fixture";
import { mockAi, openBook } from "./helpers";

test.skip(process.env.NIGHT_SHOTS !== "1", "screenshot run is opt-in (NIGHT_SHOTS=1)");
test.use({ serviceWorkers: "block", hasTouch: true, storageState: { cookies: [], origins: [] } });
test.setTimeout(70_000);

const OUT = process.env.NIGHT_OUT || "/workspace/ereaders/scratch/night-shots";
mkdirSync(OUT, { recursive: true });
mkdirSync("e2e/fixtures", { recursive: true });
writeFileSync("e2e/fixtures/night-book.epub", makeEpub({ title: "Night Book", author: "Jane Austen", chapters: 3, paragraphs: 14 }));

const VARIANTS: { id: string; theme: string; grain?: boolean }[] = [
  { id: "0-current-dark", theme: "dark" },
  { id: "a-dusk", theme: "dusk" },
  { id: "b-ink", theme: "ink" },
  { id: "c-moon", theme: "moon" },
  { id: "d-dusk-grain", theme: "dusk", grain: true },
  { id: "e-ink-grain", theme: "ink", grain: true },
  { id: "f-moon-grain", theme: "moon", grain: true },
];
/** Select the nth on-screen occurrence of a phrase (the helper's select() takes the first in the chapter, which is on page 1). */
async function selectVisible(page: Page, phrase: string, nth: number) {
  await page.evaluate(({ target, nth }) => {
    const frame = document.querySelector("iframe")!.contentDocument!;
    const width = frame.documentElement.clientWidth, height = frame.documentElement.clientHeight;
    const walker = frame.createTreeWalker(frame.getElementById("flow")!, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode() as Text | null, seen = 0;
    while (node) {
      const index = node.data.indexOf(target);
      if (index >= 0) {
        const range = frame.createRange();
        range.setStart(node, index); range.setEnd(node, index + target.length);
        const rect = [...range.getClientRects()].find((r) => r.width > 1);
        if (rect && rect.left >= 0 && rect.right <= width && rect.top >= 60 && rect.bottom <= height - 40 && seen++ === nth) {
          const selection = frame.getSelection()!;
          selection.removeAllRanges(); selection.addRange(range);
          frame.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
          return;
        }
      }
      node = walker.nextNode() as Text | null;
    }
    throw new Error(`no visible ${target} #${nth}`);
  }, { target: phrase, nth });
}

const only = (process.env.NIGHT_ONLY || "").split(",").filter(Boolean);

async function setSettings(page: Page, patch: Record<string, unknown>) {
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
  }), patch);
}

for (const v of VARIANTS) {
  test(`shots ${v.id}`, async ({ page }, info) => {
    test.skip(info.project.name !== "ipad-mini" || (only.length > 0 && !only.includes(v.id)), "iPad portrait only");
    await mockAi(page);
    await page.goto("/");
    await page.evaluate(() => indexedDB.deleteDatabase("vellum"));
    await page.reload();
    // Library in this theme.
    await setSettings(page, { theme: v.theme, grain: Boolean(v.grain), fontSize: 21 });
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", v.theme);
    await page.setInputFiles("input[type=file]", ["e2e/fixtures/night-book.epub"]);
    await expect(page.getByRole("button", { name: "Night Book" }).first()).toBeVisible();
    await page.waitForTimeout(700);
    await page.screenshot({ path: `${OUT}/${v.id}-library.png` });
    await openBook(page, "Night Book");
    await page.keyboard.press("ArrowRight");
    await expect(page.getByTestId("page-label")).toHaveText("Page 2");
    // A kept passage (yellow tint), then a lookup in progress (blue tint + popup) on the same page.
    await selectVisible(page, "truth universally acknowledged", 1);
    await page.getByTestId("chips").getByRole("button", { name: "Save to Vault" }).click();
    await expect(page.getByTestId("saved")).toBeVisible();
    await page.waitForTimeout(900);
    await page.waitForTimeout(4300); // chrome leaves
    await page.screenshot({ path: `${OUT}/${v.id}-page.png` });
    await selectVisible(page, "neighbourhood", 3);
    await page.getByTestId("chips").getByRole("button", { name: "Meaning" }).click();
    await expect(page.getByTestId("inline-answer")).toBeVisible();
    await page.waitForTimeout(900);
    await page.screenshot({ path: `${OUT}/${v.id}-lookup.png` });
    // Chrome and settings.
    await page.keyboard.press("Escape");
    await page.mouse.click(372, 16);
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${OUT}/${v.id}-chrome.png` });
    const aa = page.getByRole("button", { name: /^(Aa|Display|Appearance|Text|Settings)/i }).first();
    if (await aa.count()) { await aa.click().catch(() => {}); await page.waitForTimeout(500); await page.screenshot({ path: `${OUT}/${v.id}-settings.png` }); }
  });
}
