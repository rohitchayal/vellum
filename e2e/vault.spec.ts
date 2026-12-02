import { test, expect, type Page } from "playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { makeEpub } from "../tests/fixture";

const dir = "e2e/fixtures";
const shots = "/workspace/ereaders/shots";
mkdirSync(dir, { recursive: true });
mkdirSync(shots, { recursive: true });
writeFileSync(`${dir}/pride.epub`, makeEpub({ title: "Pride and Prejudice", author: "Jane Austen", chapters: 4 }));
writeFileSync(`${dir}/frank.epub`, makeEpub({ title: "Frankenstein", author: "Mary Shelley", chapters: 2 }));
// One very long chapter, laid out in several windows.
writeFileSync(`${dir}/emma.epub`, makeEpub({ title: "Emma", author: "Jane Austen", chapters: 2, paragraphs: 140 }));

const ARTICLE = "http://127.0.0.1:4799/article.html";
const ANSWER = "Austen opens with irony: the 'universal truth' is really what ambitious families want to believe about rich single men.";

// Keep the service worker out of the way so the AI endpoints can be mocked in every engine.
test.use({ serviceWorkers: "block" });

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => indexedDB.deleteDatabase("vellum"));
  await page.reload();
  await expect(page.getByText("No books yet")).toBeVisible();
});

/** Pretend a key is configured and answer every chip from a fixed stream. Counts calls. */
async function mockAi(page: Page) {
  const calls: { intent: string; selectedText: string; surroundingText: string; storySoFar?: string; dictionary?: string }[] = [];
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true, model: "mock", companion: true } }));
  await page.route("**/api/companion", async (route) => {
    calls.push(route.request().postDataJSON());
    await new Promise((resolve) => setTimeout(resolve, 350)); // a little model latency
    const parts = ANSWER.match(/.{1,24}/g)!;
    const body = parts.map((delta) => `data: ${JSON.stringify({ delta })}\n\n`).join("") + `data: ${JSON.stringify({ done: true, inputTokens: 1400 })}\n\n`;
    await route.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body });
  });
  await page.route("**/api/summary", (route) => route.fulfill({ json: { summary: "Mrs Bennet hopes to marry a daughter to the newly arrived Mr Bingley.", inputTokens: 900 } }));
  return calls;
}

async function openBook(page: Page, title: string) {
  await page.getByRole("button", { name: title }).first().click();
  await expect(page.getByTestId("reader")).toBeVisible();
  await expect(page.getByTestId("page-label")).toHaveText(/Page \d+/, { timeout: 15_000 });
}

async function goToChapter(page: Page, name: string) {
  await page.getByRole("button", { name: "Contents" }).click();
  await page.getByTestId("toc").getByRole("button", { name, exact: true }).click();
  await expect(page.locator(".chapter")).toHaveText(name);
  await expect(page.getByTestId("page-label")).toHaveText(/Page \d+/);
}

