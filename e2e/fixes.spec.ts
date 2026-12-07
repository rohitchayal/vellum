import { expect, test, type Page, type TestInfo } from "playwright/test";
import { bringIntoView, goToChapter, mockAi, openBook, select, selectionRect } from "./helpers";
import { draw } from "./pen";

/** Rohit's iPhone feedback, one test per item (all five profiles). Screenshots: shots/fix_*. */
const shots = "/workspace/ereaders/shots";
const PHRASE = "a single man in possession of a good fortune";
const ARTICLE = "http://127.0.0.1:4799/long-article.html";
test.use({ serviceWorkers: "block" });

/** Let open/close animations finish before a screenshot. */
const settle = (page: Page) => page.waitForTimeout(400);
const name = (info: TestInfo) => info.project.name.replace(/-/g, "_");
const touch = (info: TestInfo) => ["webkit-iphone", "ipad-mini", "ipad-mini-landscape"].includes(info.project.name);
const phone = (info: TestInfo) => info.project.name === "webkit-iphone";
const pad = (info: TestInfo) => info.project.name.startsWith("ipad");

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
}

async function tapAt(page: Page, info: TestInfo, x: number, y: number) {
  if (touch(info)) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
}

async function saveKept(page: Page) {
  await bringIntoView(page, PHRASE);
  await select(page, PHRASE);
  await page.getByTestId("chips").getByRole("button", { name: "Save to Vault" }).click();
  await expect(page.getByTestId("saved")).toBeVisible();
}

/** Centre of the kept passage on screen (page coordinates). */
async function keptCentre(page: Page) {
  const read = () => page.evaluate(() => {
    const frame = document.querySelector("iframe")!;
    const view = frame.contentWindow as unknown as { CSS: { highlights: Map<string, Set<Range>> } };
    const range = [...(view.CSS.highlights.get("vellum") || [])][0];
    const box = frame.getBoundingClientRect();
    // The visible piece of the passage (a range can run on into the next column).
    const rect = [...range.getClientRects()].find((r) => r.width > 4 && r.left >= 0 && r.right <= box.width && r.top >= 0 && r.bottom <= box.height)!;
    return { x: Math.round(box.left + rect.left + Math.min(40, rect.width / 2)), y: Math.round(box.top + rect.top + rect.height / 2) };
  });
  // Wait for the page to stop moving (a turn settles with an ease-out).
  let last = await read();
  for (;;) {
    await page.waitForTimeout(150);
    const next = await read();
    if (next.x === last.x && next.y === last.y) return next;
    last = next;
  }
}

const painted = (page: Page) => page.evaluate(() => {
  const view = document.querySelector("iframe")!.contentWindow as unknown as { CSS: { highlights: Map<string, Set<Range>> } };
  return view.CSS.highlights.get("vellum")?.size || 0;
});

async function stored(page: Page) {
  return page.evaluate(() => new Promise<{ id: string; deleted?: boolean; note?: string; ink?: { pad?: boolean; strokes: string[] } }[]>((resolve) => {
    const open = indexedDB.open("vellum");
    open.onsuccess = () => {
      const request = open.result.transaction("highlights").objectStore("highlights").getAll();
      request.onsuccess = () => { resolve(request.result); open.result.close(); };
    };
  }));
}

function inside(box: { x: number; y: number; width: number; height: number }, view: { width: number; height: number }) {
  return box.x >= 0 && box.y >= 0 && box.x + box.width <= view.width + 0.5 && box.y + box.height <= view.height + 0.5;
}

