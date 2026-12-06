import { expect, test, type Page, type TestInfo } from "playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { makeEpub } from "../tests/fixture";
import { bringIntoView, goToChapter, highlightCount, mockAi, openBook, select, tapControl, tapPoint } from "./helpers";

mkdirSync("e2e/fixtures", { recursive: true });
writeFileSync("e2e/fixtures/pride.epub", makeEpub({ title: "Pride and Prejudice", author: "Jane Austen", chapters: 4 }));

const shots = "/workspace/ereaders/shots/touch";
mkdirSync(shots, { recursive: true });
const PHRASE = "a single man in possession of a good fortune";
const ARTICLE = "http://127.0.0.1:4799/overflow-article.html";
const PASSAGE = "But how much of that would you actually enjoy if nobody else knew you were doing it?";

test.use({ serviceWorkers: "block", hasTouch: true });

const settle = (page: Page) => page.waitForTimeout(450);
const slug = (info: TestInfo) => info.project.name.replace(/-/g, "_");
const slow = (info: TestInfo) => info.project.name === "chromium" || info.project.name === "webkit-iphone";

async function fresh(page: Page) {
  await mockAi(page);
  await page.goto("/");
  await page.evaluate(() => indexedDB.deleteDatabase("vellum"));
  await page.reload();
}

async function openPride(page: Page) {
  await fresh(page);
  await page.setInputFiles("input[type=file]", ["e2e/fixtures/pride.epub"]);
  await openBook(page, "Pride and Prejudice");
  await goToChapter(page, "Chapter 2");
  await bringIntoView(page, PHRASE);
}

async function openOverflowArticle(page: Page) {
  await fresh(page);
  await page.getByRole("button", { name: "Add link" }).click();
  await page.getByLabel("Article link").fill(ARTICLE);
  await page.getByTestId("link-form").getByRole("button", { name: "Open" }).click();
  await expect(page.getByTestId("reader")).toHaveAttribute("data-kind", "article", { timeout: 15_000 });
  // The text is in the frame a moment before its columns are measured; tests read the finished layout.
  await expect(page.getByTestId("page-label")).not.toHaveText("Opening", { timeout: 15_000 });
}

