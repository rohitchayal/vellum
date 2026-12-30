import { expect, test, type Locator, type Page } from "playwright/test";
import { mkdirSync } from "node:fs";
import { makeEpub } from "../tests/fixture";
import { encodeStroke } from "../shared/ink";
import { mockAi, openBook, select, tapControl, tapPoint } from "./helpers";
import { wordStrokes } from "./pen";

test.use({ serviceWorkers: "block" });
const PHRASE = "a single man in possession of a good fortune";
const WAIT = 450;

async function act(page: Page, loc: Locator) {
  await expect(loc).toBeVisible();
  await page.waitForTimeout(250);
  loc = loc.first();
  await loc.scrollIntoViewIfNeeded();
  const touch = await page.evaluate(() => /iPhone|iPad|Macintosh/.test(navigator.userAgent) && (navigator.maxTouchPoints > 0 || "ontouchstart" in window));
  if (touch && !test.info().project.name.startsWith("desktop") && test.info().project.name !== "chromium" && test.info().project.name !== "webkit") await tapControl(page, loc);
  else await loc.click();
}

async function start(page: Page) {
  await mockAi(page);
  await page.addInitScript(() => localStorage.setItem("vellum:chrome-hold", "1"));
  await page.goto("/");
  await page.setInputFiles("input[type=file]", { name: "pride.epub", mimeType: "application/epub+zip", buffer: Buffer.from(makeEpub({ chapters: 3, paragraphs: 20 })) });
  await openBook(page, "Pride and Prejudice");
  await page.locator("iframe[data-testid=page]").first().waitFor();
  await page.waitForTimeout(400);
}

async function savedRows(page: Page, patch?: Record<string, unknown>) {
  return page.evaluate(async (changes) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("vellum");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      return await new Promise<any[]>((resolve, reject) => {
        const tx = db.transaction("highlights", changes ? "readwrite" : "readonly");
        const store = tx.objectStore("highlights");
        let rows: any[] = [];
        const req = store.getAll();
        req.onsuccess = () => {
          rows = req.result.map((row) => {
            if (changes && !row.deleted) {
              const updated = { ...row, ...changes };
              store.put(updated, row.id);
              return updated;
            }
            return row;
          });
        };
        tx.oncomplete = () => resolve(rows.filter((r) => !r.deleted));
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  }, patch);
}

async function close(page: Page) {
  if (await page.getByTestId("chips").count()) {
    await page.waitForTimeout(WAIT);
    const done = page.getByTestId("chips").getByTestId("note-done");
    if (await done.count()) await act(page, done);
    else await page.keyboard.press("Escape");
  }
  await expect(page.getByTestId("chips")).toHaveCount(0);
  await page.waitForTimeout(WAIT);
}

async function point(page: Page) {
  return page.evaluate(() => {
    const frame = document.querySelector<HTMLIFrameElement>("iframe[data-testid=page]")!;
    const view = frame.contentWindow as any;
    const range = [...view.CSS.highlights.get("vellum")][0] as Range;
    const rect = [...range.getClientRects()].find((r) => r.width > 1)!;
    const box = frame.getBoundingClientRect();
    return { x: box.left + rect.left + Math.min(rect.width / 2, 40), y: box.top + rect.top + rect.height / 2 };
  });
}

async function menu(page: Page) {
  await close(page);
  await page.waitForTimeout(WAIT);
  // Let saved toasts disappear so they don't sit under the fingers.
  const at = await point(page);
  if (["chromium", "webkit"].includes(test.info().project.name)) await page.mouse.click(at.x, at.y);
  else await tapPoint(page, at.x, at.y);
  await expect(page.getByTestId("kept-menu")).toBeVisible();
  if (test.info().project.name.startsWith("ipad")) await smallPanel(page);
  return page.getByTestId("kept-menu");
}

async function save(page: Page) {
  await select(page, PHRASE);
  await act(page, page.getByTestId("save-vault"));
  await expect.poll(async () => (await savedRows(page)).length).toBe(1);
  await page.waitForTimeout(WAIT);
}

async function card(page: Page) {
  const pop = page.getByTestId("chips");
  await expect(pop).toHaveClass(/note-card/);
  await expect(pop.getByTestId("comment-preview")).toBeVisible();
  await expect(pop.locator("textarea")).toHaveCount(0); // no Scribble before a finger tap
  const box = (await pop.boundingBox())!;
  expect(Math.abs(box.height - page.viewportSize()!.height / 2)).toBeLessThan(5);
  return pop;
}

async function pen(page: Page, target?: Locator) {
  const loc = target || page.getByTestId("chips").getByTestId("note-composer");
  const box = (await loc.boundingBox())!;
  const strokes = wordStrokes("HI", box.x + 24, box.y + Math.min(30, box.height / 3), 28);
  if (test.info().project.name.includes("chromium")) {
    const cdp = await page.context().newCDPSession(page);
    for (const stroke of strokes) {
      await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: stroke[0][0], y: stroke[0][1], button: "left", buttons: 1, clickCount: 1, pointerType: "pen", force: .5 });
      for (const [x, y] of stroke.slice(1)) await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "left", buttons: 1, pointerType: "pen", force: .5 });
      const end = stroke[stroke.length - 1];
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: end[0], y: end[1], button: "left", buttons: 0, clickCount: 1, pointerType: "pen" });
    }
    await cdp.detach();
  } else {
    await page.evaluate(async (strokes) => {
      const root = document.querySelector('[data-testid=chips] [data-testid=note-composer]')!;
      let id = 80;
      for (const stroke of strokes) {
        const init = (i: number) => ({ bubbles: true, cancelable: true, composed: true, pointerId: id, pointerType: "pen", isPrimary: true, clientX: stroke[i][0], clientY: stroke[i][1], pressure: .5 });
        const el = document.elementFromPoint(stroke[0][0], stroke[0][1]) || root;
        el.dispatchEvent(new PointerEvent("pointerdown", init(0)));
        for (let i = 1; i < stroke.length; i++) root.dispatchEvent(new PointerEvent("pointermove", init(i)));
        root.dispatchEvent(new PointerEvent("pointerup", init(stroke.length - 1)));
        id++;
        await new Promise((r) => setTimeout(r, 10));
      }
    }, strokes);
  }
}

