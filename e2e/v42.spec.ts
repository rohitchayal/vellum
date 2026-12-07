// v42 (iPad first): pages turn only by a swipe on touch screens (a tap shows the bar or closes a popup), nothing in a
// book ever moves vertically, the swipe turns with a paper curl (Slide as an option), installed apps learn of a new
// version, and margin mode gets its own text size and spacing per book, locked once the book has notes.
import { expect, test, type Page } from "playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { makeEpub } from "../tests/fixture";
import { mockAi, openBook } from "./helpers";
import { wordStrokes } from "./pen";

mkdirSync("e2e/fixtures", { recursive: true });
writeFileSync("e2e/fixtures/v42-book.epub", makeEpub({ title: "Turning Book", author: "Test Author", chapters: 3, paragraphs: 14 }));
test.use({ serviceWorkers: "block", hasTouch: true });

const label = (page: Page) => page.getByTestId("page-label");
/** Swipe-only turning ships on iPad first (v42); phones follow in their own release. */
const touchProject = (name: string) => /ipad/.test(name) || (Boolean(process.env.PHONE_SWIPE_ONLY) && /iphone/.test(name));

async function fresh(page: Page, setup?: () => void) {
  await mockAi(page);
  await page.goto("/");
  await page.evaluate(() => { indexedDB.deleteDatabase("vellum"); localStorage.clear(); });
  if (setup) await page.evaluate(setup);
  await page.reload();
  await page.setInputFiles("input[type=file]", ["e2e/fixtures/v42-book.epub"]);
  await openBook(page, "Turning Book");
  await expect(label(page)).toHaveText("Page 1");
}

/** A finger tap inside the page, as iOS sends it (touch pointers, then the click). */
async function tapAt(page: Page, fx: number, fy = 0.5) {
  await page.evaluate(async ({ fx, fy }) => {
    const doc = (document.querySelector("iframe[data-testid=page]") as HTMLIFrameElement).contentDocument!;
    const x = doc.documentElement.clientWidth * fx;
    const y = doc.documentElement.clientHeight * fy;
    const target = doc.elementFromPoint(x, y) || doc.body;
    const init = { pointerType: "touch", isPrimary: true, pointerId: 51, bubbles: true, cancelable: true, clientX: x, clientY: y };
    target.dispatchEvent(new PointerEvent("pointerdown", init));
    await new Promise((r) => setTimeout(r, 30));
    target.dispatchEvent(new PointerEvent("pointerup", init));
    await new Promise((r) => setTimeout(r, 20));
    target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: x, clientY: y, detail: 1 }));
  }, { fx, fy });
}

/** A finger swipe across the page (synthetic touch pointers); `hold` stops before letting go. */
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

/** Everything that could show the book moving vertically. */
const still = (page: Page) => page.evaluate(() => {
  const frame = document.querySelector("iframe[data-testid=page]") as HTMLIFrameElement;
  const doc = frame.contentDocument!;
  return { win: window.scrollY, top: Math.round(frame.getBoundingClientRect().top), scroller: doc.getElementById("scroller")!.scrollTop, doc: doc.scrollingElement!.scrollTop, scale: window.visualViewport?.scale ?? 1 };
});