test("1 · Handwrite never traps: close, Done, Escape, tap outside, and an error boundary", async ({ page }, info) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await openPride(page);
  await saveKept(page);
  const view = page.viewportSize()!;
  const reachPen = async () => {
    if (!(await page.getByTestId("handwrite").isVisible())) {
      // A phone's note sheet is Apple Books-clean (no footer): close it, then Handwrite from the kept passage's menu.
      if (await page.getByTestId("note-head").isVisible()) {
        await page.getByTestId("note-done").click();
        await expect(page.getByTestId("chips")).toHaveCount(0);
      }
      const at = await keptCentre(page);
      await tapAt(page, info, at.x, at.y);
      if (phone(info)) { await page.getByTestId("kept-menu").getByRole("menuitem", { name: /handwrit/i }).click(); return; }
      await page.getByTestId("kept-menu").getByRole("menuitem", { name: /comment/i }).click();
    }
  };
  const openInk = async () => {
    await reachPen();
    if (!(await page.getByTestId("ink-session").count())) await page.getByTestId("handwrite").click();
    await expect(page.getByTestId("ink-session")).toBeVisible();
  };
  await openInk();
  // Every control is on screen (the toolbar ran off a 390 px iPhone before: Done was unreachable).
  for (const id of ["ink-cancel", "ink-done"]) expect(inside((await page.getByTestId(id).boundingBox())!, view), id).toBe(true);
  await expect(page.getByTestId("ink-session")).toHaveAttribute("data-mode", phone(info) ? "pad" : "page");
  if (phone(info)) {
    // A finger writes on the card (no Pencil on an iPhone).
    const canvas = (await page.getByTestId("ink-canvas").boundingBox())!;
    await draw(page, [[[canvas.x + 60, canvas.y + 80, 0.5], [canvas.x + 120, canvas.y + 120, 0.5], [canvas.x + 200, canvas.y + 90, 0.5]]], { type: "touch" });
    await settle(page), await page.screenshot({ path: `${shots}/fix_handwrite_iphone_pad.png` });
  } else if (pad(info)) {
    await settle(page), await page.screenshot({ path: `${shots}/fix_handwrite_${name(info)}_page.png` });
  }
  await page.getByTestId("ink-done").click();
  await expect(page.getByTestId("ink-session")).toHaveCount(0);
  if (phone(info)) {
    await expect.poll(async () => (await stored(page))[0]?.ink?.pad).toBe(true);
    await expect(page.getByTestId("ink-mark")).toHaveCount(1);
  }
  // Escape leaves.
  await openInk();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("ink-session")).toHaveCount(0);
  // The close button leaves.
  await openInk();
  await page.getByTestId("ink-cancel").click();
  await expect(page.getByTestId("ink-session")).toHaveCount(0);
  // A tap outside leaves: the dimmed page above the card (phone), or away from the passage (page mode, finger).
  await openInk();
  if (phone(info)) await page.getByTestId("ink-scrim").click({ position: { x: 40, y: 40 } });
  else {
    await page.evaluate(() => {
      const canvas = document.querySelector("[data-testid=ink-canvas]")!;
      const init = { bubbles: true, pointerId: 91, pointerType: "touch", isPrimary: true, clientX: 30, clientY: innerHeight - 30 };
      canvas.dispatchEvent(new PointerEvent("pointerdown", init));
      canvas.dispatchEvent(new PointerEvent("pointerup", init));
    });
  }
  await expect(page.getByTestId("ink-session")).toHaveCount(0);
  // A crash inside the session closes it and the reader carries on.
  await page.evaluate(() => { (window as unknown as { __vellumCrashInk: boolean }).__vellumCrashInk = true; });
  page.removeAllListeners("pageerror");
  await reachPen();
  if (await page.getByTestId("handwrite").isVisible()) await page.getByTestId("handwrite").click();
  await expect(page.getByTestId("ink-session")).toHaveCount(0);
  await expect(page.getByTestId("ink-notice")).toContainText("closed after an error");
  await expect(page.getByTestId("app-crash")).toHaveCount(0);
  await page.evaluate(() => { (window as unknown as { __vellumCrashInk: boolean }).__vellumCrashInk = false; });
  const before = await page.getByTestId("page-label").textContent();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByTestId("page-label")).not.toHaveText(before!);
  expect(errors).toEqual([]);
});

