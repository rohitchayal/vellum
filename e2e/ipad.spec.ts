import { test, expect, type Page } from "playwright/test";
import { mockAi, openBook, selectionRect } from "./helpers";

const shots = "/workspace/ereaders/shots";
const book = "e2e/fixtures/pg1342.epub";
const STREAM = "http://127.0.0.1:4733";
test.use({ serviceWorkers: "block" });

const pad = (name: string) => name.startsWith("ipad");
const tag = (name: string) => name.replace(/-/g, "_");

async function fresh(page: Page, base = "") {
  await page.goto(`${base}/`);
  await page.evaluate(() => indexedDB.deleteDatabase("vellum"));
  await page.reload();
  await expect(page.getByText("No books yet")).toBeVisible();
}

async function openChapter(page: Page, chapter = /CHAPTER VII\./) {
  await page.setInputFiles("input[type=file]", [book]);
  await openBook(page, "Pride and Prejudice");
  await page.getByRole("button", { name: "Contents" }).click();
  await page.getByTestId("toc").getByRole("button", { name: chapter }).click();
  await expect(page.frameLocator("iframe[data-testid=page]").locator("#flow")).toContainText("entailed");
  await expect(page.getByTestId("page-label")).toHaveText(/Page \d+/);
}

/** Selects a phrase whose words may be split by line breaks in the source text. */
async function select(page: Page, phrase: string) {
  await page.evaluate((words) => {
    const doc = document.querySelector("iframe")!.contentDocument!;
    const pattern = new RegExp(words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+"));
    const walker = doc.createTreeWalker(doc.getElementById("flow")!, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      const match = pattern.exec(node.data);
      if (!match) continue;
      const range = doc.createRange();
      range.setStart(node, match.index);
      range.setEnd(node, match.index + match[0].length);
      doc.getSelection()!.removeAllRanges();
      doc.getSelection()!.addRange(range);
      doc.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      return;
    }
    throw new Error(`missing phrase ${words.join(" ")}`);
  }, phrase.split(/\s+/));
}

/** Layout facts from inside the reading frame. */
function layout(page: Page) {
  return page.evaluate(() => {
    const frame = document.querySelector("iframe")!;
    const doc = frame.contentDocument!;
    const flow = doc.getElementById("flow")!;
    const width = doc.documentElement.clientWidth;
    // Line boxes of the visible text (a range over the whole flow yields one rect per line).
    const range = doc.createRange();
    range.selectNodeContents(flow);
    const lines = [...range.getClientRects()].filter((r) => r.right > 0 && r.left < width && r.width > 40 && r.height < 60).map((r) => ({ left: r.left, right: r.right }));
    return {
      spread: flow.dataset.spread,
      column: parseFloat(flow.style.columnWidth),
      gap: parseFloat(flow.style.columnGap),
      frameWidth: width,
      scrollLeft: doc.getElementById("scroller")!.scrollLeft,
      leftColumn: lines.filter((r) => r.right <= width / 2 + 2).length,
      rightColumn: lines.filter((r) => r.left >= width / 2 - 2).length,
      widest: Math.max(...lines.map((r) => r.right - r.left)),
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    };
  });
}

test("iPad layout: a readable measure in portrait, a two-page spread in landscape", async ({ page }, info) => {
  test.skip(!pad(info.project.name) && info.project.name !== "chromium", "iPad layout (desktop checked for the spread too)");
  await fresh(page);
  await openChapter(page);
  const first = await layout(page);
  expect(first.overflow).toBeLessThanOrEqual(0);
  if (info.project.name === "ipad-mini") {
    expect(first.spread).toBe("1");
    expect(first.widest).toBeLessThanOrEqual(690);
    expect(first.widest).toBeGreaterThan(560);
  } else {
    // Landscape iPad mini (and desktop): two columns side by side, each a comfortable measure.
    expect(first.spread).toBe("2");
    expect(first.column).toBeGreaterThanOrEqual(400);
    expect(first.leftColumn).toBeGreaterThan(5);
    expect(first.rightColumn).toBeGreaterThan(5);
  }
  const label = await page.getByTestId("page-label").textContent();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByTestId("page-label")).not.toHaveText(label!);
  await page.waitForTimeout(450);
  const next = await layout(page);
  const stride = (next.column + next.gap) * Number(next.spread);
  expect(next.scrollLeft).toBeGreaterThan(0);
  expect(Math.abs(next.scrollLeft / stride - Math.round(next.scrollLeft / stride))).toBeLessThan(0.01);
  if (pad(info.project.name)) await page.screenshot({ path: `${shots}/${tag(info.project.name)}_reader.png` });
});

test("iPad Air and Pro sizes: one column in portrait, a spread in landscape", async ({ page }, info) => {
  test.skip(info.project.name !== "ipad-mini", "sizes checked once, on the iPad project");
  await fresh(page);
  await openChapter(page);
  const sizes = [
    { name: "air-11-portrait", width: 820, height: 1180, spread: "1" },
    { name: "air-11-landscape", width: 1180, height: 820, spread: "2" },
    { name: "pro-13-portrait", width: 1032, height: 1376, spread: "1" },
    { name: "pro-13-landscape", width: 1376, height: 1032, spread: "2" },
  ];
  for (const size of sizes) {
    await page.setViewportSize({ width: size.width, height: size.height });
    await page.waitForTimeout(300);
    const now = await layout(page);
    expect(now.spread, size.name).toBe(size.spread);
    expect(now.overflow, size.name).toBeLessThanOrEqual(0);
    if (size.spread === "1") expect(now.widest, size.name).toBeLessThanOrEqual(690);
    else expect(now.column, size.name).toBeGreaterThanOrEqual(400);
    if (size.name === "pro-13-landscape") await page.screenshot({ path: `${shots}/ipad_pro_13_landscape_reader.png` });
  }
});