test("touch: taps never turn the page and nothing moves vertically, even tapped fast at the edges", async ({ page }, info) => {
  test.skip(!touchProject(info.project.name), "touch screens");
  await fresh(page);
  const before = await still(page);
  // The app never zooms on a double tap; the strips around the book take no pan at all.
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).touchAction)).toBe("manipulation");
  expect(await page.evaluate(() => getComputedStyle(document.querySelector(".frame-wrap")!).touchAction)).toBe("none");
  // A drag that starts on the strip beside the page is held (no rubber-band of the app).
  const held = await page.evaluate(() => {
    const wrap = document.querySelector(".frame-wrap") as HTMLElement;
    const mk = (y: number) => new Touch({ identifier: 9, target: wrap, clientX: innerWidth - 4, clientY: y });
    const ev = new TouchEvent("touchmove", { bubbles: true, cancelable: true, touches: [mk(420)], changedTouches: [mk(420)] });
    wrap.dispatchEvent(ev);
    return ev.defaultPrevented;
  }).catch(() => true); // engines without a Touch constructor: covered by touch-action above
  expect(held).toBe(true);
  for (const fx of [0.97, 0.9, 0.04, 0.5]) {
    for (let i = 0; i < 8; i++) { await tapAt(page, fx, 0.3 + (i % 3) * 0.2); await page.waitForTimeout(70); }
    await page.waitForTimeout(350);
    await expect(label(page), `fast taps at ${fx}`).toHaveText("Page 1");
    expect(await still(page)).toEqual(before);
  }
  // A double tap inside the book is not a zoom (its default is cancelled).
  const dbl = await page.evaluate(() => {
    const doc = (document.querySelector("iframe[data-testid=page]") as HTMLIFrameElement).contentDocument!;
    const ev = new MouseEvent("dblclick", { bubbles: true, cancelable: true, clientX: 300, clientY: 300 });
    doc.getElementById("flow")!.dispatchEvent(ev);
    return ev.defaultPrevented;
  });
  expect(dbl).toBe(true);
  // A tap shows (and hides) the bar.
  const bar = page.getByTestId("reader-bar");
  const shown = await bar.evaluate((el) => el.classList.contains("shown"));
  await tapAt(page, 0.92);
  await expect(bar).toHaveClass(shown ? /^(?!.*shown).*$/ : /shown/);
  // Swipes turn, both ways.
  await swipe(page, 0.85, 0.2);
  await expect(label(page)).toHaveText("Page 2");
  await page.waitForTimeout(500);
  await swipe(page, 0.2, 0.85);
  await expect(label(page)).toHaveText("Page 1");
  expect(await still(page)).toEqual(before);
});

test("iPad: the swipe turns with a paper curl that follows the finger; Slide is an option", async ({ page }, info) => {
  test.skip(!/ipad/.test(info.project.name), "Curl is the iPad default");
  await fresh(page);
  await page.waitForTimeout(1500); // the copy of the window used by the curl is laid out a moment after opening
  await swipe(page, 0.9, 0.5, true);
  const mid = await page.evaluate(() => ({
    fx: document.querySelector("[data-testid=curl-fx]")!.classList.contains("on"),
    win: (document.querySelector(".peek-win") as HTMLElement).style.transform,
    flow: (document.querySelector("iframe[data-testid=page]") as HTMLIFrameElement).contentDocument!.getElementById("flow")!.style.transform,
  }));
  expect(mid.fx).toBe(true);
  expect(mid.win).toMatch(/rotate/);
  expect(mid.flow).toBe(""); // the page itself does not slide
  await page.screenshot({ path: `test-results/v42-curl-${info.project.name}.png` });
  await release(page, 0.5);
  await expect(label(page)).toHaveText("Page 2");
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => document.querySelector("[data-testid=curl-fx]")!.classList.contains("on"))).toBe(false);
  // Back: the previous page comes back over this one.
  await swipe(page, 0.1, 0.6, true);
  expect(await page.evaluate(() => document.querySelector("[data-testid=curl-fx]")!.classList.contains("on"))).toBe(true);
  await release(page, 0.6);
  await expect(label(page)).toHaveText("Page 1");
  // A short pull lays the page back down.
  await page.waitForTimeout(500);
  await swipe(page, 0.9, 0.85);
  await page.waitForTimeout(600);
  await expect(label(page)).toHaveText("Page 1");
  // Slide instead (kept on this device).
  await page.evaluate(() => localStorage.setItem("vellum:page-turn", "slide"));
  await page.reload();
  await expect(label(page)).toHaveText(/Page \d/);
  await page.waitForTimeout(1200);
  await swipe(page, 0.9, 0.5, true);
  const slid = await page.evaluate(() => ({
    fx: document.querySelector("[data-testid=curl-fx]")!.classList.contains("on"),
    flow: (document.querySelector("iframe[data-testid=page]") as HTMLIFrameElement).contentDocument!.getElementById("flow")!.style.transform,
  }));
  expect(slid.fx).toBe(false);
  expect(slid.flow).toMatch(/translate3d\(-/);
  await release(page, 0.5);
});

