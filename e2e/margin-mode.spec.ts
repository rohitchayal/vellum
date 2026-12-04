import { test, expect, type Locator, type Page } from "playwright/test";
import { mockAi, openBook, tapControl } from "./helpers";
import { wordStrokes } from "./pen";

// Margin mode (Pencil ink, phase 2 of the ink plan): a toggle gives the page writable margins and one fixed layout.
// The Pencil writes anywhere: full strength in the margins, translucent over the words. Notes are anchored to their
// line (a `margin-ink` sync record), come back on the right page, and sync. Fingers still turn pages.
const SERVER = "http://127.0.0.1:4734";
const SHOTS = "/workspace/ereaders/shots/margin";
test.use({ baseURL: SERVER, serviceWorkers: "block" });

const label = (name: string) => (name === "chromium" ? "laptop" : name === "webkit-iphone" ? "iphone" : "ipad");
const touchy = (page: Page) => page.evaluate(() => navigator.maxTouchPoints > 0);
async function tap(page: Page, locator: Locator) {
  if (await touchy(page)) return tapControl(page, locator);
  await locator.click();
}
const status = async (page: Page) => (await (await page.request.get(`${SERVER}/api/sync/status`)).json()) as { marginInk: number };

async function fresh(page: Page) {
  await mockAi(page);
  await page.request.post(`${SERVER}/api/__reset`);
  await page.goto("/");
  await page.evaluate(() => { indexedDB.deleteDatabase("vellum"); localStorage.clear(); localStorage.setItem("vellum:chrome-hold", "1"); });
  await page.reload();
  await page.setInputFiles("input[type=file]", ["e2e/fixtures/pg1342.epub"]);
  await openBook(page, "Pride and Prejudice");
}

async function chapter(page: Page, name: RegExp) {
  await tap(page, page.getByRole("button", { name: "Contents" }));
  await tap(page, page.getByTestId("toc").getByRole("button", { name }).first());
  await expect(page.getByTestId("page-label")).toHaveText(/Page \d+/);
  await page.waitForTimeout(500);
}

/** What the page shows: margin mode, its layout, and the notes laid out in this chapter part. */
async function frameState(page: Page) {
  return page.evaluate(() => {
    const doc = (document.querySelector("iframe") as HTMLIFrameElement).contentDocument!;
    const flow = doc.getElementById("flow")!;
    const side = doc.getElementById("vm-side");
    const text = doc.getElementById("vm-text");
    const style = text ? getComputedStyle(text) : null;
    return {
      margin: flow.dataset.margin === "1",
      mu: Number(flow.style.getPropertyValue("--mu")) || 0,
      font: parseFloat(getComputedStyle(flow).fontSize),
      padLeft: parseFloat(flow.style.paddingLeft) || 0,
      width: doc.documentElement.clientWidth,
      placed: Number(doc.documentElement.dataset.marginNotes || 0),
      sideNotes: side ? side.querySelectorAll("svg[data-note]").length : 0,
      textNotes: text ? text.querySelectorAll("svg[data-note]").length : 0,
      paths: side ? side.querySelectorAll("svg[data-note] path").length : 0,
      textOpacity: style ? Number(style.opacity) : 1,
      blend: style ? style.mixBlendMode : "",
    };
  });
}

