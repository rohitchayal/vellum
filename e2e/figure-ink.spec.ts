import { test, expect, type Locator, type Page } from "playwright/test";
import { mockAi, openBook, tapControl, tapPoint } from "./helpers";

// Pencil on diagrams (phase 2, feature 7): tap a figure to open it full screen and draw on it. The ink is stored
// relative to the picture (a `figure-ink` sync record), drawn into the figure on the page, and synced.
const SERVER = "http://127.0.0.1:4734";
const SHOTS = "/workspace/ereaders/shots/pencil";
test.use({ baseURL: SERVER, serviceWorkers: "block" });

const label = (name: string) => (name === "chromium" ? "laptop" : name === "webkit-iphone" ? "iphone" : "ipad");
const touchy = (page: Page) => page.evaluate(() => navigator.maxTouchPoints > 0);
async function tap(page: Page, locator: Locator) {
  if (await touchy(page)) return tapControl(page, locator);
  await locator.click();
}
const status = async (page: Page) => (await (await page.request.get(`${SERVER}/api/sync/status`)).json()) as { figureInk: number };
const strokes = (page: Page) => page.getByTestId("figure-ink");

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

/** Turn pages until the figure is on screen; its centre in page coordinates. */
async function findFigure(page: Page): Promise<{ x: number; y: number; w: number; h: number }> {
  for (let i = 0; i < 12; i++) {
    const at = await page.evaluate(() => {
      const frame = document.querySelector("iframe") as HTMLIFrameElement;
      const img = frame.contentDocument?.querySelector("img[data-fig]") as HTMLImageElement | null;
      if (!img || !img.complete) return null;
      const box = frame.getBoundingClientRect();
      const r = img.getBoundingClientRect();
      const width = frame.contentDocument!.documentElement.clientWidth;
      if (r.width < 64 || r.left < -2 || r.right > width + 2) return { off: true };
      return { off: false, x: box.left + r.left + r.width / 2, y: box.top + r.top + r.height / 2, w: r.width, h: r.height };
    });
    if (at && !at.off) return at as { x: number; y: number; w: number; h: number };
    if (at?.off) await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(350);
  }
  throw new Error("figure never came into view");
}

/** A Pencil (or finger) touching the page inside the reader's frame at page point (x, y). */
async function pressInFrame(page: Page, x: number, y: number, type: "pen" | "touch") {
  await page.evaluate(({ x, y, type }) => {
    const frame = document.querySelector("iframe") as HTMLIFrameElement;
    const box = frame.getBoundingClientRect();
    const doc = frame.contentDocument!;
    const target = doc.elementFromPoint(x - box.left, y - box.top)!;
    for (const kind of ["pointerdown", "pointerup"]) {
      target.dispatchEvent(new (frame.contentWindow as unknown as typeof window).PointerEvent(kind, { bubbles: true, cancelable: true, pointerId: 31, pointerType: type, isPrimary: true, clientX: x - box.left, clientY: y - box.top, pressure: kind === "pointerdown" ? 0.6 : 0, buttons: kind === "pointerdown" ? 1 : 0 }));
    }
  }, { x, y, type });
}

/** Strokes on the viewer's figure, points as fractions of the picture (0..1). */
async function drawOn(page: Page, lines: [number, number][][], type: "pen" | "touch" | "mouse", pointerId = 50) {
  await page.evaluate(({ lines, type, pointerId }) => {
    const stage = document.querySelector("[data-testid=figure-stage]")!;
    const paper = document.querySelector("[data-testid=figure-ink]")!.getBoundingClientRect();
    let id = pointerId;
    for (const line of lines) {
      id++;
      const at = (i: number) => ({ clientX: paper.left + line[i][0] * paper.width, clientY: paper.top + line[i][1] * paper.height });
      const fire = (kind: string, i: number) => stage.dispatchEvent(new PointerEvent(kind, { bubbles: true, cancelable: true, pointerId: id, pointerType: type, isPrimary: true, button: 0, buttons: kind === "pointerup" ? 0 : 1, pressure: kind === "pointerup" ? 0 : 0.4 + 0.3 * Math.sin(i / 3), ...at(i) }));
      fire("pointerdown", 0);
      for (let i = 1; i < line.length; i++) fire("pointermove", i);
      fire("pointerup", line.length - 1);
    }
  }, { lines, type, pointerId });
}