test("2 · Companion with no selection is calm: one line, a close button, swipe or tap away", async ({ page }, info) => {
  await openPride(page);
  await page.getByRole("button", { name: "Companion" }).click();
  const sheet = info.project.name === "chromium" || info.project.name === "webkit" || info.project.name === "ipad-mini-landscape" ? page.getByTestId("companion") : page.getByTestId("sheet");
  await expect(sheet).toBeVisible();
  // No repeated title or meta; just the ask line.
  await expect(sheet.locator("h2")).toHaveCount(0);
  await expect(sheet).not.toContainText("Pride and Prejudice");
  await expect(sheet.getByTestId("companion-input")).toBeVisible();
  await expect(sheet.getByTestId("companion-input")).not.toBeFocused();
  if (phone(info) || pad(info)) await settle(page), await page.screenshot({ path: `${shots}/fix_companion_${name(info)}.png` });
  await sheet.getByTestId("companion-close").click();
  await expect(sheet).toHaveCount(0);
  if (await page.getByRole("button", { name: "Companion" }).isVisible()) {
    await page.getByRole("button", { name: "Companion" }).click();
    await sheet.getByTestId("companion-input").fill("Who is speaking?");
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
  }
  if (info.project.name === "webkit-iphone" || info.project.name === "ipad-mini") {
    // Swipe the sheet down by its header, and tap outside.
    await page.getByRole("button", { name: "Companion" }).click();
    await expect(sheet).toBeVisible();
    await page.evaluate(() => {
      const head = document.querySelector(".sheet .companion-head")!;
      const box = head.getBoundingClientRect();
      const init = { bubbles: true, pointerId: 31, pointerType: "touch", isPrimary: true, clientX: box.left + 60 };
      head.dispatchEvent(new PointerEvent("pointerdown", { ...init, clientY: box.top + 10 }));
      for (let i = 1; i <= 6; i++) window.dispatchEvent(new PointerEvent("pointermove", { ...init, clientY: box.top + 10 + i * 25 }));
      window.dispatchEvent(new PointerEvent("pointerup", { ...init, clientY: box.top + 160 }));
    });
    await expect(sheet).toHaveCount(0);
    await page.getByRole("button", { name: "Companion" }).click();
    await page.getByTestId("sheet-backdrop").click({ position: { x: 30, y: 120 } });
    await expect(sheet).toHaveCount(0);
  }
});

/** Dispatch a touch drag inside the page (synthetic pointers: Playwright has no swipe). */
async function swipe(page: Page, from: number, to: number, release = true) {
  return page.evaluate(async ({ from, to, release }) => {
    const doc = document.querySelector("iframe")!.contentDocument!;
    const w = doc.documentElement.clientWidth;
    const init = { pointerType: "touch", isPrimary: true, pointerId: 17, bubbles: true, cancelable: true, clientY: 260 };
    const scroller = doc.getElementById("scroller")!;
    const flow = doc.getElementById("flow")!;
    // How far the page has moved: the turn's scroll position less the flow's live transform while the finger is down.
    const at = () => scroller.scrollLeft - (new DOMMatrixReadOnly(getComputedStyle(flow).transform === "none" ? undefined : getComputedStyle(flow).transform).m41 || 0);
    const start = at();
    doc.body.dispatchEvent(new PointerEvent("pointerdown", { ...init, clientX: w * from }));
    const mids: number[] = [];
    for (let i = 1; i <= 10; i++) {
      doc.body.dispatchEvent(new PointerEvent("pointermove", { ...init, clientX: w * (from + ((to - from) * i) / 10) }));
      await new Promise((resolve) => setTimeout(resolve, 16));
      mids.push(at() - start);
    }
    if (release) doc.body.dispatchEvent(new PointerEvent("pointerup", { ...init, clientX: w * to }));
    return { mids, width: w };
  }, { from, to, release });
}