test("Settings shows the version; a newer one on the server offers a reload", async ({ page }) => {
  await mockAi(page);
  await page.goto("/");
  const version = await page.evaluate(async () => (await (await fetch("/api/version")).json()).version as number);
  expect(version).toBeGreaterThanOrEqual(42);
  await page.goto("/settings");
  await expect(page.getByTestId("app-version")).toHaveText(`Version ${version}`);
  // The HTML and the service worker are always revalidated; hashed build files are cached for good.
  const html = await page.request.get("/");
  expect(html.headers()["cache-control"]).toBe("no-cache");
  expect((await page.request.get("/sw.js")).headers()["cache-control"]).toBe("no-cache");
  const asset = await page.evaluate(() => [...document.scripts].map((s) => s.src).find((src) => src.includes("/assets/")) || "");
  expect((await page.request.get(asset)).headers()["cache-control"]).toContain("immutable");
  // An installed app brought back to the front learns of a newer version.
  await page.route("**/api/version", (route) => route.fulfill({ json: { version: version + 1 } }));
  await page.evaluate(() => window.dispatchEvent(new Event("pageshow", { bubbles: false }) as Event));
  await page.evaluate(() => { const e = new PageTransitionEvent("pageshow", { persisted: true }); window.dispatchEvent(e); });
  await expect(page.getByTestId("update-pill")).toBeVisible();
  await expect(page.getByTestId("update-pill")).toContainText(`Vellum ${version + 1}`);
});

const storedLayouts = (page: Page) => page.evaluate(() => new Promise<string[]>((resolve) => {
  const open = indexedDB.open("vellum");
  open.onsuccess = () => {
    const req = open.result.transaction("margins").objectStore("margins").getAll();
    req.onsuccess = () => resolve((req.result as { layout: string; deleted?: boolean }[]).filter((r) => !r.deleted).map((r) => r.layout));
    req.onerror = () => resolve([]);
  };
  open.onerror = () => resolve([]);
}));
const flowFont = (page: Page) => page.evaluate(() => parseFloat(getComputedStyle((document.querySelector("iframe[data-testid=page]") as HTMLIFrameElement).contentDocument!.getElementById("flow")!).fontSize));
/** Pen strokes in the page's left margin (page coordinates). */
async function penInMargin(page: Page) {
  const box = (await page.locator("iframe[data-testid=page]").boundingBox())!;
  const strokes = wordStrokes("HI", box.x + 14, box.y + 220, 34);
  await page.evaluate((strokes) => {
    const frame = document.querySelector("iframe[data-testid=page]") as HTMLIFrameElement;
    const box = frame.getBoundingClientRect();
    const doc = frame.contentDocument!;
    const View = frame.contentWindow as unknown as typeof window;
    let id = 700;
    for (const stroke of strokes) {
      id++;
      const fire = (kind: string, [x, y, p]: number[]) => (doc.elementFromPoint(x - box.left, y - box.top) || doc.body).dispatchEvent(new View.PointerEvent(kind, { bubbles: true, cancelable: true, pointerId: id, pointerType: "pen", isPrimary: true, button: kind === "pointermove" ? -1 : 0, buttons: kind === "pointerup" ? 0 : 1, clientX: x - box.left, clientY: y - box.top, pressure: kind === "pointerup" ? 0 : p }));
      fire("pointerdown", stroke[0]);
      for (const point of stroke.slice(1)) fire("pointermove", point);
      fire("pointerup", stroke[stroke.length - 1]);
    }
  }, strokes);
  await page.waitForTimeout(400);
}