async function askOnly(page: Page) {
  const pop = page.getByTestId("chips");
  await expect(pop).toBeVisible();
  await expect(pop.locator(".pop-kept")).toHaveCount(0);
  await expect(pop.getByTestId("note-composer")).toHaveCount(0);
  await expect(pop.getByRole("button", { name: "Done", exact: true })).toHaveCount(0);
  await expect(pop.locator(".pop-chips .chip").first()).toBeVisible();
}

async function smallPanel(page: Page) {
  const pop = page.getByTestId("chips");
  await expect(pop).not.toHaveClass(/note-card/);
  await expect(pop.getByTestId("add-comment")).toHaveCount(0);
  await expect(pop.locator(".pop-kept")).toHaveCount(0);
  await expect(pop.getByRole("button", { name: "Done", exact: true })).toHaveCount(0);
  await expect(pop.getByTestId("open-vault")).toHaveCount(0);
}

async function shot(page: Page, name: string) {
  const dir = process.env.VELLUM_COMMENT_SHOTS;
  if (!dir || test.info().project.name !== "ipad-mini") return;
  mkdirSync(dir, { recursive: true });
  await page.waitForTimeout(WAIT);
  await page.screenshot({ path: dir + "/" + name + ".png" });
}

async function reloadBook(page: Page, patch: Record<string, unknown>) {
  await close(page);
  await savedRows(page, patch);
  await page.reload();
  if (!(await page.getByTestId("reader").count())) {
    await page.waitForTimeout(500);
    if (!(await page.getByTestId("reader").count())) await openBook(page, "Pride and Prejudice");
  }
  await expect.poll(async () => page.evaluate(() => {
    const frame = document.querySelector<HTMLIFrameElement>("iframe[data-testid=page]");
    const view = frame?.contentWindow as any;
    return view?.CSS?.highlights?.get("vellum")?.size || 0;
  })).toBe(1);
}