test("3 · Books: the page follows a swipe and settles; edge taps turn only with a mouse; long press selects. Articles scroll", async ({ page }, info) => {
  await openPride(page);
  const label = page.getByTestId("page-label");
  if (pad(info) || phone(info)) {
    // This measures the slide; the touch screens' default curl has its own test (v42.spec).
    await page.evaluate(() => localStorage.setItem("vellum:page-turn", "slide"));
    await page.reload();
    await expect(label).toHaveText(/\d/);
    await page.waitForTimeout(600);
  }
  const first = await label.textContent();
  // Mid-swipe the page is part way across, following the finger (not a jump at the end).
  const { mids, width } = await swipe(page, 0.8, 0.35);
  expect(mids[4]).toBeGreaterThan(width * 0.1);
  expect(mids[4]).toBeLessThan(mids[9]);
  await expect(label).not.toHaveText(first!);
  const second = await label.textContent();
  // A short drag springs back.
  await swipe(page, 0.6, 0.55);
  await page.waitForTimeout(400);
  await expect(label).toHaveText(second!);
  expect(await page.evaluate(() => { const s = document.querySelector("iframe")!.contentDocument!.getElementById("scroller")!; return s.scrollLeft % 1; })).toBeLessThan(1);
  // Back with a swipe the other way.
  await swipe(page, 0.2, 0.75);
  await expect(label).toHaveText(first!);
  // While text is selected (a long press), a drag adjusts the selection instead of turning.
  await select(page, PHRASE);
  const held = await label.textContent();
  await swipe(page, 0.8, 0.3);
  await page.waitForTimeout(400);
  await expect(label).toHaveText(held!);
  await page.keyboard.press("Escape");
  // On touch screens a tap never turns (only a swipe does); with a mouse an edge click still turns.
  const frame = (await page.locator("iframe[data-testid=page]").boundingBox())!;
  await tapAt(page, info, frame.x + frame.width * 0.92, frame.y + frame.height * 0.5);
  if (pad(info) || phone(info)) { await page.waitForTimeout(400); await expect(label).toHaveText(held!); }
  else await expect(label).not.toHaveText(held!);

  // Articles: one continuous column that scrolls vertically.
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await page.getByRole("button", { name: "Add link" }).click();
  await page.getByLabel("Article link").fill(ARTICLE);
  await page.getByTestId("link-form").getByRole("button", { name: "Open" }).click();
  await expect(page.getByTestId("reader")).toHaveAttribute("data-kind", "article", { timeout: 15_000 });
  await expect(label).toHaveText(/\d+%/);
  const shape = await page.evaluate(() => {
    const doc = document.querySelector("iframe")!.contentDocument!;
    const s = doc.getElementById("scroller")!;
    return { scroll: doc.getElementById("flow")!.dataset.scroll, tall: s.scrollHeight > s.clientHeight + 100, wide: s.scrollWidth > s.clientWidth + 2, overflowY: getComputedStyle(s).overflowY };
  });
  expect(shape).toEqual({ scroll: "1", tall: true, wide: false, overflowY: "auto" });
  const target = await page.evaluate(() => { const s = document.querySelector("iframe")!.contentDocument!.getElementById("scroller")!; s.scrollTop = Math.round((s.scrollHeight - s.clientHeight * 1.4) * 0.6); return s.scrollTop; });
  await expect(label).not.toHaveText("0%");
  const pct = await label.textContent();
  // An edge tap in an article does not jump.
  const top = () => page.evaluate(() => document.querySelector("iframe")!.contentDocument!.getElementById("scroller")!.scrollTop);
  const before = await top();
  await tapAt(page, info, frame.x + frame.width * 0.92, frame.y + frame.height * 0.5);
  await page.waitForTimeout(300);
  expect(Math.abs((await top()) - before)).toBeLessThan(2);
  if (phone(info) || pad(info)) await settle(page), await page.screenshot({ path: `${shots}/fix_article_scroll_${name(info)}.png` });
  // The place is kept: back to the library and in again.
  await page.waitForTimeout(400);
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await page.getByRole("button", { name: "On Slow Reading" }).first().click();
  await expect(label).toHaveText(/\d+%/);
  await expect.poll(async () => Math.abs((await top()) - target)).toBeLessThan(40);
  await expect.poll(async () => Math.abs(parseInt((await label.textContent())!) - parseInt(pct!))).toBeLessThanOrEqual(4);
});