async function articleMetrics(page: Page) {
  return page.evaluate(() => {
    const frame = document.querySelector("iframe")!;
    const doc = frame.contentDocument!;
    const scroller = doc.getElementById("scroller")!;
    const flow = doc.getElementById("flow")!;
    const style = doc.defaultView!.getComputedStyle(flow);
    const prefs = doc.getElementById("vellum-prefs")?.textContent || "";
    const cssPad = (prefs.match(/#flow\{[^}]*padding-left:([^;]+)/) || [])[1] || "";
    const width = scroller.clientWidth;
    const measure = Number(flow.dataset.measure) || 680;
    const base = 4;
    const expectedPad = width - base * 2 > measure ? base + Math.floor((width - base * 2 - measure) / 2) : base;
    return {
      scrollWidth: scroller.scrollWidth,
      clientWidth: width,
      scrollLeft: scroller.scrollLeft,
      htmlScrollWidth: doc.documentElement.scrollWidth,
      htmlClientWidth: doc.documentElement.clientWidth,
      padLeft: style.paddingLeft,
      padRight: style.paddingRight,
      cssPad,
      expectedPad,
      measure,
    };
  });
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

test("touch: chip, X, Learn more after another answer", async ({ page }, info) => {
  await openPride(page);
  await select(page, PHRASE);
  const pop = page.getByTestId("chips");
  await expect(pop).toBeVisible();
  await settle(page);

  await tapControl(page, pop.getByRole("button", { name: "Example" }));
  await expect(page.getByTestId("typing")).toBeVisible({ timeout: 200 });
  await expect(page.getByTestId("inline-answer")).toBeVisible();
  await expect(page.getByTestId("answer")).toContainText("Austen opens");
  await expect(page.getByTestId("close-answer")).toBeVisible();
  await page.screenshot({ path: `${shots}/${slug(info)}_example.png` });

  await tapControl(page, pop.getByRole("button", { name: "Learn more" }));
  await expect(page.getByTestId("typing")).toBeVisible({ timeout: 200 });
  await expect(page.getByTestId("answer")).toContainText("Austen opens");
  await page.screenshot({ path: `${shots}/${slug(info)}_learn_more.png` });

  await tapControl(page, page.getByTestId("close-answer"));
  await expect(page.getByTestId("inline-answer")).toHaveCount(0);
  await expect(pop).toBeVisible();
  await page.screenshot({ path: `${shots}/${slug(info)}_closed.png` });
});

test("touch: Delete clears the colour at once; Undo toast can be dismissed", async ({ page }, info) => {
  await openPride(page);
  await select(page, PHRASE);
  await tapControl(page, page.getByTestId("chips").getByRole("button", { name: "Save to Vault" }));
  await expect(page.getByTestId("saved")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("chips")).toHaveCount(0);
  await expect.poll(() => highlightCount(page)).toBe(1);

  const at = await keptCentre(page);
  await tapPoint(page, at.x, at.y);
  const menu = page.getByTestId("kept-menu");
  await expect(menu).toBeVisible();
  await tapControl(page, menu.getByTestId("kept-delete"));

  // Colour must be gone on the next frames, not after a long reflow.
  await expect.poll(() => highlightCount(page), { timeout: 400 }).toBe(0);
  const toast = page.getByTestId("toast");
  await expect(toast).toBeVisible();
  await expect(toast).toContainText(/deleted|Removed/i);
  await page.screenshot({ path: `${shots}/${slug(info)}_deleted.png` });

  // The toast pill must not cover the page: Library stays tappable.
  await expect(page.getByRole("button", { name: "Library", exact: true })).toBeVisible();
  await tapControl(page, page.getByRole("button", { name: "Library", exact: true }));
  await expect(page.getByText("Pride and Prejudice").first()).toBeVisible();
});

test("touch: Undo restores the highlight", async ({ page }) => {
  await openPride(page);
  await select(page, PHRASE);
  await tapControl(page, page.getByTestId("chips").getByRole("button", { name: "Save to Vault" }));
  await expect(page.getByTestId("saved")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect.poll(() => highlightCount(page)).toBe(1);
  const at = await keptCentre(page);
  await tapPoint(page, at.x, at.y);
  await tapControl(page, page.getByTestId("kept-delete"));
  await expect.poll(() => highlightCount(page), { timeout: 400 }).toBe(0);
  await tapControl(page, page.getByTestId("toast-undo"));
  await expect.poll(() => highlightCount(page), { timeout: 800 }).toBe(1);
  await expect(page.getByTestId("toast")).toHaveCount(0);
});

test("touch: tap or swipe the Undo toast to dismiss it", async ({ page }, info) => {
  await openPride(page);
  await select(page, PHRASE);
  await tapControl(page, page.getByTestId("chips").getByRole("button", { name: "Save to Vault" }));
  await page.keyboard.press("Escape");
  await expect.poll(() => highlightCount(page)).toBe(1);
  const at = await keptCentre(page);
  await tapPoint(page, at.x, at.y);
  await tapControl(page, page.getByTestId("kept-delete"));
  const toast = page.getByTestId("toast");
  await expect(toast).toBeVisible();

  if (info.project.name.endsWith("landscape")) {
    // Swipe down to dismiss.
    await toast.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const fire = (type: string, cy: number) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: cy, pointerId: 7, pointerType: "touch", button: 0 }));
      fire("pointerdown", y);
      fire("pointermove", y + 90);
      fire("pointerup", y + 90);
    });
  } else {
    // Tap the label (not Undo) to dismiss.
    await tapControl(page, toast.locator("span"));
  }
  await expect(toast).toHaveCount(0);
  await expect.poll(() => highlightCount(page)).toBe(0);
});