/** Strokes (page coordinates) sent as pointer events inside the reading frame, like a Pencil, finger or mouse. */
async function write(page: Page, strokes: [number, number, number][][], type: "pen" | "touch" | "mouse" = "pen", options: { eraser?: boolean } = {}) {
  await page.evaluate(({ strokes, type, eraser }) => {
    const frame = document.querySelector("iframe") as HTMLIFrameElement;
    const box = frame.getBoundingClientRect();
    const doc = frame.contentDocument!;
    const View = frame.contentWindow as unknown as typeof window;
    let id = 300;
    for (const stroke of strokes) {
      id++;
      const fire = (kind: string, [x, y, p]: [number, number, number]) => {
        const target = doc.elementFromPoint(x - box.left, y - box.top) || doc.body;
        target.dispatchEvent(new View.PointerEvent(kind, { bubbles: true, cancelable: true, composed: true, pointerId: id, pointerType: type, isPrimary: true, button: kind === "pointermove" ? -1 : eraser ? 5 : 0, buttons: kind === "pointerup" ? 0 : eraser ? 32 : 1, clientX: x - box.left, clientY: y - box.top, pressure: kind === "pointerup" ? 0 : p }));
      };
      fire("pointerdown", stroke[0]);
      for (let i = 1; i < stroke.length; i++) fire("pointermove", stroke[i]);
      fire("pointerup", stroke[stroke.length - 1]);
    }
  }, { strokes, type, eraser: Boolean(options.eraser) });
  await page.waitForTimeout(120);
}

/** Where a phrase sits on the screen (page coordinates), or null if it is not on this page. */
async function phraseBox(page: Page, phrase: string) {
  return page.evaluate((phrase) => {
    const frame = document.querySelector("iframe") as HTMLIFrameElement;
    const doc = frame.contentDocument!;
    const box = frame.getBoundingClientRect();
    const walker = doc.createTreeWalker(doc.getElementById("flow")!, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      const hit = new RegExp(phrase.replace(/\s+/g, "\\s+")).exec(node.data);
      if (!hit) continue;
      const range = doc.createRange();
      range.setStart(node, hit.index);
      range.setEnd(node, hit.index + hit[0].length);
      const rects = [...range.getClientRects()].filter((r) => r.width > 1);
      const r = rects[0];
      const width = doc.documentElement.clientWidth;
      if (!r || r.left < 0 || r.right > width) return null;
      return { x: box.left + r.left, y: box.top + r.top, w: r.width, h: r.height, right: box.left + Math.max(...rects.map((q) => q.right)) };
    }
    return null;
  }, phrase);
}

async function turnTo(page: Page, phrase: string) {
  for (let i = 0; i < 30; i++) {
    if (await phraseBox(page, phrase)) return (await phraseBox(page, phrase))!;
    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(250);
  }
  throw new Error(`"${phrase}" never came into view`);
}

const line = (x1: number, y1: number, x2: number, y2: number, steps = 18): [number, number, number][] =>
  Array.from({ length: steps + 1 }, (_, i) => [x1 + ((x2 - x1) * i) / steps, y1 + ((y2 - y1) * i) / steps + Math.sin(i / 2) * 0.8, 0.45 + 0.2 * Math.sin(i / 4)]);
const ring = (cx: number, cy: number, rx: number, ry: number): [number, number, number][] =>
  Array.from({ length: 44 }, (_, i) => [cx + rx * Math.cos((i / 40) * Math.PI * 2 - 2.8), cy + ry * Math.sin((i / 40) * Math.PI * 2 - 2.8), 0.5]);
const arrow = (x1: number, y1: number, x2: number, y2: number): [number, number, number][][] => {
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const head = (turn: number) => line(x2, y2, x2 - 12 * Math.cos(angle + turn), y2 - 12 * Math.sin(angle + turn), 5);
  return [line(x1, y1, x2, y2, 16), head(0.5), head(-0.5)];
};

const PHRASE = "possession of a good fortune";