test("4 · Library: a clean grid or a list, no piles", async ({ page }, info) => {
  await fresh(page);
  await page.setInputFiles("input[type=file]", ["e2e/fixtures/pride.epub", "e2e/fixtures/frank.epub", "e2e/fixtures/emma.epub"]);
  await expect(page.getByRole("button", { name: "Pride and Prejudice" })).toBeVisible();
  await expect(page.getByTestId("covers")).toBeVisible();
  await expect(page.getByTestId("pile")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Piles" })).toHaveCount(0);
  if (phone(info) || pad(info)) await settle(page), await page.screenshot({ path: `${shots}/fix_library_grid_${name(info)}.png` });
  await page.getByTestId("view-list").click();
  await expect(page.getByTestId("list-row")).toHaveCount(3);
  if (phone(info) || pad(info)) await settle(page), await page.screenshot({ path: `${shots}/fix_library_list_${name(info)}.png` });
  await page.waitForTimeout(800); // settings are written a moment after the change
  await page.reload();
  await expect(page.getByTestId("list-row")).toHaveCount(3);
  await page.getByTestId("view-grid").click();
  await expect(page.getByTestId("covers")).toBeVisible();
  await page.getByTestId("list-row").first().waitFor({ state: "detached" });
});

test.describe("chrome", () => {
  // The real auto-hide (the other suites hold the bar up).
  test.use({ storageState: { cookies: [], origins: [] } });

  test("5 · Top bar: large, solid, auto-hides after ~3 s, back on a centre tap; hides on article scroll", async ({ page }, info) => {
    await openPride(page);
    const bar = page.getByTestId("reader-bar");
    await expect(bar).toHaveClass(/shown/);
    const look = await page.evaluate(() => {
      const bar = document.querySelector(".reader-bar")!;
      const style = getComputedStyle(bar);
      const sizes = [...bar.querySelectorAll("button")].map((b) => parseFloat(getComputedStyle(b).fontSize));
      const icons = [...bar.querySelectorAll("svg")].map((svg) => svg.getBoundingClientRect().width);
      const targets = [...bar.querySelectorAll("button")].filter((b) => (b as HTMLElement).offsetParent).map((b) => b.getBoundingClientRect().height);
      return { blur: (style as unknown as Record<string, string>).backdropFilter || (style as unknown as Record<string, string>).webkitBackdropFilter || "none", bg: style.backgroundColor, minFont: Math.min(...sizes), minIcon: Math.min(...icons), minTarget: Math.min(...targets), title: parseFloat(getComputedStyle(bar.querySelector(".chapter")!).fontSize) };
    });
    expect(look.blur).toBe("none");
    expect(look.bg).not.toMatch(/rgba\(.*,\s*0(\.\d+)?\)$/);
    expect(look.minFont).toBeGreaterThanOrEqual(17);
    expect(look.minIcon).toBeGreaterThanOrEqual(22);
    expect(look.minTarget).toBeGreaterThanOrEqual(44);
    expect(look.title).toBeGreaterThanOrEqual(15);
    if (phone(info) || pad(info)) await settle(page), await page.screenshot({ path: `${shots}/fix_topbar_${name(info)}.png` });
    // Gone after about three seconds of reading, with the progress line.
    await expect(bar).not.toHaveClass(/shown/, { timeout: 4500 });
    await expect(page.locator(".reader-foot")).not.toHaveClass(/shown/);
    if (phone(info) || pad(info)) await settle(page), await page.screenshot({ path: `${shots}/fix_reading_${name(info)}.png` });
    // The text does not move when the chrome comes and goes (no reflow).
    const frameBefore = (await page.locator("iframe[data-testid=page]").boundingBox())!;
    const frame = frameBefore;
    await tapAt(page, info, frame.x + frame.width / 2, frame.y + frame.height / 2);
    await expect(bar).toHaveClass(/shown/);
    expect((await page.locator("iframe[data-testid=page]").boundingBox())!.y).toBe(frameBefore.y);
    // A page turn sends it away again.
    await page.keyboard.press("ArrowRight");
    await expect(bar).not.toHaveClass(/shown/);
    // Articles: scrolling down hides it.
    await tapAt(page, info, frame.x + frame.width / 2, frame.y + frame.height / 2);
    await expect(bar).toHaveClass(/shown/);
    await bar.getByRole("button", { name: "Library" }).click();
    await page.getByRole("button", { name: "Add link" }).click();
    await page.getByLabel("Article link").fill(ARTICLE);
    await page.getByTestId("link-form").getByRole("button", { name: "Open" }).click();
    await expect(page.getByTestId("reader")).toHaveAttribute("data-kind", "article", { timeout: 15_000 });
    await expect(bar).toHaveClass(/shown/);
    await expect(page.getByTestId("page-label")).toHaveText(/\d+%/);
    for (let i = 1; i <= 4; i++) {
      await page.evaluate((y) => { document.querySelector("iframe")!.contentDocument!.getElementById("scroller")!.scrollTop = y; }, i * 120);
      await page.waitForTimeout(50);
    }
    await expect(bar).not.toHaveClass(/shown/, { timeout: 1500 });
  });
});

test("6 · Save to Vault shows 'Saved · Undo'; Undo removes the entry and the highlight (synced tombstone)", async ({ page }, info) => {
  await openPride(page);
  await saveKept(page);
  const toast = page.getByTestId("toast");
  await expect(toast).toContainText("Saved");
  expect(await painted(page)).toBe(1);
  if (phone(info) || pad(info)) await settle(page), await page.screenshot({ path: `${shots}/fix_saved_undo_${name(info)}.png` });
  await toast.getByTestId("toast-undo").click();
  await expect.poll(() => painted(page)).toBe(0);
  await expect.poll(async () => (await stored(page))[0]?.deleted).toBe(true);
  // The tombstone is queued for the server.
  const queued = await page.evaluate(() => new Promise<string>((resolve) => {
    const open = indexedDB.open("vellum");
    open.onsuccess = () => {
      const request = open.result.transaction("outbox").objectStore("outbox").getAll();
      request.onsuccess = () => { resolve(JSON.stringify(request.result)); open.result.close(); };
    };
  }));
  expect(queued).toContain("deleted");
  // And it goes away on its own after ~6 s.
  await saveKept(page);
  await expect(toast).toBeVisible();
  await expect(toast).toHaveCount(0, { timeout: 8000 });
  expect(await painted(page)).toBe(1);
});

test("7 · Comment ready without a tap: typing goes in; no keyboard pops on touch; Pencil writes at once", async ({ page }, info) => {
  await openPride(page);
  await saveKept(page);
  const comment = page.getByTestId("comment");
  await expect(comment).toBeVisible();
  if (touch(info)) await expect(comment).not.toBeFocused();
  else await expect(comment).toBeFocused();
  // A hardware keyboard: just type.
  await page.keyboard.type("wry");
  await expect(comment).toHaveValue(/wry$/);
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await stored(page))[0]?.note).toBe("wry");
  if (pad(info)) {
    // Apple Pencil on the sheet starts a handwritten note right away (no Handwrite button).
    if (await page.getByTestId("chips").count()) await page.keyboard.press("Escape");
    const at = await keptCentre(page);
    await tapAt(page, info, at.x, at.y);
    await page.getByTestId("kept-menu").getByRole("menuitem", { name: /comment/i }).click();
    // The note card springs up; measure once it has settled.
    await page.waitForTimeout(100);
    await page.getByTestId("chips").evaluate((node) => Promise.all(node.getAnimations().map((a) => a.finished))).catch(() => undefined);
    const sheet = (await page.getByTestId("chips").boundingBox())!;
    // Write on the sheet's footer (not in the comment box, where Scribble would turn it into text).
    const foot = (await page.locator(".pop-foot").boundingBox()) || { x: sheet.x, y: sheet.y + sheet.height - 36, height: 36 };
    const y = foot.y + Math.max(8, foot.height / 2);
    await draw(page, [[[foot.x + 20, y, 0.5], [foot.x + 80, y + 6, 0.5]]], { type: "pen" });
    await expect(page.getByTestId("ink-session")).toBeVisible();
    await page.getByTestId("ink-done").click();
  }
  if (phone(info)) await expect(page.getByTestId("handwrite").or(page.getByTestId("kept-menu"))).toHaveCount(1);
});

