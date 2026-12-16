import { expect, type Locator, type Page } from "playwright/test";

export const ANSWER = "Austen opens with irony: the 'universal truth' is really what ambitious families want to believe about rich single men.";

/** Pretend a key is configured and answer every chip from a fixed stream. Counts calls. */
export const FOLLOW_ANSWER = "Put simply: families decide a rich newcomer must want a wife, whatever he thinks.";

export async function mockAi(page: Page, options: { ocr?: string } = {}) {
  const calls: { intent: string; selectedText: string; surroundingText: string; storySoFar?: string; dictionary?: string; question?: string; history?: { q: string; a: string }[] }[] = [];
  const ocr: { image: string }[] = [];
  await page.route("**/api/ocr", async (route) => {
    ocr.push(route.request().postDataJSON());
    await route.fulfill({ json: { text: options.ocr ?? "lighthouse", inputTokens: 270, totalMs: 400 } });
  });
  (calls as unknown as { ocr: typeof ocr }).ocr = ocr;
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true, model: "mock", companion: true } }));
  await page.route("**/api/companion", async (route) => {
    calls.push(route.request().postDataJSON());
    await new Promise((resolve) => setTimeout(resolve, 350)); // a little model latency
    const text = (calls[calls.length - 1]?.intent === "followup") ? FOLLOW_ANSWER : ANSWER;
    const parts = text.match(/.{1,24}/g)!;
    const body = parts.map((delta) => `data: ${JSON.stringify({ delta })}\n\n`).join("") + `data: ${JSON.stringify({ done: true, inputTokens: 1400 })}\n\n`;
    await route.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body });
  });
  await page.route("**/api/summary", (route) => route.fulfill({ json: { summary: "Mrs Bennet hopes to marry a daughter to the newly arrived Mr Bingley.", inputTokens: 900 } }));
  return calls;
}

/**
 * The Library shows one stage at a time (Reading · Watching · Unread · Finished; no All, Rohit 16 Dec):
 * switch to the stage that holds this title, if it is not on screen already.
 */
export async function shelfWith(page: Page, title: string) {
  const shown = () => page.locator("[data-testid=cover-card], [data-testid=list-row], [data-testid=video-card]").filter({ hasText: title });
  if (await shown().count()) return;
  for (const id of ["reading", "watching", "unread", "finished"]) {
    const tab = page.getByTestId("tab-" + id);
    if (!(await tab.count())) return;
    await tab.click();
    if (await shown().count()) return;
  }
}

/** How many things the Library holds across its stages (the sum of the stage counts). */
export async function shelfTotal(page: Page): Promise<number> {
  const counts = await page.getByTestId("shelf-tabs").locator(".stage-count").allTextContents().catch(() => [] as string[]);
  return counts.reduce((sum, text) => sum + (parseInt(text, 10) || 0), 0);
}

export async function openBook(page: Page, title: string) {
  if (await page.getByTestId("shelf-tabs").count()) await shelfWith(page, title);
  await page.getByRole("button", { name: title }).first().click();
  await expect(page.getByTestId("reader")).toBeVisible();
  await expect(page.getByTestId("page-label")).toHaveText(/Page \d+/, { timeout: 15_000 });
}

export async function goToChapter(page: Page, name: string) {
  await page.getByRole("button", { name: "Contents" }).click();
  await page.getByTestId("toc").getByRole("button", { name, exact: true }).click();
  await expect(page.locator(".chapter")).toHaveText(name);
  await expect(page.getByTestId("page-label")).toHaveText(/Page \d+/);
}

