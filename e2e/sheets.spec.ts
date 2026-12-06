import { expect, test, type Page, type TestInfo } from "playwright/test";
import { bringIntoView, goToChapter, mockAi, openBook, select } from "./helpers";

/**
 * Sheets (Rohit's iPhone feedback, t100u): nothing behind a sheet scrolls, sheets sit on the keyboard without
 * jumping, and the capture sheet has one primary action. All five profiles.
 */
test.use({ serviceWorkers: "block" });
const PHRASE = "a single man in possession of a good fortune";
const ARTICLE = "http://127.0.0.1:4799/long-article.html";
const touch = (info: TestInfo) => ["webkit-iphone", "ipad-mini", "ipad-mini-landscape"].includes(info.project.name);
const phone = (info: TestInfo) => info.project.name === "webkit-iphone";

async function fresh(page: Page) {
  await mockAi(page);
  await page.goto("/");
  await page.evaluate(() => indexedDB.deleteDatabase("vellum"));
  await page.reload();
}

/** A simulated on-screen keyboard: the visual viewport loses `h` px at the bottom (0 puts it away). */
async function keyboard(page: Page, h: number) {
  await page.evaluate((h) => {
    const view = window.visualViewport!;
    const full = window.innerHeight;
    Object.defineProperty(view, "height", { configurable: true, get: () => full - h });
    view.dispatchEvent(new Event("resize"));
  }, h);
  await page.waitForTimeout(150);
}

/** Touch and wheel gestures on a point: were they cancelled (so the browser cannot scroll or rubber-band)? */
async function gestureBlocked(page: Page, x: number, y: number, inFrame = false) {
  return page.evaluate(({ x, y, inFrame }) => {
    const frame = document.querySelector("iframe");
    const doc = inFrame && frame ? frame.contentDocument! : document;
    const box = inFrame && frame ? frame.getBoundingClientRect() : { left: 0, top: 0 };
    const px = x - box.left;
    const py = y - box.top;
    const target = doc.elementFromPoint(px, py) || doc.body;
    const results: Record<string, boolean> = {};
    if ("TouchEvent" in window) {
      // WebKit has no Touch constructor; there the events go without touch points (a zero-length move).
      const View = (doc.defaultView || window) as typeof window;
      let make = (type: string, dy: number): Event => {
        const point = [new View.Touch({ identifier: 7, target, clientX: px, clientY: py + dy })];
        return new View.TouchEvent(type, { bubbles: true, cancelable: true, touches: type === "touchend" ? [] : point, changedTouches: point });
      };
      try { make("touchstart", 0); } catch {
        make = (type) => { const event = doc.createEvent("TouchEvent"); event.initEvent(type, true, true); return event; };
      }
      target.dispatchEvent(make("touchstart", 0));
      const move = make("touchmove", -80);
      target.dispatchEvent(move);
      target.dispatchEvent(make("touchend", -80));
      results.touch = move.defaultPrevented;
    }
    const wheel = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 240, clientX: px, clientY: py });
    target.dispatchEvent(wheel);
    results.wheel = wheel.defaultPrevented;
    return results;
  }, { x, y, inFrame });
}

async function openPride(page: Page) {
  await fresh(page);
  await page.setInputFiles("input[type=file]", ["e2e/fixtures/pride.epub"]);
  await openBook(page, "Pride and Prejudice");
  await goToChapter(page, "Chapter 2");
}

async function openNote(page: Page, info: TestInfo) {
  await bringIntoView(page, PHRASE);
  await select(page, PHRASE);
  await page.getByTestId("chips").getByRole("button", { name: "Save to Vault" }).click();
  await expect(page.getByTestId("saved")).toBeVisible();
  const comment = page.getByTestId("comment");
  if (touch(info)) await comment.tap();
  else await comment.click();
  await expect(comment).toBeFocused();
}