/** A ring around a point, as a stroke. */
const ring = (cx: number, cy: number, rx: number, ry: number): [number, number][] => Array.from({ length: 40 }, (_, i) => [cx + rx * Math.cos((i / 36) * Math.PI * 2 - 2.6), cy + ry * Math.sin((i / 36) * Math.PI * 2 - 2.6)]);
const line = (x1: number, y1: number, x2: number, y2: number, steps = 16): [number, number][] => Array.from({ length: steps + 1 }, (_, i) => [x1 + ((x2 - x1) * i) / steps, y1 + ((y2 - y1) * i) / steps + Math.sin(i / 2) * 0.004]);
/** Hand-drawn notes on the stock-and-flow diagram: a ring round the stock, an arrow to it, an underline. */
const NOTES: [number, number][][] = [
  ring(0.517, 0.535, 0.17, 0.25),
  line(0.36, 0.86, 0.45, 0.74, 12), line(0.45, 0.74, 0.43, 0.79, 4), line(0.45, 0.74, 0.405, 0.755, 4),
  line(0.31, 0.75, 0.73, 0.75, 20),
];

async function openReader(page: Page) {
  await page.setInputFiles("input[type=file]", ["e2e/fixtures/systems-sketches.epub"]);
  await openBook(page, "Systems Sketches");
}

async function inked(page: Page) {
  return page.evaluate(() => {
    const img = (document.querySelector("iframe") as HTMLIFrameElement).contentDocument?.querySelector("img[data-fig]") as HTMLImageElement | null;
    return img ? { inked: img.dataset.inked === "1", swapped: img.src !== img.dataset.src0 && img.src.startsWith("blob:"), w: img.getBoundingClientRect().width } : null;
  });
}