test("iPad Split View and Slide Over widths: no sideways scroll, the popover stays on screen below the selection", async ({ page }, info) => {
  test.skip(!pad(info.project.name), "iPad widths");
  await mockAi(page);
  await fresh(page);
  await openChapter(page);
  const height = info.project.name === "ipad-mini" ? 1133 : 744;
  for (const width of [320, 375, 507, 561, 694]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(250);
    const now = await layout(page);
    expect(now.overflow, `width ${width}`).toBeLessThanOrEqual(0);
    expect(now.spread, `width ${width}`).toBe("1");
    expect(now.widest, `width ${width}`).toBeLessThanOrEqual(width);
    await select(page, "entailed, in default of heirs male");
    const pop = page.getByTestId("chips");
    await expect(pop).toBeVisible();
    await page.waitForTimeout(350); // let the slide-in finish
    const box = (await pop.boundingBox())!;
    const sel = await selectionRect(page);
    expect(box.x, `width ${width}`).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, `width ${width}`).toBeLessThanOrEqual(width + 0.5);
    expect(box.y + box.height, `width ${width}`).toBeLessThanOrEqual(height + 0.5);
    // Beside the selection, close to the highlight (native iOS menu is cleared on touch).
    if (sel.bottom + 16 + box.height < height - 12) expect(box.y, `width ${width}`).toBeGreaterThanOrEqual(sel.bottom + 6);
    if (width === 320 || width === 507) await page.screenshot({ path: `${shots}/${tag(info.project.name)}_split_${width}.png` });
    await page.keyboard.press("Escape");
    await expect(pop).toHaveCount(0);
  }
});

test("touch selection that arrives only as selectionchange (handles dragged) still opens the chips", async ({ page }, info) => {
  test.skip(!pad(info.project.name) && info.project.name !== "webkit-iphone", "touch devices");
  await mockAi(page);
  await fresh(page);
  await openChapter(page);
  await page.evaluate((target) => {
    const doc = document.querySelector("iframe")!.contentDocument!;
    const walker = doc.createTreeWalker(doc.getElementById("flow")!, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      const match = new RegExp(target).exec(node.data);
      if (!match) continue;
      const range = doc.createRange();
      range.setStart(node, match.index);
      range.setEnd(node, match.index + match[0].length);
      doc.getSelection()!.removeAllRanges();
      doc.getSelection()!.addRange(range); // fires selectionchange only: no mouseup, no touchend
      return;
    }
  }, "a\\s+distant\\s+relation");
  await expect(page.getByTestId("chips")).toBeVisible();
  await expect(page.getByTestId("chips").getByRole("button", { name: "Save to Vault" })).toBeVisible();
});

test("answers stream word by word on this browser, end to end through the real server (no batching)", async ({ page }, info) => {
  // The app server on 4733 talks to a fake Gemini that sends one word every 60 ms. Nothing is mocked in the page.
  await fresh(page, STREAM);
  await openChapter(page);
  await select(page, "was entailed, in default of heirs male, on a distant relation");
  await page.evaluate(() => {
    const w = window as unknown as { __paint: { t: number; words: number }[] };
    w.__paint = [];
    const start = () => {
      const answer = document.querySelector("[data-testid=answer]");
      if (!answer) return requestAnimationFrame(start);
      new MutationObserver(() => {
        const words = (answer.textContent || "").trim().split(/\s+/).filter(Boolean).length;
        const last = w.__paint[w.__paint.length - 1];
        if (!last || last.words !== words) w.__paint.push({ t: performance.now(), words });
      }).observe(answer, { subtree: true, childList: true, characterData: true });
    };
    start();
    window.__vellumDeltas = [];
  });
  await page.getByTestId("chips").getByRole("button", { name: "What is the author saying?" }).click();
  await expect(page.getByTestId("answer")).toContainText("their daughters", { timeout: 20_000 });
  await expect(page.getByTestId("answer").locator(".caret")).toHaveCount(0);
  const { deltas, paint } = await page.evaluate(() => ({
    deltas: window.__vellumDeltas || [],
    paint: (window as unknown as { __paint: { t: number; words: number }[] }).__paint,
  }));
  const gaps = deltas.slice(1).map((t, i) => t - deltas[i]);
  const spanMs = deltas[deltas.length - 1] - deltas[0];
  const bursts = gaps.filter((gap) => gap < 5).length;
  const paintSteps = paint.length;
  const maxWordJump = Math.max(...paint.slice(1).map((p, i) => p.words - paint[i].words));
  console.log(`STREAM ${info.project.name} chunks=${deltas.length} spanMs=${spanMs} medianGap=${[...gaps].sort((a, b) => a - b)[gaps.length >> 1]} burstGaps=${bursts} paintSteps=${paintSteps} maxWordsPerPaint=${maxWordJump}`);
  // 37 words at 60 ms upstream: chunks must arrive spread over ~2 s, not in one lump at the end.
  expect(deltas.length).toBeGreaterThanOrEqual(30);
  expect(spanMs).toBeGreaterThan(1500);
  expect(bursts).toBeLessThan(deltas.length / 4);
  // And the screen shows it a word or two at a time.
  expect(paintSteps).toBeGreaterThanOrEqual(25);
  expect(maxWordJump).toBeLessThanOrEqual(3);
  if (pad(info.project.name)) await page.screenshot({ path: `${shots}/${tag(info.project.name)}_streamed_answer.png` });
});