/** Turn pages until the phrase is on screen, like a reader would. */
async function bringIntoView(page: Page, phrase: string) {
  for (let i = 0; i < 160; i++) {
    const visible = await page.evaluate((target) => {
      const frame = document.querySelector("iframe")!.contentDocument!;
      const range = findRange(frame, target);
      if (!range) return false;
      const rect = [...range.getClientRects()].find((r) => r.width > 1)!;
      const middle = rect.left + rect.width / 2;
      return middle >= 0 && middle <= frame.documentElement.clientWidth;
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
    if (visible) return;
    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(60);
  }
  throw new Error(`could not bring "${phrase}" into view`);
}

async function select(page: Page, phrase: string) {
  await page.locator("iframe").first().waitFor();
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

async function selectionRect(page: Page) {
  return page.evaluate(() => {
    const frame = document.querySelector("iframe")!;
    const range = frame.contentDocument!.getSelection()!.getRangeAt(0).getBoundingClientRect();
    const box = frame.getBoundingClientRect();
    return { top: box.top + range.top, bottom: box.top + range.bottom, left: box.left + range.left, right: box.left + range.right };
  });
}

test("selecting shows a few questions; the AI answers only after a tap, inline", async ({ page }, info) => {
  const calls = await mockAi(page);
  const warms: (string | null)[] = [];
  page.on("request", (request) => { if (request.url().endsWith("/api/warm")) warms.push(request.postData()); });
  await page.setInputFiles("input[type=file]", [`${dir}/pride.epub`]);
  await openBook(page, "Pride and Prejudice");
  await goToChapter(page, "Chapter 2");

  const phrase = "a single man in possession of a good fortune";
  await bringIntoView(page, phrase);
  const started = Date.now();
  await select(page, phrase);
  const pop = page.getByTestId("chips");
  for (const label of ["What is the author saying?", "Explain simply", "Learn more", "Example", "Save to Vault"]) {
    await expect(pop.getByRole("button", { name: label })).toBeVisible();
  }
  const chipsMs = Date.now() - started;
  // Next to the selection, not a separate chat page.
  const rect = await selectionRect(page);
  const popBox = (await pop.boundingBox())!;
  const gap = popBox.y >= rect.bottom ? popBox.y - rect.bottom : rect.top - (popBox.y + popBox.height);
  expect(gap).toBeGreaterThanOrEqual(0);
  expect(gap).toBeLessThan(40);
  await expect(page.getByTestId("companion")).toHaveCount(0);
  await expect(page.getByTestId("sheet")).toHaveCount(0);
  await page.waitForTimeout(700);
  expect(calls).toHaveLength(0); // nothing asked yet
  expect(warms.length).toBeGreaterThan(0); // only the connection was warmed, with no body
  expect(warms.every((body) => !body)).toBe(true);
  if (info.project.name === "webkit-iphone") await page.screenshot({ path: `${shots}/vault_phone_selection_chips.png` });
  if (info.project.name === "chromium") await page.screenshot({ path: `${shots}/vault_desktop_selection_chips.png` });

  await pop.getByRole("button", { name: "Explain simply" }).click();
  await expect(page.getByTestId("typing")).toBeVisible(); // a calm cue at once, before the first word
  await expect(page.getByTestId("inline-answer")).toContainText("Austen opens with irony");
  await expect(page.getByTestId("typing")).toHaveCount(0);
  expect(calls).toHaveLength(1);
  expect(calls[0].intent).toBe("explain");
  expect(calls[0].selectedText).toBe(phrase);
  expect(calls[0].surroundingText).toContain(`⟦${phrase}⟧`);
  expect(calls[0].surroundingText.length).toBeGreaterThan(1500); // a real window, not a snippet
  expect(calls[0].surroundingText.length).toBeLessThan(10_500); // and not the whole book
  if (info.project.name === "webkit-iphone") await page.screenshot({ path: `${shots}/vault_phone_inline_answer.png` });
  if (info.project.name === "chromium") await page.screenshot({ path: `${shots}/vault_desktop_inline_answer.png` });

  // Saving keeps the answer with the quote.
  await pop.getByRole("button", { name: "Save to Vault" }).click();
  await expect(page.getByTestId("saved")).toBeVisible();
  await page.getByLabel("Note").fill("Irony from the first line");
  await page.getByLabel("Note").press("Enter");

  // Meaning: the offline dictionary shows at once, then the AI adds the nuance in this passage.
  await select(page, "acknowledged");
  await expect(pop.getByRole("button", { name: "Meaning" })).toBeVisible();
  await pop.getByRole("button", { name: "Meaning" }).click();
  await expect(page.getByTestId("dictionary")).toContainText(/accepted|admit|receipt/i, { timeout: 1000 });
  await expect(page.getByTestId("answer")).toContainText("Austen opens");
  expect(calls).toHaveLength(2);
  expect(calls[1].intent).toBe("meaning");
  expect(calls[1].dictionary).toMatch(/accepted|admit|receipt/i);

  // The chapter summary was fetched in the background after the first tap, so the next tap carries it.
  await expect.poll(() => page.evaluate(() => (window.__vellumTokens || []).some((entry) => entry.kind.startsWith("summary")))).toBe(true);
  await select(page, "must be in want of a wife");
  await pop.getByRole("button", { name: "Example" }).click();
  await expect(page.getByTestId("inline-answer")).toContainText("Austen opens");
  expect(calls).toHaveLength(3);
  expect(calls[2].storySoFar).toContain("Chapter 1: Mrs Bennet");

  // Tapping the page closes it.
  await page.keyboard.press("Escape");
  await expect(pop).toHaveCount(0);
  console.log(`CHIPS ${info.project.name} chipsMs=${chipsMs}`);

  await page.getByRole("button", { name: "Highlights" }).click();
  await page.getByRole("button", { name: "Vault" }).click();
  await expect(page.getByTestId("vault-item")).toHaveCount(1);
  await expect(page.getByTestId("vault-item")).toContainText("Irony from the first line");
  await expect(page.getByTestId("vault-item").locator("summary")).toHaveText("Explain simply");
});

test("Vault: save, search, and jump back to the exact passage after a reload", async ({ page }, info) => {
  await page.setInputFiles("input[type=file]", [`${dir}/pride.epub`, `${dir}/frank.epub`]);
  await openBook(page, "Pride and Prejudice");

  await select(page, "Chapter 1, passage 1");
  await page.getByTestId("chips").getByRole("button", { name: "Save to Vault" }).click();
  await expect(page.getByTestId("saved")).toBeVisible();

  await goToChapter(page, "Chapter 3");
  const far = "Chapter 3, passage 7";
  await bringIntoView(page, far);
  const keptPage = (await page.getByTestId("page-label").textContent())!;
  await select(page, far);
  await page.getByTestId("chips").getByRole("button", { name: "Save to Vault" }).click();
  await expect(page.getByTestId("saved")).toBeVisible();
  await page.getByLabel("Note").fill("the seventh passage, for search");
  await page.getByLabel("Note").press("Enter");
  await page.keyboard.press("Escape");

  // Move away, then reload the whole app.
  await goToChapter(page, "Chapter 1");
  await page.reload();
  await expect(page.locator(".chapter")).toHaveText("Chapter 1", { timeout: 15_000 });
  await page.getByRole("button", { name: "‹ Library" }).click();
  await page.getByRole("button", { name: "Vault" }).click();
  await expect(page.getByTestId("vault")).toBeVisible();
  await expect(page.getByTestId("vault-item")).toHaveCount(2);
  await expect(page.getByTestId("source")).toHaveCount(1);

  const search = page.getByLabel("Search the Vault");
  await search.fill("passage 7");
  await expect(page.getByTestId("vault-item")).toHaveCount(1);
  await expect(page.getByTestId("vault-item")).toContainText(far);
  await search.fill("seventh");
  await expect(page.getByTestId("vault-item")).toHaveCount(1);
  await search.fill("pride");
  await expect(page.getByTestId("vault-item")).toHaveCount(2);
  await search.fill("zebra crossing");
  await expect(page.getByTestId("no-results")).toBeVisible();
  await search.fill("seventh");
  const searchMs = await page.evaluate(() => window.__vellumPerf?.searchMs ?? -1);
  if (info.project.name === "webkit-iphone") await page.screenshot({ path: `${shots}/vault_phone_list_search.png` });
  if (info.project.name === "chromium") {
    await search.fill("");
    await page.screenshot({ path: `${shots}/vault_desktop_list.png` });
    await search.fill("seventh");
  }

  await page.getByTestId("vault-item").getByRole("button", { name: far }).click();
  await expect(page.getByTestId("reader")).toBeVisible();
  await expect(page.locator(".chapter")).toHaveText("Chapter 3", { timeout: 15_000 });
  await expect(page.getByTestId("reader")).toHaveAttribute("data-flash", /.+/);
  const flash = await page.evaluate(() => window.__vellumFlash!);
  expect(flash.text).toBe(far);
  expect(flash.inView).toBe(true);
  await expect(page.getByTestId("page-label")).toHaveText(keptPage);
  // The flashed passage is really on screen.
  const onScreen = await page.evaluate((target) => {
    const doc = document.querySelector("iframe")!.contentDocument!;
    const walker = doc.createTreeWalker(doc.getElementById("flow")!, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode() as Text | null;
    while (node) {
      const at = node.data.indexOf(target);
      if (at >= 0) {
        const r = doc.createRange();
        r.setStart(node, at);
        r.setEnd(node, at + target.length);
        const rect = [...r.getClientRects()].find((box) => box.width > 1)!;
        const middle = rect.left + rect.width / 2;
        return middle >= 0 && middle <= doc.documentElement.clientWidth && rect.top >= 0 && rect.bottom <= doc.documentElement.clientHeight + 1;
      }
      node = walker.nextNode() as Text | null;
    }
    return false;
  }, far);
  expect(onScreen).toBe(true);
  // The page is turned exactly, not left half-way between two columns.
  const aligned = await page.evaluate(() => {
    const doc = document.querySelector("iframe")!.contentDocument!;
    const sc = doc.getElementById("scroller")!;
    const stride = parseFloat(doc.getElementById("flow")!.style.columnWidth) + 28;
    return Math.abs(sc.scrollLeft / stride - Math.round(sc.scrollLeft / stride)) < 0.01;
  });
  expect(aligned).toBe(true);
  // And what is drawn is a whole page: no line of the visible column is cut at the left edge.
  const cut = await page.evaluate(() => {
    const doc = document.querySelector("iframe")!.contentDocument!;
    const width = doc.documentElement.clientWidth;
    const lefts: number[] = [];
    for (const p of doc.querySelectorAll("#flow p")) for (const r of p.getClientRects()) if (r.right > 0 && r.left < width) lefts.push(Math.round(r.left));
    return Math.min(...lefts);
  });
  expect(cut).toBeGreaterThanOrEqual(0);
  await page.waitForTimeout(80);
  if (info.project.name === "webkit-iphone") await page.screenshot({ path: `${shots}/vault_phone_jump_flash.png` });
  if (info.project.name === "chromium") await page.screenshot({ path: `${shots}/vault_desktop_jump_flash.png` });
  expect(page.url()).not.toContain("hl=");
  await expect(page.getByTestId("reader")).not.toHaveAttribute("data-flash", /.+/, { timeout: 4000 });

  // A shared link opens straight at the passage on a cold load too.
  const id = await page.evaluate(async () => {
    const open = indexedDB.open("vellum");
    const db: IDBDatabase = await new Promise((resolve) => { open.onsuccess = () => resolve(open.result); });
    const rows: { id: string; text: string }[] = await new Promise((resolve) => { const req = db.transaction("highlights").objectStore("highlights").getAll(); req.onsuccess = () => resolve(req.result); });
    db.close();
    return rows.find((row) => row.text.startsWith("Chapter 1"))!.id;
  });
  const bookUrl = page.url();
  await page.goto(`${bookUrl}?hl=${id}`);
  await expect(page.locator(".chapter")).toHaveText("Chapter 1", { timeout: 15_000 });
  await expect.poll(() => page.evaluate(() => window.__vellumFlash?.text)).toBe("Chapter 1, passage 1");
  console.log(`VAULT ${info.project.name} searchMs=${searchMs}`);
});

test("articles: add a link, read it in the same reader, keep a passage", async ({ page }, info) => {
  await page.getByRole("button", { name: "Add link" }).click();
  const field = page.getByLabel("Article link");
  await field.fill("http://127.0.0.1:4799/missing.html");
  await page.getByTestId("link-form").getByRole("button", { name: "Open" }).click();
  await expect(page.getByTestId("link-error")).toContainText(/404|error/i);
  await field.fill("ftp://example.com/x");
  await page.getByTestId("link-form").getByRole("button", { name: "Open" }).click();
  await expect(page.getByTestId("link-error")).toContainText(/web links|link/i);

  await field.fill(ARTICLE);
  await page.getByTestId("link-form").getByRole("button", { name: "Open" }).click();
  await expect(page.getByTestId("reader")).toHaveAttribute("data-kind", "article", { timeout: 15_000 });
  await expect(page.getByTestId("page-label")).toHaveText(/Page \d+/);
  const flow = page.frameLocator("iframe").locator("#flow");
  await expect(flow).toContainText("rarest and purest form of generosity");
  await expect(flow).toContainText("The Quiet Art of Attention");
  await expect(flow).not.toContainText("Subscribe");
  await expect(flow).not.toContainText("Ten tips");
  if (info.project.name === "webkit-iphone") await page.screenshot({ path: `${shots}/vault_phone_article_reader.png` });
  if (info.project.name === "chromium") await page.screenshot({ path: `${shots}/vault_desktop_article_reader.png` });

  const phrase = "The margin is where understanding happens in place";
  await bringIntoView(page, phrase);
  await select(page, phrase);
  await page.getByTestId("chips").getByRole("button", { name: "Save to Vault" }).click();
  await expect(page.getByTestId("saved")).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "‹ Library" }).click();
  await expect(page.getByRole("button", { name: "The Quiet Art of Attention" }).first()).toBeVisible();
  await page.getByRole("button", { name: "Vault" }).click();
  const source = page.getByTestId("source");
  await expect(source).toContainText("Article");
  await expect(source).toContainText("The Quiet Art of Attention");
  await expect(source).toContainText("127.0.0.1");
  await page.getByTestId("vault-item").getByRole("button", { name: phrase }).click();
  await expect(page.getByTestId("reader")).toHaveAttribute("data-kind", "article");
  await expect.poll(() => page.evaluate(() => window.__vellumFlash?.text)).toBe(phrase);
  expect(await page.evaluate(() => window.__vellumFlash?.inView)).toBe(true);
});

test("Vault exports Logseq/Obsidian Markdown, one page per source", async ({ page }, info) => {
  test.skip(info.project.name === "webkit-iphone", "downloads are checked on desktop");
  await page.setInputFiles("input[type=file]", [`${dir}/pride.epub`, `${dir}/frank.epub`]);
  await openBook(page, "Pride and Prejudice");
  await select(page, "truth universally acknowledged");
  await page.getByTestId("chips").getByRole("button", { name: "Save to Vault" }).click();
  await page.getByLabel("Note").fill("Irony");
  await page.getByLabel("Note").press("Enter");
  await expect(page.getByTestId("saved")).toBeVisible();
  await page.getByRole("button", { name: "‹ Library" }).click();
  await openBook(page, "Frankenstein");
  await select(page, "Chapter 1, passage 2");
  await page.getByTestId("chips").getByRole("button", { name: "Save to Vault" }).click();
  await expect(page.getByTestId("saved")).toBeVisible();
  await page.getByRole("button", { name: "‹ Library" }).click();
  await page.getByRole("button", { name: "Vault" }).click();
  await expect(page.getByTestId("vault-item")).toHaveCount(2);

  const [zipDownload] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Export Markdown" }).click()]);
  expect(zipDownload.suggestedFilename()).toBe("vellum-vault.zip");
  const files = unzipSync(new Uint8Array(readFileSync(await zipDownload.path())));
  expect(Object.keys(files).sort()).toEqual(["pages/Frankenstein.md", "pages/Pride and Prejudice.md"]);
  const pride = strFromU8(files["pages/Pride and Prejudice.md"]);
  expect(pride).toMatch(/^---\ntitle: "Pride and Prejudice"\nauthor: "Jane Austen"\ntype: book/);
  expect(pride).toContain("- > truth universally acknowledged");
  expect(pride).toContain("  - Note: Irony");
  expect(pride).toMatch(/ {2}- Location: Chapter 1 · epubcfi\(\/6\/2!\/4,:\d+,:\d+\)/);
  expect(pride).toMatch(/\[Open in Vellum\]\(http:\/\/127\.0\.0\.1:4731\/read\/[\w-]+\?hl=[\w-]+\)/);

  const [one] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Export Frankenstein as Markdown" }).click()]);
  expect(one.suggestedFilename()).toBe("Frankenstein.md");
  expect(readFileSync(await one.path(), "utf8")).toContain("- > Chapter 1, passage 2");

  // The link in the export opens the passage.
  const link = /\((http:\/\/127\.0\.0\.1:4731\/read\/[^)]+)\)/.exec(pride)![1];
  await page.goto(link);
  await expect.poll(() => page.evaluate(() => window.__vellumFlash?.text)).toBe("truth universally acknowledged");
});

test("jump-back lands inside a long chapter's later window, and pages turn across windows", async ({ page }, info) => {
  test.setTimeout(120_000);
  await page.setInputFiles("input[type=file]", [`${dir}/emma.epub`]);
  await openBook(page, "Emma");
  const target = "Chapter 1, passage 118.";
  await bringIntoView(page, target); // turns through several layout windows
  await select(page, target);
  await page.getByTestId("chips").getByRole("button", { name: "Save to Vault" }).click();
  await expect(page.getByTestId("saved")).toBeVisible();
  const keptPage = (await page.getByTestId("page-label").textContent())!;
  // Back across a window boundary.
  await page.keyboard.press("Escape");
  for (let i = 0; i < 40; i++) await page.keyboard.press("ArrowLeft");
  await expect(page.locator(".chapter")).toHaveText("Chapter 1");
  await expect(page.frameLocator("iframe").locator("#flow")).not.toContainText("passage 118.");

  await page.goto("/");
  await page.getByRole("button", { name: "Vault" }).click();
  await page.getByTestId("vault-item").getByRole("button", { name: target }).click();
  await expect(page.locator(".chapter")).toHaveText("Chapter 1", { timeout: 15_000 });
  await expect.poll(() => page.evaluate(() => window.__vellumFlash?.text)).toBe(target);
  expect(await page.evaluate(() => window.__vellumFlash?.inView)).toBe(true);
  await expect(page.getByTestId("page-label")).toHaveText(keptPage);
  // Reopening from the library resumes at the same place.
  await page.getByRole("button", { name: "‹ Library" }).click();
  await openBook(page, "Emma");
  await expect(page.frameLocator("iframe").locator("#flow")).toContainText("passage 118.");
  console.log(`LONG ${info.project.name} page=${keptPage}`);
});

/** Select a few words on the first or last full line of the page. */
async function selectLine(page: Page, where: "top" | "bottom") {
  return page.evaluate((where) => {
    const doc = document.querySelector("iframe")!.contentDocument!;
    const width = doc.documentElement.clientWidth;
    const lines: { top: number; bottom: number; node: Text; at: number }[] = [];
    const walker = doc.createTreeWalker(doc.getElementById("flow")!, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      for (let at = 0; at + 24 < node.data.length; at += 12) {
        if (!/\s/.test(node.data[at - 1] || " ")) continue;
        const range = doc.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + 20);
        const rects = [...range.getClientRects()];
        if (rects.length !== 1) continue;
        const rect = rects[0];
        if (rect.left < 4 || rect.right > width - 4 || rect.height < 4) continue;
        lines.push({ top: rect.top, bottom: rect.bottom, node, at });
      }
    }
    lines.sort((a, b) => a.top - b.top);
    const pick = where === "top" ? lines[0] : lines[lines.length - 1];
    const range = doc.createRange();
    range.setStart(pick.node, pick.at);
    range.setEnd(pick.node, pick.at + 20);
    const selection = doc.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    doc.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    return range.toString();
  }, where);
}

