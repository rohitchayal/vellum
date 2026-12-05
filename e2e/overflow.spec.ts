import { test, expect, type Locator, type Page } from "playwright/test";
import { mockAi, tapControl as realTap } from "./helpers";

// ERE-21: a long unbroken link (Quora share URL) must never make the Vault scroll sideways.
const SHOTS = "/workspace/ereaders/shots/overflow";
test.use({ serviceWorkers: "block" });

const SLUG = "What-are-the-most-underrated-habits-of-people-who-are-unusually-good-at-learning-difficult-subjects-like-Math-Physics-and-Philosophy-and-what-can-ordinary-readers-learn-from-them-about-attention-and-memory";
const LONG_URL = `http://127.0.0.1:4799/${SLUG}-Dispatch?ch=10&oid=1477743809804&share=a925b6ee&srid=uWRk6&target_type=answer&utm_source=share`;
const label = (name: string) => (name === "chromium" ? "laptop" : name === "webkit-iphone" ? "iphone" : "ipad");
const touchy = (page: Page) => page.evaluate(() => navigator.maxTouchPoints > 0);
async function tap(page: Page, locator: Locator) {
  if (await touchy(page)) return realTap(page, locator);
  await locator.click();
}

/** Every scroller and the page itself: content no wider than the box. */
async function sideways(page: Page) {
  return page.evaluate(() => {
    const out: { el: string; scroll: number; client: number }[] = [];
    const els = [document.scrollingElement!, ...document.querySelectorAll<HTMLElement>(".app, .vault-body, .vault-grid, .vault-list, .vault-detail, .passages, .passages li")];
    for (const el of els) {
      if (el.scrollWidth > el.clientWidth + 1) out.push({ el: (el as HTMLElement).className || el.tagName, scroll: el.scrollWidth, client: el.clientWidth });
    }
    const vw = document.documentElement.clientWidth;
    for (const li of document.querySelectorAll<HTMLElement>(".passages li")) {
      const r = li.getBoundingClientRect();
      if (r.left < -1 || r.right > vw + 1) out.push({ el: `card@${Math.round(r.left)}..${Math.round(r.right)}`, scroll: Math.round(r.right), client: vw });
    }
    return out;
  });
}

test("a 300-character link never makes the Vault scroll sideways", async ({ page }, info) => {
  test.skip(!["chromium", "webkit-iphone", "ipad-mini"].includes(info.project.name), "laptop, iPhone and iPad cover it");
  test.setTimeout(60_000);
  expect(LONG_URL.length).toBeGreaterThanOrEqual(300);
  await mockAi(page);
  await page.goto("/");
  await page.evaluate(() => indexedDB.deleteDatabase("vellum"));
  await page.reload();
  await tap(page, page.getByRole("button", { name: "Vault" }));
  await expect(page.getByTestId("vault")).toBeVisible();

  // The link, pasted, with the same address in its note too (share sheets do this).
  await tap(page, page.getByTestId("capture-open"));
  await tap(page, page.getByTestId("inbox-open"));
  const field = page.getByTestId("inbox-field");
  await field.evaluate((node) => node.dispatchEvent(new Event("paste", { bubbles: true })));
  await field.fill(LONG_URL);
  await expect(page.getByTestId("inbox-link")).toHaveAttribute("data-state", /ready|failed/, { timeout: 15_000 });
  await tap(page, page.getByTestId("inbox-note"));
  await page.keyboard.type(`from ${LONG_URL}`);
  await tap(page, page.getByTestId("inbox-add"));
  await expect(page.getByTestId("capture-toast")).toHaveText("Link kept");

  // An idea that is one long word.
  await tap(page, page.getByTestId("capture-open"));
  await tap(page, page.getByTestId("inbox-open"));
  await tap(page, field);
  await page.keyboard.type(SLUG.replace(/-/g, ""));
  await tap(page, page.getByTestId("inbox-add"));
  await expect(page.getByTestId("inbox-card")).toHaveCount(2);
  await page.waitForTimeout(300);

  // Shown short: a domain and a trimmed path, the full address only on the link itself.
  const link = page.getByTestId("inbox-card-link");
  await expect(link).toHaveAttribute("href", LONG_URL);
  expect(await sideways(page)).toEqual([]);
  expect((await link.innerText()).length).toBeLessThan(90);
  const inNote = page.getByTestId("comment-url").first();
  await expect(inNote).toHaveAttribute("href", LONG_URL);
  expect((await inNote.innerText()).length).toBeLessThan(90);

  // Even a forced horizontal scroll goes nowhere.
  await page.evaluate(() => { document.querySelector(".vault-list")?.scrollBy(400, 0); window.scrollBy(400, 0); });
  expect(await page.evaluate(() => [document.querySelector(".vault-list")?.scrollLeft || 0, window.scrollX])).toEqual([0, 0]);
  await page.screenshot({ path: `${SHOTS}/${label(info.project.name)}_vault_long_link.png` });

  // The same in the Inbox filter view.
  await page.goto("/vault?kind=inbox");
  await expect(page.getByTestId("inbox-card").first()).toBeVisible();
  await page.waitForTimeout(200);
  expect(await sideways(page)).toEqual([]);
});