test("capture sheet: Apple-style chrome and one primary action", async ({ page }, info) => {
  await fresh(page);
  await page.getByTestId("capture-open").click();
  const sheet = page.getByTestId("capture-sheet");
  await expect(sheet.getByRole("dialog", { name: "New capture" })).toBeVisible();
  await expect(sheet.getByRole("heading", { name: "New capture" })).toBeVisible();
  // Choices: one primary (Paste or write), Voice and Photo as secondaries, a close; no Keep/add yet.
  await expect(sheet.getByTestId("inbox-open")).toBeVisible();
  await expect(sheet.getByTestId("inbox-mic")).toBeVisible();
  await expect(sheet.getByTestId("inbox-photo")).toBeVisible();
  await expect(sheet.getByTestId("capture-close")).toBeVisible();
  await expect(sheet.getByTestId("inbox-add")).toHaveCount(0);
  await page.waitForTimeout(550); // let the sheet finish rising (it scales in)
  for (const id of ["inbox-open", "inbox-mic", "inbox-photo", "capture-close"]) {
    const box = (await sheet.getByTestId(id).boundingBox())!;
    expect(box.height, id).toBeGreaterThanOrEqual(44);
    expect(box.width, id).toBeGreaterThanOrEqual(44);
  }
  if (phone(info)) await expect(sheet.locator(".vsheet-grab i")).toBeVisible();
  // Writing: a title on the left and a single round ✓ on the right, enabled once there is text.
  await sheet.getByTestId("inbox-open").click();
  const field = sheet.getByTestId("inbox-field");
  await expect(field).toBeFocused();
  expect(parseFloat(await field.evaluate((el) => getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
  const keep = sheet.getByTestId("inbox-add");
  await expect(keep).toHaveCount(1);
  await expect(keep).toBeDisabled();
  await expect(sheet.getByRole("button", { name: /^Keep|^Add$/ })).toHaveCount(1);
  await expect(sheet.getByRole("button", { name: "Cancel" })).toHaveCount(0);
  await page.keyboard.type("Margins are a conversation");
  await expect(keep).toBeEnabled();
  await expect(keep).toHaveAccessibleName("Keep idea");
  await expect(sheet.getByRole("heading", { name: "Idea" })).toBeVisible();
  await keep.click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId("capture-toast")).toHaveText("Idea kept");
});

test("scroll lock: the page behind a sheet stays put, and comes back to the same place", async ({ page }, info) => {
  await fresh(page);
  // Make Home taller than the screen.
  await page.locator(".stage").evaluate((stage) => { const pad = document.createElement("div"); pad.style.height = "3000px"; pad.className = "test-tall"; stage.appendChild(pad); stage.scrollTop = 240; });
  const stageTop = () => page.locator(".stage").evaluate((stage) => stage.scrollTop);
  expect(await stageTop()).toBe(240);
  await page.getByTestId("capture-open").click();
  const sheet = page.getByTestId("capture-sheet");
  await expect(sheet).toBeVisible();
  await page.waitForTimeout(550);
  expect(await page.evaluate(() => getComputedStyle(document.body).position)).toBe("fixed");
  const card = (await sheet.locator(".vsheet").boundingBox())!;
  const view = page.viewportSize()!;
  // On the dimmed backdrop, and on the sheet itself: both gestures are cancelled and nothing moves.
  for (const [x, y] of [[view.width / 2, Math.max(8, card.y / 2)], [card.x + card.width / 2, card.y + 30]]) {
    const blocked = await gestureBlocked(page, x, y);
    if ("touch" in blocked) expect(blocked.touch).toBe(true);
    expect(blocked.wheel).toBe(true);
    if (!touch(info)) { await page.mouse.move(x, y); await page.mouse.wheel(0, 400); }
  }
  await page.waitForTimeout(200);
  expect(await stageTop()).toBe(240);
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  expect(await page.evaluate(() => getComputedStyle(document.body).position)).not.toBe("fixed");
  expect(await stageTop()).toBe(240);
});

test("scroll lock: a book's note sheet holds the page (no scroll, no page turn), and the passage stays kept", async ({ page }, info) => {
  await openPride(page);
  const label = page.getByTestId("page-label");
  const held = await label.textContent();
  await openNote(page, info);
  const pop = page.getByTestId("chips");
  if (touch(info)) {
    // Touch screens: an iOS-style note sheet — Note, the time, a round ✓, the passage, a borderless field.
    await expect(pop).toHaveClass(/note-sheet/);
    await expect(page.getByTestId("note-head").getByRole("heading", { name: "Note" })).toBeVisible();
    await expect(page.getByTestId("note-quote")).toContainText(PHRASE);
    await expect(page.getByTestId("note-done")).toHaveAccessibleName("Done");
    await expect(page.getByTestId("comment")).toHaveAttribute("placeholder", "Add a note…");
    const done = (await page.getByTestId("note-done").boundingBox())!;
    expect(Math.min(done.width, done.height)).toBeGreaterThanOrEqual(44);
    expect(parseFloat(await page.getByTestId("comment").evaluate((el) => getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
    await expect(page.getByTestId("note-backdrop")).toBeVisible();
    await page.waitForTimeout(600);
    // Gestures on the page above the sheet are cancelled (inside the book's frame too), and no swipe turns the page.
    const frame = (await page.locator("iframe[data-testid=page]").boundingBox())!;
    const card = (await pop.boundingBox())!;
    const y = Math.max(frame.y + 4, Math.min(card.y - 6, frame.y + 20));
    const outer = await gestureBlocked(page, frame.x + frame.width / 2, card.y + 40);
    expect(outer.touch).toBe(true);
    const inner = await gestureBlocked(page, frame.x + frame.width / 2, y, true);
    expect(inner.touch).toBe(true);
    await page.evaluate(() => {
      const doc = document.querySelector("iframe")!.contentDocument!;
      const send = (type: string, x: number) => doc.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 100, pointerId: 9, pointerType: "touch", isPrimary: true }));
      send("pointerdown", 300); send("pointermove", 260); send("pointermove", 150); send("pointermove", 60); send("pointerup", 60);
    });
    await page.waitForTimeout(500);
    await expect(label).toHaveText(held!);
    await expect(pop).toBeVisible();
  }
  await page.keyboard.type("Irony, from the first line");
  await page.getByTestId("note-done").click();
  await expect(pop).toHaveCount(0);
  await expect(label).toHaveText(held!);
  expect(await page.evaluate(() => getComputedStyle(document.body).position)).not.toBe("fixed");
  // Kept, painted, with its note.
  await expect.poll(() => page.evaluate(() => {
    const view = document.querySelector("iframe")!.contentWindow as unknown as { CSS: { highlights: Map<string, Set<Range>> } };
    return view.CSS.highlights.get("vellum")?.size || 0;
  })).toBe(1);
});

test("scroll lock: an article does not scroll behind its kept passage, and keeps its place", async ({ page }, info) => {
  await fresh(page);
  await page.getByRole("button", { name: "Add link" }).click();
  await page.getByLabel("Article link").fill(ARTICLE);
  await page.getByTestId("link-form").getByRole("button", { name: "Open" }).click();
  await expect(page.getByTestId("reader")).toHaveAttribute("data-kind", "article", { timeout: 15_000 });
  await expect.poll(() => page.evaluate(() => {
    const s = document.querySelector("iframe")?.contentDocument?.getElementById("scroller");
    return s ? s.scrollHeight > s.clientHeight + 600 : false;
  }), { timeout: 15_000 }).toBe(true);
  const top = () => page.evaluate(() => document.querySelector("iframe")!.contentDocument!.getElementById("scroller")!.scrollTop);
  await page.evaluate(() => { const s = document.querySelector("iframe")!.contentDocument!.getElementById("scroller")!; s.scrollTop = 600; });
  await page.waitForTimeout(500);
  // Keep the first full sentence on screen.
  const phrase = await page.evaluate(() => {
    const doc = document.querySelector("iframe")!.contentDocument!;
    for (const p of doc.querySelectorAll("#flow p")) {
      const r = p.getBoundingClientRect();
      if (r.top > 60 && r.top < doc.documentElement.clientHeight * 0.45 && (p.textContent || "").length > 60) return (p.textContent || "").trim().slice(0, 40);
    }
    return "";
  });
  expect(phrase).not.toBe("");
  await select(page, phrase);
  await page.getByTestId("chips").getByRole("button", { name: "Save to Vault" }).click();
  await expect(page.getByTestId("saved")).toBeVisible();
  const comment = page.getByTestId("comment");
  if (touch(info)) await comment.tap(); else await comment.click();
  await page.waitForTimeout(400);
  const before = await top();
  const frame = (await page.locator("iframe[data-testid=page]").boundingBox())!;
  if (touch(info)) {
    const inner = await gestureBlocked(page, frame.x + frame.width / 2, frame.y + 30, true);
    expect(inner.touch).toBe(true);
    expect(inner.wheel).toBe(true);
  }
  await page.waitForTimeout(200);
  expect(await top()).toBe(before);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("chips")).toHaveCount(0);
  expect(await top()).toBe(before);
});

test("keyboard: the note sheet sits on the keyboard, the field stays in view, nothing jumps", async ({ page }, info) => {
  test.skip(!touch(info), "the note sheet is for touch screens; a laptop has no on-screen keyboard");
  await openPride(page);
  await openNote(page, info);
  await page.waitForTimeout(600);
  const frameBefore = (await page.locator("iframe[data-testid=page]").boundingBox())!;
  const kb = phone(info) ? 336 : 400;
  await keyboard(page, kb);
  await page.waitForTimeout(450);
  const view = page.viewportSize()!;
  const keyTop = view.height - kb;
  const pop = (await page.getByTestId("chips").boundingBox())!;
  const field = (await page.getByTestId("comment").boundingBox())!;
  const head = (await page.getByTestId("note-head").boundingBox())!;
  const quote = (await page.getByTestId("note-quote").boundingBox())!;
  // Anchored on the keyboard; the header, passage and field all visible above it, in order, without overlap.
  // (A phone's sheet sits right on the keyboard; an iPad's card floats 14px above it.)
  const gap = phone(info) ? 0 : 14;
  expect(Math.abs(pop.y + pop.height + gap - keyTop)).toBeLessThanOrEqual(2);
  expect(pop.y).toBeGreaterThanOrEqual(0);
  expect(head.y).toBeGreaterThanOrEqual(0);
  expect(quote.y).toBeGreaterThanOrEqual(head.y + head.height - 1);
  expect(field.y).toBeGreaterThanOrEqual(quote.y + quote.height - 1);
  expect(field.y + 40).toBeLessThanOrEqual(keyTop);
  // The page behind did not move (no slide, no jump).
  const frameAfter = (await page.locator("iframe[data-testid=page]").boundingBox())!;
  expect(Math.abs(frameAfter.y - frameBefore.y)).toBeLessThanOrEqual(1);
  expect(await page.locator(".frame-wrap").getAttribute("data-shift")).toBeNull();
  await page.keyboard.type("Typed with the keyboard up");
  await expect(page.getByTestId("comment")).toHaveValue("Typed with the keyboard up");
  // Keyboard away: the sheet stays (✓ closes it), on the bottom edge.
  await keyboard(page, 0);
  await page.getByTestId("comment").blur();
  await page.waitForTimeout(400);
  const down = (await page.getByTestId("chips").boundingBox())!;
  expect(Math.abs(down.y + down.height + gap - view.height)).toBeLessThanOrEqual(2);
  await page.getByTestId("note-done").click();
  await expect(page.getByTestId("chips")).toHaveCount(0);
});

test("keyboard: the capture sheet sits on the keyboard with its field in view", async ({ page }) => {
  await fresh(page);
  await page.getByTestId("capture-open").click();
  await page.getByTestId("inbox-open").click();
  await expect(page.getByTestId("inbox-field")).toBeFocused();
  await page.waitForTimeout(550);
  const kb = 336;
  await keyboard(page, kb);
  await page.waitForTimeout(300);
  const view = page.viewportSize()!;
  const keyTop = view.height - kb;
  const card = (await page.locator(".capture-panel").boundingBox())!;
  const field = (await page.getByTestId("inbox-field").boundingBox())!;
  const keep = (await page.getByTestId("inbox-add").boundingBox())!;
  expect(card.y + card.height).toBeLessThanOrEqual(keyTop + 1);
  expect(card.y).toBeGreaterThanOrEqual(0);
  expect(keep.y).toBeGreaterThanOrEqual(0);
  expect(field.y + 30).toBeLessThanOrEqual(keyTop);
  await keyboard(page, 0);
});