/** Turn pages until the phrase is on screen, like a reader would. */
export async function bringIntoView(page: Page, phrase: string) {
  for (let i = 0; i < 400; i++) {
    const visible = await page.evaluate((target) => {
      const frame = document.querySelector("iframe")!.contentDocument!;
      const range = findRange(frame, target);
      if (!range) return 1;
      const rect = [...range.getClientRects()].find((r) => r.width > 1)!;
      const scroller = frame.getElementById("scroller")!;
      if (frame.getElementById("flow")!.dataset.scroll === "1") {
        // Articles scroll: bring the line a little below the top, like a reader scrolling to it.
        if (rect.top >= 0 && rect.bottom <= scroller.clientHeight - 24) return 0;
        scroller.scrollTop += rect.top - 80;
        return 1;
      }
      const middle = rect.left + rect.width / 2;
      // 0 = in view; -1 = on an earlier page; 1 = later (or not in this chunk yet).
      return middle < 0 ? -1 : middle > frame.documentElement.clientWidth ? 1 : 0;
      function findRange(doc: Document, text: string) {
        const walker = doc.createTreeWalker(doc.getElementById("flow")!, NodeFilter.SHOW_TEXT);
        let node = walker.nextNode() as Text | null;
        while (node) {
          const at = node.data.indexOf(text);
          if (at >= 0) {
            const r = doc.createRange();
            r.setStart(node, at);
            r.setEnd(node, at + text.length);
            return r;
          }
          node = walker.nextNode() as Text | null;
        }
        return null;
      }
    }, phrase);
    if (visible === 0) return;
    if (await page.getByTestId("reader").getAttribute("data-kind") === "article") {
      await page.waitForTimeout(350); // let the scroll settle (position and popover follow it)
      continue;
    }
    await page.keyboard.press(visible < 0 ? "ArrowLeft" : "ArrowRight");
    await page.waitForTimeout(60);
  }
  throw new Error(`could not bring "${phrase}" into view`);
}

export async function select(page: Page, phrase: string) {
  await page.locator("iframe[data-testid=page]").first().waitFor();
  await page.evaluate((target) => {
    const frame = document.querySelector("iframe")!.contentDocument!;
    const walker = frame.createTreeWalker(frame.getElementById("flow")!, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode() as Text | null;
    while (node) {
      const index = node.data.indexOf(target);
      if (index >= 0) {
        const range = frame.createRange();
        range.setStart(node, index);
        range.setEnd(node, index + target.length);
        const selection = frame.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        frame.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
        return;
      }
      node = walker.nextNode() as Text | null;
    }
    throw new Error(`missing phrase ${target}`);
  }, phrase);
}

export async function selectionRect(page: Page) {
  return page.evaluate(() => {
    const frame = document.querySelector("iframe")!;
    const sel = frame.contentDocument!.getSelection();
    if (sel?.rangeCount) {
      const range = sel.getRangeAt(0).getBoundingClientRect();
      const box = frame.getBoundingClientRect();
      return { top: box.top + range.top, bottom: box.top + range.bottom, left: box.left + range.left, right: box.left + range.right };
    }
    const hook = (window as Window & { __vellumSelRect?: { top: number; bottom: number; left: number; right: number } }).__vellumSelRect;
    if (hook) return hook;
    throw new Error("no selection");
  });
}

/** Real touch (or a pointer/touch sequence if the engine has no touchscreen). Never use locator.click() for iOS regressions. */
export async function tapControl(page: Page, locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("control is not visible");
  const x = box.x + box.width / 2;
  const y = box.y + Math.min(box.height / 2, 18);
  await tapPoint(page, x, y);
}

export async function tapPoint(page: Page, x: number, y: number) {
  if (page.touchscreen) {
    await page.touchscreen.tap(x, y);
    return;
  }
  await page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y);
    if (!el) throw new Error(`no element at ${x},${y}`);
    for (const type of ["pointerdown", "touchstart", "pointerup", "touchend", "click"] as const) {
      if (type.startsWith("touch")) {
        const touch = new Touch({ identifier: 1, target: el, clientX: x, clientY: y });
        el.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === "touchend" ? [] : [touch], changedTouches: [touch] }));
      } else {
        el.dispatchEvent(new PointerEvent(type === "click" ? "click" : type, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, pointerType: "touch", button: 0 }));
      }
    }
  }, { x, y });
}

export async function highlightCount(page: Page) {
  return page.evaluate(() => {
    const frame = document.querySelector("iframe")!;
    const view = frame.contentWindow as unknown as { CSS?: { highlights?: { get: (name: string) => { size: number } | undefined } } };
    return view.CSS?.highlights?.get("vellum")?.size || 0;
  });
}


/** An iPhone-sized Playwright project (the Vault note sheet is for this layout, not iPad). */
export const phoneProject = (name: string) => name === "webkit-iphone";

/** Finish editing a Vault comment: the phone uses the note sheet's ✓; iPad and laptop use Save. */
export async function saveVaultComment(page: Page, item: Locator) {
  const sheet = page.getByTestId("vault-note-sheet");
  if (await sheet.count()) {
    await sheet.getByTestId("note-done").click();
    await expect(sheet).toHaveCount(0);
    return;
  }
  await item.getByRole("button", { name: "Save", exact: true }).click();
}