test("touch: Undo toast stays about 6.5 seconds, then goes", async ({ page }, info) => {
  test.skip(!slow(info), "duration check on chromium and iPhone");
  await openPride(page);
  await select(page, PHRASE);
  await tapControl(page, page.getByTestId("chips").getByRole("button", { name: "Save to Vault" }));
  await page.keyboard.press("Escape");
  await expect.poll(() => highlightCount(page)).toBe(1);
  const at = await keptCentre(page);
  await tapPoint(page, at.x, at.y);
  await tapControl(page, page.getByTestId("kept-delete"));
  const toast = page.getByTestId("toast");
  await expect(toast).toBeVisible();
  await page.waitForTimeout(5800);
  await expect(toast).toBeVisible();
  await expect(toast).toHaveCount(0, { timeout: 2500 });
});

test("touch: a hung answer shows Thinking, then an error with Retry", async ({ page }, info) => {
  test.skip(!slow(info), "12s timeout on chromium and iPhone");
  test.setTimeout(40_000);
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true, model: "mock", companion: true } }));
  await page.route("**/api/companion", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 20_000));
    await route.abort();
  });
  await page.goto("/");
  await page.evaluate(() => indexedDB.deleteDatabase("vellum"));
  await page.reload();
  await page.setInputFiles("input[type=file]", ["e2e/fixtures/pride.epub"]);
  await openBook(page, "Pride and Prejudice");
  await goToChapter(page, "Chapter 2");
  await bringIntoView(page, PHRASE);
  await select(page, PHRASE);
  const started = Date.now();
  await tapControl(page, page.getByTestId("chips").getByRole("button", { name: "Example" }));
  await expect(page.getByTestId("typing")).toBeVisible({ timeout: 200 });
  expect(Date.now() - started).toBeLessThan(300);
  await expect(page.getByTestId("retry-answer")).toBeVisible({ timeout: 16_000 });
  await expect(page.getByTestId("answer")).toContainText(/too long|Try again|could not/i);
  await page.screenshot({ path: `${shots}/${slug(info)}_retry.png` });
});

test("article: locked to screen width, vertical scroll only, margins unchanged", async ({ page }, info) => {
  await openOverflowArticle(page);
  await expect(page.frameLocator("iframe[data-testid=page]").locator("#flow")).toContainText(PASSAGE);
  const before = await articleMetrics(page);
  expect(before.cssPad, "do not shrink MARGINS.side / #flow CSS padding").toBe("4px");
  expect(before.padLeft, "centering may add to the 4px side inset, but must not shrink it").toBe(`${before.expectedPad}px`);
  expect(before.padRight).toBe(`${before.expectedPad}px`);
  const wrapPad = await page.locator(".frame-wrap").evaluate((el) => getComputedStyle(el).paddingLeft);
  if (info.project.name === "webkit-iphone") expect(wrapPad, "do not shrink .frame-wrap padding").toBe("18px");
  expect(before.scrollWidth, `scrollWidth ${before.scrollWidth} vs clientWidth ${before.clientWidth}`).toBe(before.clientWidth);
  expect(before.htmlScrollWidth).toBe(before.htmlClientWidth);

  await page.evaluate(() => {
    const frame = document.querySelector("iframe")!;
    const scroller = frame.contentDocument!.getElementById("scroller")!;
    scroller.scrollLeft = 80;
  });
  const forced = await articleMetrics(page);
  expect(forced.scrollLeft).toBe(0);

  const box = (await page.locator("iframe[data-testid=page]").boundingBox())!;
  const midX = box.x + box.width / 2;
  const midY = box.y + box.height / 2;
  await page.evaluate(({ midX, midY }) => {
    const el = document.elementFromPoint(midX, midY) || document.querySelector("iframe")!;
    const fire = (type: string, x: number) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: midY, pointerId: 9, pointerType: "touch", button: 0 }));
    fire("pointerdown", midX);
    fire("pointermove", midX - 70);
    fire("pointerup", midX - 70);
  }, { midX, midY });
  // Also try a native-style swipe inside the article document.
  await page.evaluate(() => {
    const frame = document.querySelector("iframe")!;
    const scroller = frame.contentDocument!.getElementById("scroller")!;
    const r = scroller.getBoundingClientRect();
    const x = r.width / 2;
    const y = Math.min(r.height / 2, 200);
    scroller.scrollLeft += 60;
    const ev = (type: string, cx: number) => scroller.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: cx, clientY: y, pointerId: 11, pointerType: "touch" }));
    ev("pointerdown", x);
    ev("pointermove", x - 80);
    ev("pointerup", x - 80);
  });
  const after = await articleMetrics(page);
  expect(after.scrollLeft).toBe(0);
  expect(after.scrollWidth).toBe(after.clientWidth);
  expect(after.cssPad).toBe("4px");
  expect(after.padLeft).toBe(`${after.expectedPad}px`);
  expect(after.padRight).toBe(`${after.expectedPad}px`);
  await page.screenshot({ path: `${shots}/${slug(info)}_article.png` });
});