test("the answer popover sits beside the selection: below on phones, never over the text or the reader bar", async ({ page }, info) => {
  await mockAi(page);
  await page.setInputFiles("input[type=file]", [`${dir}/pride.epub`]);
  await openBook(page, "Pride and Prejudice");
  await goToChapter(page, "Chapter 2");
  await page.keyboard.press("ArrowRight");
  const phone = info.project.name === "webkit-iphone";
  for (const where of ["top", "bottom"] as const) {
    const text = await selectLine(page, where);
    const pop = page.getByTestId("chips");
    await expect(pop).toBeVisible();
    await pop.getByRole("button", { name: /Explain simply|Meaning/ }).first().click();
    await expect(page.getByTestId("answer")).toContainText("Austen opens");
    await page.waitForTimeout(250);
    const sel = await selectionRect(page);
    const box = (await pop.boundingBox())!;
    const bar = (await page.locator(".reader-bar").boundingBox())!;
    const below = box.y >= sel.bottom - 1;
    const above = box.y + box.height <= sel.top + 1;
    expect(below || above, `popover overlaps "${text}"`).toBe(true);
    expect(box.y).toBeGreaterThanOrEqual(bar.y + bar.height);
    expect(box.y + box.height).toBeLessThanOrEqual((page.viewportSize()?.height || 9999) + 1);
    if (phone && where === "top") expect(below).toBe(true);
    if (phone) await page.screenshot({ path: `${shots}/vault_phone_popover_${where}.png` });
    await page.keyboard.press("Escape");
    await expect(pop).toHaveCount(0);
  }
});