test.describe("iPad comment panels", () => {
  test.beforeEach(({}, info) => { test.skip(!info.project.name.startsWith("ipad"), "iPad only"); });

  test("saving, tapping a highlight, Comment and Ask open the right panels", async ({ page }) => {
    await start(page);
    await save(page);
    await card(page);
    await expect(page.getByTestId("note-quote")).toContainText(PHRASE);
    await expect(page.getByTestId("add-comment")).toHaveCount(0);
    await expect(page.getByTestId("toast")).toContainText("Saved");
    const opacity = await page.getByTestId("chips").evaluate((el) => {
      const s = getComputedStyle(el);
      const canvas = document.createElement("canvas");
      const c = canvas.getContext("2d")!;
      c.fillStyle = s.backgroundColor;
      c.fillRect(0, 0, 1, 1);
      return { opacity: s.opacity, alpha: c.getImageData(0, 0, 1, 1).data[3] };
    });
    expect(opacity).toEqual({ opacity: "1", alpha: 255 });
    await shot(page, "v2-after-save");

    let m = await menu(page);
    await act(page, m.getByRole("menuitem", { name: "Comment", exact: true }));
    let pop = await card(page);
    await page.waitForTimeout(600);
    await card(page);
    await shot(page, "02-comment-no-note");

    await act(page, pop.getByTestId("comment-preview"));
    await expect(pop.getByTestId("comment")).toBeFocused();
    await pop.getByTestId("comment").fill("My typed comment");
    await close(page);
    await expect.poll(async () => (await savedRows(page))[0].note).toBe("My typed comment");

    m = await menu(page);
    await act(page, m.getByRole("menuitem", { name: "Ask", exact: true }));
    await askOnly(page);
    await expect(pop.getByTestId("pop-ask-input")).toBeVisible();
    await expect(pop.getByTestId("add-comment")).toHaveCount(0);
    await shot(page, "03-ask");
    await pop.getByTestId("pop-ask-input").fill("What does this mean?");
    await act(page, pop.getByTestId("pop-ask-send"));
    await expect(pop.getByTestId("answer")).toContainText("Austen opens");
    await askOnly(page);
    await pop.getByTestId("follow-up").fill("And then?");
    await pop.getByTestId("follow-up").press("Enter");
    await expect(pop.getByTestId("turn-answer")).toContainText("families decide");
    await askOnly(page);
    await act(page, pop.getByTestId("close-answer"));
    await askOnly(page);
    await expect(pop.getByTestId("pop-ask-input")).toBeVisible();

    m = await menu(page);
    await act(page, m.getByRole("menuitem", { name: "Edit comment", exact: true }));
    pop = await card(page);
    await expect(pop.getByTestId("comment-preview")).toHaveText("My typed comment");
    await pen(page);
    await expect(pop.locator("textarea")).toHaveCount(0);
    await expect.poll(async () => (await savedRows(page))[0].noteInk?.length || 0).toBeGreaterThan(0);
    await expect(pop).toHaveClass(/note-card/);
  });

  test("Pencil writes immediately after opening an empty comment", async ({ page }) => {
    await start(page);
    await save(page);
    const m = await menu(page);
    await act(page, m.getByRole("menuitem", { name: "Comment", exact: true }));
    const pop = await card(page);
    await pen(page);
    await expect(pop.locator("textarea")).toHaveCount(0);
    await expect.poll(async () => (await savedRows(page))[0].noteInk?.length || 0).toBeGreaterThan(0);
    await close(page);
    const again = await menu(page);
    await act(page, again.getByRole("menuitem", { name: /^(Edit comment|Comment)$/ }));
    await expect(pop).toHaveClass(/note-card/);
    await expect(pop.locator("textarea")).toHaveCount(0);
  });

  test("an answer on a new selection stays Ask-only; Save to Vault opens the note card", async ({ page }) => {
    await start(page);
    await select(page, PHRASE);
    const pop = page.getByTestId("chips");
    await askOnly(page);
    await smallPanel(page);
    await act(page, pop.getByRole("button", { name: "Explain simply", exact: true }));
    await expect(pop.getByTestId("answer")).toContainText("Austen opens");
    await askOnly(page);
    await smallPanel(page);
    await act(page, pop.getByTestId("save-vault"));
    await card(page);
    await expect(pop.getByTestId("note-quote")).toContainText(PHRASE);
    await expect(pop.getByTestId("inline-answer")).toHaveCount(0);
    await act(page, pop.getByTestId("comment-preview"));
    await pop.getByTestId("comment").fill("Saved with Return");
    await pop.getByTestId("comment").press("Enter");
    await expect.poll(async () => (await savedRows(page))[0].note).toBe("Saved with Return");
    await expect(pop).toHaveClass(/note-card/);
    await expect(pop.getByTestId("add-comment")).toHaveCount(0);
  });

  for (const method of ["Done", "outside", "swipe"] as const) {
    test("closing an empty new note with " + method + " keeps only the highlight", async ({ page }) => {
      await start(page);
      await save(page);
      const pop = await card(page);
      const toast = page.getByTestId("toast");
      await expect(toast).toBeVisible();
      const t = (await toast.boundingBox())!;
      const c = (await pop.boundingBox())!;
      expect(t.y + t.height).toBeLessThanOrEqual(c.y);
      if (method === "Done") await act(page, pop.getByTestId("note-done"));
      else if (method === "outside") await tapPoint(page, 20, 110);
      else {
        const head = pop.getByRole("heading", { name: "Note", exact: true });
        const box = (await head.boundingBox())!;
        await head.dispatchEvent("pointerdown", { pointerId: 7, pointerType: "touch", button: 0, clientX: box.x + 10, clientY: box.y + 10, bubbles: true });
        await page.evaluate(({ x, y }) => {
          window.dispatchEvent(new PointerEvent("pointermove", { pointerId: 7, pointerType: "touch", clientX: x, clientY: y + 240, bubbles: true }));
          window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 7, pointerType: "touch", clientX: x, clientY: y + 240, bubbles: true }));
        }, { x: box.x + 10, y: box.y + 10 });
      }
      await expect(pop).toHaveCount(0);
      await page.waitForTimeout(250);
      const rows = await savedRows(page);
      expect(rows.length).toBe(1);
      expect(rows[0].note || "").toBe("");
      expect(rows[0].noteInk || []).toEqual([]);
      await reloadBook(page, {});
      expect((await savedRows(page))[0].note || "").toBe("");
    });
  }

  test("Undo removes an empty new highlight and closes its card", async ({ page }) => {
    await start(page);
    await save(page);
    await card(page);
    await act(page, page.getByTestId("toast-undo"));
    await expect(page.getByTestId("chips")).toHaveCount(0);
    await expect.poll(async () => (await savedRows(page)).length).toBe(0);
  });

  for (const kind of ["typed", "handwritten"] as const) {
    test("Undo preserves " + kind + " writing and can restore it", async ({ page }) => {
      await start(page);
      await save(page);
      const pop = await card(page);
      if (kind === "typed") {
        await act(page, pop.getByTestId("comment-preview"));
        await pop.getByTestId("comment").fill("Keep this thought");
      } else {
        await pen(page);
        await page.waitForTimeout(900); // allow palm rejection after writing to end
      }
      await act(page, page.getByTestId("toast-undo"));
      await expect(pop).toHaveCount(0);
      await expect(page.getByTestId("toast")).toContainText("your writing is in the Bin");
      await expect.poll(async () => (await savedRows(page)).length).toBe(0);
      await act(page, page.getByTestId("toast-undo"));
      await expect.poll(async () => (await savedRows(page)).length).toBe(1);
      const row = (await savedRows(page))[0];
      if (kind === "typed") expect(row.note).toBe("Keep this thought");
      else expect(row.noteInk?.length || 0).toBeGreaterThan(0);
    });
  }

  test("saving part of an Ask answer keeps the answer open", async ({ page }) => {
    await start(page);
    await select(page, PHRASE);
    const pop = page.getByTestId("chips");
    await act(page, pop.getByRole("button", { name: "Explain simply", exact: true }));
    await expect(pop.getByTestId("answer")).toContainText("Austen opens");
    await page.waitForTimeout(250);
    await pop.getByTestId("answer").evaluate((el) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node && !node.textContent?.trim()) node = walker.nextNode();
      if (!node) throw new Error("No answer text");
      const range = document.createRange();
      range.selectNodeContents(node);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    });
    await expect(page.getByTestId("ai-save-pill")).toBeVisible();
    await page.getByTestId("ai-save-pill").click();
    await expect(page.getByTestId("ai-save-sheet")).toBeVisible();
    await page.getByTestId("ai-save-confirm").click();
    await expect.poll(async () => (await savedRows(page)).length).toBe(1);
    await expect(pop.getByTestId("answer")).toContainText("Austen opens");
    await askOnly(page);
    await smallPanel(page);
    await act(page, pop.getByTestId("close-answer"));
    await expect(pop).toHaveCount(0);
    expect((await savedRows(page)).length).toBe(1);
  });

  for (const kind of ["ink", "recording"] as const) {
    test("existing " + kind + " opens in the full card", async ({ page }) => {
      await start(page);
      await save(page);
      const now = Date.now();
      await reloadBook(page, kind === "ink"
        ? { ink: { w: 80, h: 60, strokes: [encodeStroke([[10, 10, .5], [60, 40, .5]])], createdAt: now } }
        : { voice: { audio: "voice-test.m4a", mime: "audio/mp4", ms: 1000, transcript: "A recorded thought", state: "done", at: now } });
      const m = await menu(page);
      await act(page, m.getByRole("menuitem", { name: "Ask", exact: true }));
      await askOnly(page);
      const again = await menu(page);
      await act(page, again.getByRole("menuitem", { name: /^(Edit comment|Comment)$/ }));
      const pop = page.getByTestId("chips");
      await expect(pop).toHaveClass(/note-card/);
      await expect(pop.locator("textarea")).toHaveCount(0);
      if (kind === "ink") await expect(pop.getByTestId("legacy-note-ink")).toBeVisible();
      else await expect(pop).toContainText("A recorded thought");
    });
  }

  test("Margin Mode uses the same comment, Ask and save panels", async ({ page }) => {
    await start(page);
    await save(page);
    await close(page);
    await act(page, page.getByTestId("margin-mode"));
    await expect(page.getByTestId("reader")).toHaveAttribute("data-margin", "1");
    const setup = page.getByTestId("margin-setup");
    if (await setup.isVisible()) {
      await act(page, setup.getByRole("button").last());
    }
    await page.waitForTimeout(700);

    let m = await menu(page);
    await act(page, m.getByRole("menuitem", { name: "Comment", exact: true }));
    await card(page);
    m = await menu(page);
    await act(page, m.getByRole("menuitem", { name: "Ask", exact: true }));
    await askOnly(page);
    await close(page);

    await select(page, "However little known the feelings");
    await act(page, page.getByTestId("save-vault"));
    await expect.poll(async () => (await savedRows(page)).length).toBe(2);
    await card(page);
  });
});