test("iPad: the Pencil opens a figure and draws on it; fingers are palms; marker, eraser, undo; ink stays on the page and syncs", async ({ page }, info) => {
  test.skip(info.project.name !== "ipad-mini", "iPad with an Apple Pencil");
  test.setTimeout(120_000);
  const calls = await mockAi(page);
  await page.request.post(`${SERVER}/api/__reset`);
  await page.goto("/");
  await page.evaluate(() => { indexedDB.deleteDatabase("vellum"); localStorage.removeItem("vellum:pen-seen"); });
  await page.reload();
  await openReader(page);
  const fig = await findFigure(page);
  const widthBefore = (await inked(page))!.w;

  // The Pencil touching the figure opens it.
  await pressInFrame(page, fig.x, fig.y, "pen");
  const viewer = page.getByTestId("figure-viewer");
  await expect(viewer).toBeVisible();
  await expect(page.getByTestId("figure-hint")).toHaveText("Pencil draws · fingers move and zoom");
  await expect(page.getByTestId("figure-draw")).toHaveCount(0);

  await drawOn(page, NOTES, "pen");
  await expect(strokes(page)).toHaveAttribute("data-strokes", "5");
  // A resting palm (a finger) never draws once a Pencil has been seen.
  await drawOn(page, [line(0.1, 0.2, 0.3, 0.25)], "touch", 80);
  await expect(strokes(page)).toHaveAttribute("data-strokes", "5");

  // The marker over "inflow", in its own colour.
  await tap(page, page.getByTestId("figure-marker"));
  await drawOn(page, [line(0.2, 0.3, 0.3, 0.3, 10)], "pen", 90);
  await expect(strokes(page)).toHaveAttribute("data-strokes", "6");
  await expect(page.locator("[data-testid=figure-ink] g path[opacity='0.45']")).toHaveCount(1);

  // Undo, redo; the eraser takes a whole stroke; undo brings it back.
  await tap(page, page.getByTestId("figure-undo"));
  await expect(strokes(page)).toHaveAttribute("data-strokes", "5");
  await tap(page, page.getByTestId("figure-redo"));
  await expect(strokes(page)).toHaveAttribute("data-strokes", "6");
  await tap(page, page.getByTestId("figure-eraser"));
  await drawOn(page, [[[0.25, 0.3], [0.251, 0.301]]], "pen", 100);
  await expect(strokes(page)).toHaveAttribute("data-strokes", "5");
  await tap(page, page.getByTestId("figure-undo"));
  await expect(strokes(page)).toHaveAttribute("data-strokes", "6");
  await tap(page, page.getByTestId("figure-colour-red"));
  await expect(page.getByTestId("figure-pen")).toHaveAttribute("aria-pressed", "true");
  await drawOn(page, [line(0.80, 0.86, 0.93, 0.86, 10)], "pen", 110);
  await expect(strokes(page)).toHaveAttribute("data-strokes", "7");
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${SHOTS}/ipad_figure_viewer.png` });

  // Done: the ink is drawn into the figure on the page; the page does not move.
  await tap(page, page.getByTestId("figure-done"));
  await expect(viewer).toBeHidden();
  await expect.poll(() => inked(page)).toEqual({ inked: true, swapped: true, w: widthBefore });
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/ipad_reader_figure.png` });

  // Synced to the server as one figure-ink record, relative to the picture (1200 x 560).
  await expect.poll(async () => (await status(page)).figureInk, { timeout: 20_000 }).toBe(1);
  const dump = (await (await page.request.get(`${SERVER}/api/export`)).json()) as { records: { kind: string; f: Record<string, [unknown, number]> }[] };
  const record = dump.records.find((row) => row.kind === "figure-ink")!;
  expect(record.f.w[0]).toBe(1200);
  expect(record.f.h[0]).toBe(560);
  expect((record.f.strokes[0] as unknown[]).length).toBe(7);
  expect(String(record.f.asset[0]).toLowerCase()).toBe("oebps/images/stock-flow.png");

  // Kept across a reload; reopening shows the same drawing.
  await page.reload();
  if (await page.getByText("Systems Sketches").first().isVisible().catch(() => false) && !(await page.locator("iframe[data-testid=page]").count())) await openBook(page, "Systems Sketches");
  const again = await findFigure(page);
  await expect.poll(() => inked(page).then((state) => state?.inked)).toBe(true);
  await pressInFrame(page, again.x, again.y, "pen");
  await expect(strokes(page)).toHaveAttribute("data-strokes", "7");
  await tap(page, page.getByTestId("figure-done"));

  // Dark theme: the picture stays on white paper; the tools follow the theme.
  await darkTheme(page);
  if (!(await page.locator("iframe[data-testid=page]").count())) await openBook(page, "Systems Sketches");
  const dark = await findFigure(page);
  await page.screenshot({ path: `${SHOTS}/ipad_reader_figure_dark.png` });
  await pressInFrame(page, dark.x, dark.y, "pen");
  await expect(viewer).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/ipad_figure_dark.png` });
  await tap(page, page.getByTestId("figure-done"));
  expect(calls.length).toBe(0);
});

test("iPhone: tap a figure; a finger draws only in Draw mode; double tap and pinch zoom; ink is kept", async ({ page }, info) => {
  test.skip(info.project.name !== "webkit-iphone", "iPhone (no Pencil)");
  test.setTimeout(120_000);
  await mockAi(page);
  await page.request.post(`${SERVER}/api/__reset`);
  await page.goto("/");
  await page.evaluate(() => { indexedDB.deleteDatabase("vellum"); localStorage.removeItem("vellum:pen-seen"); });
  await page.reload();
  await openReader(page);
  const fig = await findFigure(page);
  await tapPoint(page, fig.x, fig.y);
  const viewer = page.getByTestId("figure-viewer");
  await expect(viewer).toBeVisible();
  await expect(page.getByTestId("figure-draw")).toHaveAttribute("aria-pressed", "false");
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${SHOTS}/iphone_figure_open.png` });

  // Without Draw a finger does not draw.
  await drawOn(page, [line(0.2, 0.2, 0.6, 0.3)], "touch");
  await expect(strokes(page)).toHaveAttribute("data-strokes", "0");

  // Double tap zooms in and back out (real taps).
  const paper = page.getByTestId("figure-paper");
  const box = (await paper.boundingBox())!;
  await tapPoint(page, box.x + box.width * 0.5, box.y + box.height * 0.5);
  await tapPoint(page, box.x + box.width * 0.5, box.y + box.height * 0.5);
  await expect(paper).toHaveAttribute("data-scale", "2.50");
  await page.waitForTimeout(400);
  await tapPoint(page, box.x + box.width * 0.5, box.y + box.height * 0.5);
  await tapPoint(page, box.x + box.width * 0.5, box.y + box.height * 0.5);
  await expect(paper).toHaveAttribute("data-scale", "1.00");

  // Draw mode: one finger draws.
  await tap(page, page.getByTestId("figure-draw"));
  await expect(page.getByTestId("figure-draw")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("figure-hint")).toHaveText("Finger draws · two fingers move and zoom");
  await drawOn(page, NOTES.slice(0, 1), "touch");
  await tap(page, page.getByTestId("figure-colour-blue"));
  await drawOn(page, NOTES.slice(4), "touch", 70);
  await expect(strokes(page)).toHaveAttribute("data-strokes", "2");

  // Two fingers pinch to zoom (and never draw).
  await page.evaluate(() => {
    const stage = document.querySelector("[data-testid=figure-stage]")!;
    const r = stage.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const fire = (kind: string, id: number, x: number) => stage.dispatchEvent(new PointerEvent(kind, { bubbles: true, cancelable: true, pointerId: id, pointerType: "touch", isPrimary: id === 1, clientX: x, clientY: cy, buttons: kind === "pointerup" ? 0 : 1 }));
    fire("pointerdown", 1, cx - 30);
    fire("pointerdown", 2, cx + 30);
    for (let i = 1; i <= 10; i++) { fire("pointermove", 1, cx - 30 - i * 6); fire("pointermove", 2, cx + 30 + i * 6); }
    fire("pointerup", 1, cx - 90);
    fire("pointerup", 2, cx + 90);
  });
  await expect.poll(async () => Number(await paper.getAttribute("data-scale"))).toBeGreaterThan(1.5);
  await expect(strokes(page)).toHaveAttribute("data-strokes", "2");
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${SHOTS}/iphone_figure_zoomed.png` });
  // Back to fit for the record shot.
  await tap(page, page.getByTestId("figure-draw"));
  await tapPoint(page, box.x + box.width * 0.5, box.y + box.height * 0.5);
  await tapPoint(page, box.x + box.width * 0.5, box.y + box.height * 0.5);
  await expect(paper).toHaveAttribute("data-scale", "1.00");
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/iphone_figure_viewer.png` });

  await tap(page, page.getByTestId("figure-done"));
  await expect(viewer).toBeHidden();
  await expect.poll(() => inked(page).then((state) => state?.inked && state.swapped)).toBe(true);
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/iphone_reader_figure.png` });
  await expect.poll(async () => (await status(page)).figureInk, { timeout: 20_000 }).toBe(1);

  await darkTheme(page);
  if (!(await page.locator("iframe[data-testid=page]").count())) await openBook(page, "Systems Sketches");
  const dark = await findFigure(page);
  await tapPoint(page, dark.x, dark.y);
  await expect(viewer).toBeVisible();
  await expect(strokes(page)).toHaveAttribute("data-strokes", "2");
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/iphone_figure_dark.png` });
  await tap(page, page.getByTestId("figure-done"));
});