test("margin mode: choose text size and spacing for this book (live), confirm the lock; notes lock it", async ({ page }, info) => {
  test.skip(!/ipad/.test(info.project.name), "margin mode is iPad only");
  await fresh(page, () => localStorage.setItem("vellum:chrome-hold", "1"));
  await page.getByTestId("margin-mode").click();
  const sheet = page.getByTestId("margin-setup");
  await expect(sheet).toBeVisible();
  const before = await flowFont(page);
  for (let i = 0; i < 3; i++) await sheet.getByRole("button", { name: "Larger text" }).click();
  await expect(page.getByTestId("margin-size-value")).toHaveText("21");
  await expect.poll(() => flowFont(page)).toBeGreaterThan(before); // the page behind shows it live
  await page.getByTestId("margin-spacing-relaxed").click();
  await page.getByTestId("margin-setup-next").click();
  await expect(page.getByTestId("margin-setup-confirm")).toHaveText("Once you write notes, text size and spacing for margin mode are locked for this book, so your handwriting stays next to the right words.");
  await page.getByTestId("margin-setup-save").click();
  await expect(sheet).toHaveCount(0);
  const chosen = await flowFont(page);
  expect(chosen).toBeGreaterThan(before);
  // Kept: no sheet again on the way back in.
  await page.getByTestId("margin-mode").click();
  await page.getByTestId("margin-mode").click();
  await page.waitForTimeout(300);
  await expect(sheet).toHaveCount(0);
  expect(await flowFont(page)).toBe(chosen);
  // Still changeable from the pen bar while the book has no notes.
  await page.getByTestId("margin-text").click();
  await expect(page.getByTestId("margin-setup-next")).toBeVisible();
  await page.getByTestId("margin-setup-close").click();
  // The first note locks it, and carries the layout.
  await penInMargin(page);
  await expect.poll(() => storedLayouts(page)).toEqual(["m1/21/relaxed"]);
  await page.getByTestId("margin-text").click();
  await expect(page.getByTestId("margin-setup-locked")).toContainText("locked");
  await expect(page.getByTestId("margin-setup-locked")).toContainText("Once you write notes");
  await expect(page.getByLabel("Size of the text in margin mode")).toBeDisabled();
  await page.screenshot({ path: `test-results/v42-margin-locked-${info.project.name}.png` });
});

test("margin mode: a book with notes in the original layout stays locked there (nothing moves)", async ({ page }, info) => {
  test.skip(!/ipad/.test(info.project.name), "margin mode is iPad only");
  await fresh(page, () => localStorage.setItem("vellum:chrome-hold", "1"));
  await page.getByTestId("margin-mode").click();
  await page.getByTestId("margin-setup-close").click(); // not chosen: the original layout
  const font = await flowFont(page);
  await penInMargin(page);
  await expect.poll(() => storedLayouts(page)).toEqual(["m1"]);
  const placed = async () => page.evaluate(() => {
    const doc = (document.querySelector("iframe[data-testid=page]") as HTMLIFrameElement).contentDocument!;
    return [...doc.querySelectorAll("#vm-side svg[data-note] g")].map((g) => g.getAttribute("transform"));
  });
  const where = await placed();
  expect(where.length).toBe(1);
  // Like the notes written before v42: reopening never asks, and lays the page out exactly as before.
  await page.reload();
  await expect(label(page)).toHaveText(/Page \d/);
  await page.waitForTimeout(800);
  await expect(page.getByTestId("margin-setup")).toHaveCount(0);
  expect(await flowFont(page)).toBe(font);
  expect(await placed()).toEqual(where);
  await page.getByTestId("margin-text").click();
  await expect(page.getByTestId("margin-setup-locked")).toContainText("size 18, normal spacing");
});