test("iPhone and desktop keep their existing comment editor", async ({ page }, info) => {
  test.skip(info.project.name.startsWith("ipad"), "iPhone and desktop");
  await start(page);
  await save(page);
  const pop = page.getByTestId("chips");
  await expect(pop.getByTestId("comment")).toBeVisible();
  expect((await pop.locator(".note-composer").boundingBox())!.height).toBeGreaterThanOrEqual(56);
  if (info.project.name === "webkit-iphone") {
    await expect(pop).toHaveClass(/note-card/);
    await expect(pop.getByTestId("note-quote")).toContainText(PHRASE);
    await expect(pop.getByTestId("comment")).not.toBeFocused();
    if (process.env.VELLUM_COMMENT_SHOTS) {
      mkdirSync(process.env.VELLUM_COMMENT_SHOTS, { recursive: true });
      await page.waitForTimeout(WAIT);
      await page.screenshot({ path: process.env.VELLUM_COMMENT_SHOTS + "/v2-after-save-iphone.png" });
    }
    await act(page, pop.getByTestId("comment"));
  }
  if (info.project.name !== "webkit-iphone") await expect(pop.getByTestId("comment")).toBeFocused();
  await pop.getByTestId("comment").fill("Existing workflow");
  await close(page);
  const m = await menu(page);
  await act(page, m.getByRole("menuitem", { name: "Edit comment", exact: true }));
  await expect(pop.getByTestId("comment")).toHaveValue("Existing workflow");
  if (info.project.name === "webkit-iphone") await expect(pop.getByTestId("comment")).toBeEditable();
  else await expect(pop.getByTestId("comment")).toBeFocused();
  await expect(pop.getByTestId("add-comment")).toHaveCount(0);
  if (info.project.name === "webkit-iphone") {
    await expect(pop.locator("[data-typing]")).toHaveCount(0);
    await expect(pop.getByTestId("comment-preview")).toHaveCount(0);
  }
});