test("laptop: click a figure, draw with the mouse, undo/redo keys, clear and undo, Escape saves", async ({ page }, info) => {
  test.skip(info.project.name !== "chromium", "desktop");
  test.setTimeout(90_000);
  await mockAi(page);
  await page.request.post(`${SERVER}/api/__reset`);
  await page.goto("/");
  await page.evaluate(() => { indexedDB.deleteDatabase("vellum"); localStorage.removeItem("vellum:pen-seen"); });
  await page.reload();
  await openReader(page);
  const fig = await findFigure(page);
  await page.waitForTimeout(700);
  await page.mouse.click(fig.x, fig.y);
  const viewer = page.getByTestId("figure-viewer");
  await expect(viewer).toBeVisible();

  // Real mouse strokes.
  const box = (await page.getByTestId("figure-ink").boundingBox())!;
  const stroke = async (points: [number, number][]) => {
    await page.mouse.move(box.x + points[0][0] * box.width, box.y + points[0][1] * box.height);
    await page.mouse.down();
    for (const [x, y] of points.slice(1)) await page.mouse.move(box.x + x * box.width, box.y + y * box.height, { steps: 2 });
    await page.mouse.up();
  };
  for (const points of NOTES) await stroke(points);
  await expect(strokes(page)).toHaveAttribute("data-strokes", "5");
  await page.keyboard.press("Control+z");
  await expect(strokes(page)).toHaveAttribute("data-strokes", "4");
  await page.keyboard.press("Control+Shift+z");
  await expect(strokes(page)).toHaveAttribute("data-strokes", "5");
  await page.getByTestId("figure-clear").click();
  await expect(strokes(page)).toHaveAttribute("data-strokes", "0");
  await expect(page.getByTestId("figure-flash")).toHaveText("Cleared · Undo brings it back");
  await page.getByTestId("figure-undo").click();
  await expect(strokes(page)).toHaveAttribute("data-strokes", "5");
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${SHOTS}/laptop_figure_viewer.png` });
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();
  await expect.poll(() => inked(page).then((state) => state?.inked && state.swapped)).toBe(true);
  await page.screenshot({ path: `${SHOTS}/laptop_reader_figure.png` });
  await expect.poll(async () => (await status(page)).figureInk, { timeout: 20_000 }).toBe(1);

  await darkTheme(page);
  if (!(await page.locator("iframe[data-testid=page]").count())) await openBook(page, "Systems Sketches");
  const dark = await findFigure(page);
  await page.waitForTimeout(700);
  await page.mouse.click(dark.x, dark.y);
  await expect(viewer).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/laptop_figure_dark.png` });
});