test("margin mode: a turning page carries its ink, and the next page brings its own", async ({ page }, info) => {
  test.skip(!/ipad/.test(info.project.name), "margin mode is iPad only");
  await fresh(page, () => { localStorage.setItem("vellum:chrome-hold", "1"); localStorage.setItem("vellum:page-turn", "slide"); });
  await page.getByTestId("margin-mode").click();
  await page.getByTestId("margin-setup-close").click();
  await penInMargin(page);
  await expect.poll(() => storedLayouts(page)).toHaveLength(1);
  // Slide: mid-swipe, the ink layers have exactly the text's transform (they move in the same frame).
  await page.waitForTimeout(800);
  await swipe(page, 0.85, 0.45, true);
  const moving = await page.evaluate(() => {
    const doc = (document.querySelector("iframe[data-testid=page]") as HTMLIFrameElement).contentDocument!;
    return { flow: doc.getElementById("flow")!.style.transform, side: (doc.getElementById("vm-side") as unknown as HTMLElement).style.transform, text: (doc.getElementById("vm-text") as unknown as HTMLElement).style.transform };
  });
  expect(moving.flow).toMatch(/translate3d\(-/);
  expect(moving.side).toBe(moving.flow);
  expect(moving.text).toBe(moving.flow);
  await release(page, 0.45);
  await expect(label(page)).toHaveText("Page 2");
  const after = await page.evaluate(() => {
    const doc = (document.querySelector("iframe[data-testid=page]") as HTMLIFrameElement).contentDocument!;
    return { flow: doc.getElementById("flow")!.style.transform, side: (doc.getElementById("vm-side") as unknown as HTMLElement).style.transform };
  });
  expect(after).toEqual({ flow: "", side: "" });
  // Curl: the copy of this window the curl uses has the same notes drawn in it.
  await page.evaluate(() => localStorage.setItem("vellum:page-turn", "curl"));
  await page.reload();
  await expect(label(page)).toHaveText(/Page \d/);
  await page.waitForTimeout(1500);
  const twin = await page.evaluate(() => {
    const frames = [...document.querySelectorAll(".peek-win iframe")] as HTMLIFrameElement[];
    return frames.map((f) => f.contentDocument?.querySelectorAll("#vm-side svg[data-note]").length || 0);
  });
  expect(Math.max(...twin)).toBeGreaterThan(0);
});

test("iPad: right after a theme change the next swipe still curls (the laid-out pages take the new colours)", async ({ page }, info) => {
  test.skip(!/ipad/.test(info.project.name), "Curl is the iPad default");
  await fresh(page);
  await page.waitForTimeout(1500);
  await page.getByRole("button", { name: "Aa" }).click();
  await page.getByRole("radio", { name: "Dark", exact: true }).click();
  await page.keyboard.press("Escape");
  await page.getByTestId("settings-backdrop").click({ force: true, timeout: 1500 }).catch(() => undefined);
  await expect(page.getByTestId("settings")).toHaveCount(0);
  await page.waitForTimeout(250);
  await swipe(page, 0.9, 0.5, true);
  expect(await page.evaluate(() => document.querySelector("[data-testid=curl-fx]")!.classList.contains("on"))).toBe(true);
  // The page under the curl is in the new colours too.
  const ink = await page.evaluate(() => {
    const twin = [...document.querySelectorAll(".peek-win iframe.on")][0] as HTMLIFrameElement | undefined;
    const main = document.querySelector("iframe[data-testid=page]") as HTMLIFrameElement;
    const colour = (f?: HTMLIFrameElement) => (f ? getComputedStyle(f.contentDocument!.getElementById("flow")!).color : "");
    return { twin: colour(twin), main: colour(main) };
  });
  expect(ink.main).toBe("rgb(227, 221, 210)"); // Dark's reading colour
  expect(ink.twin).toBe(ink.main);
  await release(page, 0.5);
  await expect(label(page)).toHaveText("Page 2");
});