test("iPad: margin mode, Pencil in the margins and over the text, eraser, undo, clear, sync, back on the right page", async ({ page }, info) => {
  test.skip(info.project.name !== "ipad-mini", "iPad with an Apple Pencil");
  test.setTimeout(150_000);
  await fresh(page);
  await chapter(page, /^Chapter I\.$/i);
  const before = await frameState(page);
  expect(before.margin).toBe(false);

  await tap(page, page.getByTestId("margin-mode"));
  await expect(page.getByTestId("reader")).toHaveAttribute("data-margin", "1");
  await expect(page.getByTestId("margin-tools")).toBeVisible();
  await expect.poll(async () => (await frameState(page)).margin).toBe(true);
  const on = await frameState(page);
  // One fixed text size: 18 margin units, wide margins each side.
  expect(on.font).toBeCloseTo(18 * on.mu, 0);
  expect(on.padLeft).toBeGreaterThan(on.width * 0.18);
  // The text settings are locked while margin mode is on.
  await tap(page, page.getByRole("button", { name: "Aa" }));
  await expect(page.getByTestId("margin-locked")).toBeVisible();
  await expect(page.getByRole("slider", { name: "Text size" })).toBeDisabled();
  await expect(page.getByTestId("toast")).toHaveCount(0, { timeout: 12_000 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${SHOTS}/${label(info.project.name)}_settings_locked.png` });
  await tap(page, page.getByTestId("settings").getByRole("button", { name: "Done" }));

  const at = await turnTo(page, PHRASE);
  const frameBox = (await page.locator("iframe").boundingBox())!;
  const leftMargin = frameBox.x + on.padLeft;
  // Margin note: "NB" beside the line, and an arrow to it. Over the text: a ring round the phrase.
  await write(page, wordStrokes("IDEA", frameBox.x + 14, at.y - 4, 24));
  await write(page, arrow(frameBox.x + 30, at.y + 46, leftMargin - 8, at.y + at.h / 2));
  await page.waitForTimeout(2800); // a pause: the next strokes are a new note
  await write(page, [ring(at.x + at.w / 2, at.y + at.h / 2, at.w / 2 + 10, at.h / 2 + 6)]);
  await page.waitForTimeout(2800);
  // The marker, in the right margin, and a red pen word.
  await tap(page, page.getByTestId("margin-colour-red"));
  await write(page, wordStrokes("HOT", frameBox.x + frameBox.width - on.padLeft + 24, at.y + 70, 26));
  // The marker over a line of text (it joins the note just written).
  await tap(page, page.getByTestId("margin-marker"));
  const however = (await phraseBox(page, "However little known the feelings"))!;
  await write(page, [line(however.x + 2, however.y + however.h * 0.55, however.right + 2, however.y + however.h * 0.55, 30)]);
  await tap(page, page.getByTestId("margin-pen"));
  let state = await frameState(page);
  expect(state.placed).toBe(3);
  expect(state.sideNotes).toBe(3);
  expect(state.textNotes).toBe(3);
  // Over the words the ink is translucent and multiplied; in the margins it is full strength.
  expect(state.textOpacity).toBeCloseTo(0.5, 2);
  expect(state.blend).toBe("multiply");
  await expect.poll(async () => (await status(page)).marginInk, { timeout: 20_000 }).toBe(3);
  await expect(page.getByTestId("toast")).toHaveCount(0, { timeout: 12_000 });
  await page.screenshot({ path: `${SHOTS}/${label(info.project.name)}_margin_notes.png` });
  await page.screenshot({ path: `${SHOTS}/${label(info.project.name)}_margin_closeup.png`, clip: { x: 0, y: Math.max(0, at.y - 70), width: frameBox.width, height: 300 } });

  // A finger is a palm once the Pencil has been used: it does not draw.
  await write(page, [line(leftMargin - 60, at.y + 220, leftMargin - 56, at.y + 300)], "touch");
  expect((await frameState(page)).paths).toBe(state.paths);

  // The eraser (Pencil's eraser end) takes a whole stroke; undo brings it back; redo takes it away again.
  const pathsBefore = state.paths;
  await write(page, [line(at.x + at.w / 2 - 4, at.y + at.h / 2 - at.h / 2 - 6, at.x + at.w / 2 + 4, at.y + at.h / 2 - at.h / 2 - 6, 4)], "pen", { eraser: true });
  state = await frameState(page);
  expect(state.paths).toBe(pathsBefore - 1);
  expect(state.placed).toBe(2);
  await tap(page, page.getByTestId("margin-undo"));
  await expect.poll(async () => (await frameState(page)).paths).toBe(pathsBefore);
  await tap(page, page.getByTestId("margin-redo"));
  await expect.poll(async () => (await frameState(page)).paths).toBe(pathsBefore - 1);
  await tap(page, page.getByTestId("margin-undo"));
  await expect.poll(async () => (await frameState(page)).placed).toBe(3);

  // Clear page, then Undo from the toast.
  await tap(page, page.getByTestId("margin-clear"));
  await expect.poll(async () => (await frameState(page)).placed).toBe(0);
  await tap(page, page.getByTestId("toast-undo"));
  await expect.poll(async () => (await frameState(page)).placed).toBe(3);

  // Fingers still turn pages; the notes stay on their page.
  const pageLabel = await page.getByTestId("page-label").textContent();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByTestId("page-label")).not.toHaveText(pageLabel!);
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByTestId("page-label")).toHaveText(pageLabel!);

  // After a reload the notes are drawn again beside the same line.
  await page.waitForTimeout(800);
  await page.reload();
  await expect(page.getByTestId("page-label")).toHaveText(/Page \d+/, { timeout: 15_000 });
  await expect(page.getByTestId("reader")).toHaveAttribute("data-margin", "1");
  await chapter(page, /^Chapter I\.$/i);
  await turnTo(page, PHRASE);
  await expect.poll(async () => (await frameState(page)).placed).toBe(3);

  // Margin mode off: free text size again, and the notes are put away (they only line up in margin mode).
  await tap(page, page.getByTestId("margin-mode"));
  await expect(page.getByTestId("reader")).not.toHaveAttribute("data-margin", "1");
  await expect.poll(async () => (await frameState(page)).margin).toBe(false);
  expect((await frameState(page)).sideNotes).toBe(0);
  await expect(page.locator(".margin-dot")).toBeVisible();
  await expect(page.getByTestId("toast")).toHaveCount(0, { timeout: 12_000 });
  await page.screenshot({ path: `${SHOTS}/${label(info.project.name)}_margin_off.png` });
  await tap(page, page.getByTestId("margin-mode"));
  await turnTo(page, PHRASE);
  await expect.poll(async () => (await frameState(page)).placed).toBe(3);
});

async function darkTheme(page: Page) {
  await page.evaluate(() => new Promise<void>((done, fail) => {
    const open = indexedDB.open("vellum");
    open.onerror = () => fail(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction("kv", "readwrite");
      const kv = tx.objectStore("kv");
      const get = kv.get("settings");
      get.onsuccess = () => { kv.put({ ...(get.result || { fontSize: 20, view: "grid" }), theme: "dark", auto: false }, "settings"); };
      tx.oncomplete = () => { open.result.close(); done(); };
    };
  }));
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
}

test("iPad: dark page, ink stays readable (plain ink follows the text colour, screen blend over the words)", async ({ page }, info) => {
  test.skip(info.project.name !== "ipad-mini", "iPad with an Apple Pencil");
  test.setTimeout(120_000);
  await fresh(page);
  await chapter(page, /^Chapter I\.$/i);
  await tap(page, page.getByTestId("margin-mode"));
  await expect.poll(async () => (await frameState(page)).margin).toBe(true);
  const at = await turnTo(page, PHRASE);
  const frameBox = (await page.locator("iframe").boundingBox())!;
  const on = await frameState(page);
  await write(page, wordStrokes("IDEA", frameBox.x + 14, at.y - 4, 24));
  await page.waitForTimeout(2800);
  await write(page, [line(at.x, at.y + at.h + 2, at.right, at.y + at.h + 3, 30)]);
  await page.waitForTimeout(2800);
  await tap(page, page.getByTestId("margin-marker"));
  await write(page, [line(frameBox.x + on.padLeft + 2, at.y + at.h * 3.6, frameBox.x + on.padLeft + 300, at.y + at.h * 3.6, 30)]);
  await expect.poll(async () => (await status(page)).marginInk, { timeout: 20_000 }).toBe(3);
  await page.waitForTimeout(600);
  await darkTheme(page);
  await expect(page.getByTestId("reader")).toHaveAttribute("data-margin", "1");
  await chapter(page, /^Chapter I\.$/i);
  await turnTo(page, PHRASE);
  await expect.poll(async () => (await frameState(page)).placed).toBe(3);
  const dark = await frameState(page);
  expect(dark.blend).toBe("screen");
  const inkColour = await page.evaluate(() => (document.querySelector("iframe") as HTMLIFrameElement).contentDocument!.querySelector("#vm-side svg[data-note] path")!.getAttribute("stroke"));
  expect(inkColour).toBe("#e3ddd2");
  await expect(page.getByTestId("toast")).toHaveCount(0, { timeout: 12_000 });
  await page.screenshot({ path: `${SHOTS}/${label(info.project.name)}_margin_dark.png` });
});

test("iPhone: Draw lets a finger write; turned off, fingers turn pages again", async ({ page }, info) => {
  test.skip(info.project.name !== "webkit-iphone", "iPhone");
  test.setTimeout(120_000);
  await fresh(page);
  await chapter(page, /^Chapter I\.$/i);
  await tap(page, page.getByTestId("margin-mode"));
  await expect.poll(async () => (await frameState(page)).margin).toBe(true);
  const on = await frameState(page);
  expect(on.padLeft).toBeGreaterThanOrEqual(24);
  await expect(page.getByTestId("margin-draw")).toBeVisible();
  const at = await turnTo(page, PHRASE);
  const frameBox = (await page.locator("iframe").boundingBox())!;
  // Without Draw a finger does not write.
  await write(page, [line(at.x, at.y + 40, at.x + 6, at.y + 120)], "touch");
  expect((await frameState(page)).placed).toBe(0);
  await tap(page, page.getByTestId("margin-draw"));
  await expect(page.getByTestId("margin-draw")).toHaveAttribute("aria-pressed", "true");
  // A finger rings the phrase and ticks the margin.
  await write(page, [ring(at.x + at.w / 2, at.y + at.h / 2, at.w / 2 + 8, at.h / 2 + 5)], "touch");
  await write(page, [line(frameBox.x + 6, at.y + 4, frameBox.x + 12, at.y + 12, 6), line(frameBox.x + 12, at.y + 12, frameBox.x + 22, at.y - 6, 8)], "touch");
  await tap(page, page.getByTestId("margin-colour-blue"));
  await page.waitForTimeout(2800);
  await write(page, [line(at.x, at.y + at.h * 4.4, at.x + 200, at.y + at.h * 4.4, 24)], "touch");
  await expect.poll(async () => (await frameState(page)).placed).toBe(2);
  await expect.poll(async () => (await status(page)).marginInk, { timeout: 20_000 }).toBe(2);
  await expect(page.getByTestId("toast")).toHaveCount(0, { timeout: 12_000 });
  await page.screenshot({ path: `${SHOTS}/${label(info.project.name)}_margin_notes.png` });
  // Drawing off: a tap at the right edge turns the page again.
  await tap(page, page.getByTestId("margin-draw"));
  const before = await page.getByTestId("page-label").textContent();
  const box = (await page.locator("iframe").boundingBox())!;
  await page.touchscreen.tap(box.x + box.width - 10, box.y + box.height / 2);
  await expect(page.getByTestId("page-label")).not.toHaveText(before!);
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByTestId("page-label")).toHaveText(before!);
  await darkTheme(page);
  await chapter(page, /^Chapter I\.$/i);
  await turnTo(page, PHRASE);
  await expect.poll(async () => (await frameState(page)).placed).toBe(2);
  await expect(page.getByTestId("toast")).toHaveCount(0, { timeout: 12_000 });
  await page.screenshot({ path: `${SHOTS}/${label(info.project.name)}_margin_dark.png` });
});

test("laptop: Draw lets the mouse write; Ctrl+Z and Ctrl+Shift+Z; arrow keys turn pages", async ({ page }, info) => {
  test.skip(info.project.name !== "chromium", "laptop with a mouse");
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 860 });
  await fresh(page);
  await chapter(page, /^Chapter I\.$/i);
  await tap(page, page.getByTestId("margin-mode"));
  await expect.poll(async () => (await frameState(page)).margin).toBe(true);
  const on = await frameState(page);
  expect(on.mu).toBeCloseTo(1.25, 2);
  const at = await turnTo(page, PHRASE);
  const frameBox = (await page.locator("iframe").boundingBox())!;
  // Without Draw, a mouse drag over the text is still a text selection, not ink.
  await page.mouse.move(frameBox.x + 60, at.y + 200);
  await page.mouse.down();
  await page.mouse.move(frameBox.x + 160, at.y + 230, { steps: 6 });
  await page.mouse.up();
  expect((await frameState(page)).placed).toBe(0);
  await page.getByTestId("margin-draw").click();
  const stroke = async (points: [number, number, number][]) => {
    await page.mouse.move(points[0][0], points[0][1]);
    await page.mouse.down();
    for (const [x, y] of points.slice(1)) await page.mouse.move(x, y);
    await page.mouse.up();
  };
  for (const s of wordStrokes("NOTE", frameBox.x + 70, at.y - 4, 30)) await stroke(s);
  await page.waitForTimeout(2800);
  for (const s of arrow(frameBox.x + 120, at.y + 60, frameBox.x + on.padLeft - 10, at.y + at.h / 2)) await stroke(s);
  await page.waitForTimeout(2800);
  await page.getByTestId("margin-colour-red").click();
  await stroke(ring(at.x + at.w / 2, at.y + at.h / 2, at.w / 2 + 10, at.h / 2 + 7));
  await expect.poll(async () => (await frameState(page)).placed).toBe(3);
  // The click that ends a stroke is not a tap: the page did not turn and the bar did not change.
  await expect(page.getByTestId("page-label")).toHaveText(/Page \d+/);
  await page.keyboard.press("Control+z");
  await expect.poll(async () => (await frameState(page)).placed).toBe(2);
  await page.keyboard.press("Control+Shift+z");
  await expect.poll(async () => (await frameState(page)).placed).toBe(3);
  await expect.poll(async () => (await status(page)).marginInk, { timeout: 20_000 }).toBe(3);
  await expect(page.getByTestId("toast")).toHaveCount(0, { timeout: 12_000 });
  await page.screenshot({ path: `${SHOTS}/${label(info.project.name)}_margin_notes.png` });
  const label0 = await page.getByTestId("page-label").textContent();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByTestId("page-label")).not.toHaveText(label0!);
  await page.keyboard.press("ArrowLeft");
  await darkTheme(page);
  await chapter(page, /^Chapter I\.$/i, );
  await turnTo(page, PHRASE);
  await expect.poll(async () => (await frameState(page)).placed).toBe(3);
  await expect(page.getByTestId("toast")).toHaveCount(0, { timeout: 12_000 });
  await page.screenshot({ path: `${SHOTS}/${label(info.project.name)}_margin_dark.png` });
});

test("iPad, iPhone and laptop: a note written on the iPad syncs and sits beside the same line on the others", async ({ browser }, info) => {
  test.skip(info.project.name !== "webkit", "three devices in one test (WebKit, like Safari)");
  test.setTimeout(240_000);
  const make = async (options: Parameters<typeof browser.newContext>[0]) => {
    const context = await browser.newContext({ ...options, baseURL: SERVER, serviceWorkers: "block" });
    await context.addInitScript(() => { try { localStorage.setItem("vellum:chrome-hold", "1"); } catch { /* opaque */ } });
    const page = await context.newPage();
    await mockAi(page);
    return { context, page };
  };
  const ipad = await make({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15", deviceScaleFactor: 2, isMobile: true, hasTouch: true, viewport: { width: 744, height: 1133 } });
  await fresh(ipad.page);
  await chapter(ipad.page, /^Chapter I\.$/i);
  await tap(ipad.page, ipad.page.getByTestId("margin-mode"));
  await expect.poll(async () => (await frameState(ipad.page)).margin).toBe(true);
  const at = await turnTo(ipad.page, PHRASE);
  const box = (await ipad.page.locator("iframe").boundingBox())!;
  const on = await frameState(ipad.page);
  await write(ipad.page, wordStrokes("IDEA", box.x + 14, at.y - 4, 24));
  await ipad.page.waitForTimeout(2800);
  const later = await turnTo(ipad.page, "Netherfield Park is let");
  await write(ipad.page, [line(box.x + box.width - on.padLeft + 20, later.y + 4, box.x + box.width - 30, later.y + 4, 20)]);
  await expect.poll(async () => (await status(ipad.page)).marginInk, { timeout: 20_000 }).toBe(2);
  const lines = async (page: Page) => page.evaluate(async () => {
    const notes = await new Promise<{ id: string; anchor: { start: number }; spineIndex: number }[]>((ok) => {
      const open = indexedDB.open("vellum");
      open.onsuccess = () => { const r = open.result.transaction("margins").objectStore("margins").getAll(); r.onsuccess = () => { open.result.close(); ok(r.result); }; };
    });
    const doc = (document.querySelector("iframe") as HTMLIFrameElement).contentDocument!;
    const side = doc.getElementById("vm-side");
    // The words on the line each note is drawn beside (the line whose top is the note's origin).
    return notes.map((note) => {
      const svg = side?.querySelector(`svg[data-note="${note.id}"] g`);
      const y = svg ? Number(/translate\([\d.-]+ ([\d.-]+)\)/.exec(svg.getAttribute("transform") || "")?.[1]) : NaN;
      const walker = doc.createTreeWalker(doc.getElementById("flow")!, NodeFilter.SHOW_TEXT);
      const range = doc.createRange();
      let words = "";
      const left = doc.getElementById("scroller")!.scrollLeft;
      for (let node = walker.nextNode() as Text | null; node && words.length < 400; node = walker.nextNode() as Text | null) {
        for (let i = 0; i < node.data.length; i++) {
          range.setStart(node, i);
          range.setEnd(node, i + 1);
          const r = [...range.getClientRects()][0];
          if (r && Math.abs(r.top - y) < 2 && r.left + left >= 0) words += node.data[i];
        }
        if (words) break;
      }
      return words.replace(/\s+/g, " ").trim().slice(0, 30);
    }).sort();
  });
  const written = await lines(ipad.page);
  expect(written.every((words) => words.length > 5)).toBe(true);

  for (const options of [{ ...{ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } }, { viewport: { width: 1280, height: 860 } }]) {
    const other = await make(options);
    await other.page.goto("/");
    await expect(other.page.getByRole("button", { name: "Pride and Prejudice" }).first()).toBeVisible({ timeout: 30_000 });
    await other.page.evaluate(() => localStorage.setItem("vellum:margin-mode", "1"));
    await openBook(other.page, "Pride and Prejudice");
    await chapter(other.page, /^Chapter I\.$/i);
    await expect(other.page.getByTestId("reader")).toHaveAttribute("data-margin", "1");
    await expect.poll(async () => (await frameState(other.page)).placed, { timeout: 20_000 }).toBe(2);
    expect(await lines(other.page)).toEqual(written);
    await other.context.close();
  }
  await ipad.context.close();
});