test("lag: select, chip tap, delete, and page turn under 4x CPU (chromium)", async ({ page }, info) => {
  test.skip(info.project.name !== "chromium", "CDP CPU throttle is Chromium-only");
  test.setTimeout(120_000);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await openPride(page);

  await page.evaluate(() => {
    const tasks: number[] = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) if (entry.duration >= 50) tasks.push(Math.round(entry.duration));
    }).observe({ type: "longtask", buffered: true });
    (window as unknown as { __vellumLongTasks: number[] }).__vellumLongTasks = tasks;
  });

  const mark = async (label: string, work: () => Promise<void>) => {
    const start = await page.evaluate(() => performance.now());
    await work();
    const ms = await page.evaluate((from) => Math.round(performance.now() - from), start);
    return { label, ms };
  };

  const selectMs = await mark("select", async () => {
    await select(page, PHRASE);
    await expect(page.getByTestId("chips")).toBeVisible();
  });
  const tapMs = await mark("chip", async () => {
    await tapControl(page, page.getByTestId("chips").getByRole("button", { name: "Example" }));
    await expect(page.getByTestId("typing")).toBeVisible({ timeout: 200 });
    await expect(page.getByTestId("answer")).toContainText("Austen opens");
  });
  // Close the whole pop and start a fresh save, so this measurement is not coupled to the
  // leftover-click guard that fires when the answer box shrinks under 4x CPU.
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("chips")).toHaveCount(0);
  await select(page, PHRASE);
  await expect(page.getByTestId("chips")).toBeVisible();
  await tapControl(page, page.getByTestId("chips").getByRole("button", { name: "Save to Vault" }));
  await expect(page.getByTestId("saved")).toBeVisible({ timeout: 15_000 });
  await page.keyboard.press("Escape");
  const deleteMs = await mark("delete", async () => {
    await expect.poll(() => highlightCount(page), { timeout: 2000 }).toBeGreaterThan(0);
    const at = await keptCentre(page);
    await tapPoint(page, at.x, at.y);
    await expect(page.getByTestId("kept-menu")).toBeVisible();
    await tapControl(page, page.getByTestId("kept-delete"));
    await expect(page.getByTestId("toast")).toBeVisible();
  });
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await openBook(page, "Pride and Prejudice");
  await goToChapter(page, "Chapter 2");
  const turnMs = await mark("page-turn", async () => {
    await page.keyboard.press("ArrowRight");
    await expect(page.getByTestId("page-label")).toHaveText(/Page 2/);
  });

  const longTasks = await page.evaluate(() => (window as unknown as { __vellumLongTasks: number[] }).__vellumLongTasks || []);
  const perf = await page.evaluate(() => (window as unknown as { __vellumPerf?: Record<string, number> }).__vellumPerf || {});
  const report = { throttle: "4x", selectMs, tapMs, deleteMs, turnMs, longTasks, perf };
  mkdirSync("/workspace/ereaders/shots/touch", { recursive: true });
  writeFileSync("/workspace/ereaders/shots/touch/lag-after.json", JSON.stringify(report, null, 2));
  console.log("LAG_AFTER", JSON.stringify(report));
  // Soft caps so a regression fails the suite; generous under 4x throttle.
  expect(selectMs.ms).toBeLessThan(2500);
  expect(deleteMs.ms).toBeLessThan(1500);
});