test("8 · Tapping a kept passage: Delete (with Undo), Edit comment, Ask, Open in Vault", async ({ page }, info) => {
  await openPride(page);
  await saveKept(page);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("chips")).toHaveCount(0);
  const at = await keptCentre(page);
  await tapAt(page, info, at.x, at.y);
  const menu = page.getByTestId("kept-menu");
  await expect(menu).toBeVisible();
  // (A phone adds Handwrite: its note sheet has no pencil footer.)
  await expect(menu.getByRole("menuitem")).toHaveText(phone(info) ? ["Delete", "Comment", "Handwrite", "Ask", "Open in Vault"] : ["Delete", "Comment", "Ask", "Open in Vault"]);
  if (phone(info) || pad(info)) await settle(page), await page.screenshot({ path: `${shots}/fix_kept_menu_${name(info)}.png` });
  await menu.getByRole("menuitem", { name: "Delete" }).click();
  await expect.poll(() => painted(page)).toBe(0);
  await expect(page.getByTestId("toast")).toContainText("Highlight deleted");
  await page.getByTestId("toast-undo").click();
  await expect.poll(() => painted(page)).toBe(1);
  await expect.poll(async () => (await stored(page))[0]?.deleted).toBe(false);
  // Comment opens the field; Ask shows the questions.
  await tapAt(page, info, at.x, at.y);
  await menu.getByRole("menuitem", { name: "Comment" }).click();
  await expect(page.getByTestId("comment")).toBeVisible();
  await page.keyboard.press("Escape");
  await tapAt(page, info, at.x, at.y);
  await menu.getByRole("menuitem", { name: "Ask" }).click();
  await expect(page.getByTestId("chips").getByRole("button", { name: /Explain simply|What/ }).first()).toBeVisible();
  await page.keyboard.press("Escape");
  await tapAt(page, info, at.x, at.y);
  await menu.getByRole("menuitem", { name: "Open in Vault" }).click();
  await expect(page.getByTestId("vault-item")).toHaveCount(1);
});

test("9 · Phones: the chips float next to the highlight; the kept colour is clean per theme", async ({ page }, info) => {
  test.skip(!phone(info), "phone layout");
  await openPride(page);
  for (const phrase of [PHRASE, "Chapter 2, passage 1"]) {
    await bringIntoView(page, phrase);
    await select(page, phrase);
    const pop = (await page.getByTestId("chips").boundingBox())!;
    const sel = await selectionRect(page);
    const gap = pop.y >= sel.bottom ? pop.y - sel.bottom : sel.top - (pop.y + pop.height);
    expect(gap, `${phrase}: pop ${pop.y}-${pop.y + pop.height} vs selection ${sel.top}-${sel.bottom}`).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThan(48);
    expect(pop.y).toBeGreaterThan(40); // not glued to the very top or bottom edge as a dock
    await settle(page), await page.screenshot({ path: `${shots}/fix_chips_near_${phrase === PHRASE ? "top" : "lower"}.png` });
    await page.keyboard.press("Escape");
  }
  await saveKept(page);
  // Saving clears the native selection, so the kept colour is not mixed with iOS's blue.
  expect(await page.evaluate(() => document.querySelector("iframe")!.contentDocument!.getSelection()!.toString())).toBe("");
  await page.keyboard.press("Escape");
  for (const theme of ["Light", "Paper", "Dim", "Dark", "Black"]) {
    await page.getByRole("button", { name: "Aa" }).click();
    await page.getByTestId("settings").getByRole("radio", { name: theme }).click();
    await page.getByTestId("settings").getByRole("button", { name: "Done" }).click();
    await settle(page), await page.screenshot({ path: `${shots}/fix_highlight_${theme.toLowerCase()}_iphone.png`, clip: { x: 0, y: 60, width: 390, height: 260 } });
  }
});
