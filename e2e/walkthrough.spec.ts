import { readFileSync } from "node:fs";
import { test, expect, devices, chromium, type Browser, type Locator, type Page } from "playwright/test";
import { mockAi, openBook, tapControl } from "./helpers";

// A clean walkthrough of the phase 2 features for Rohit: light mode, a real book, realistic notes, no keys visible.
// Not part of the suite: run with WALKTHROUGH=1 (the durable server on 4734, fake Gemini on 4798, no real AI).
const SERVER = "http://127.0.0.1:4734";
const FAKE = "http://127.0.0.1:4798";
const OUT = "/workspace/ereaders/shots/walkthrough";
const BOOK = "e2e/fixtures/pg1342.epub";
const ARTICLE = "http://127.0.0.1:4799/article.html";
const M4A = readFileSync(new URL("./fixtures/voice-note.m4a", import.meta.url)).toString("base64");
const PHOTO = readFileSync(new URL("./fixtures/shared-page.png", import.meta.url));
test.use({ baseURL: SERVER, serviceWorkers: "block" });
test.skip(!process.env.WALKTHROUGH, "screenshots for the report: WALKTHROUGH=1");

const LAPTOP = { viewport: { width: 1280, height: 800 }, userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15" };
let desktop: Browser | null = null;
test.afterAll(async () => { await desktop?.close(); desktop = null; });

const tap = (page: Page, locator: Locator) => tapControl(page, locator);
async function synced(page: Page) {
  await expect(page.getByTestId("sync-status").first()).toHaveAttribute("data-state", "synced", { timeout: 20_000 });
  await expect(page.getByTestId("sync-status").first()).toHaveAttribute("data-pending", "0", { timeout: 20_000 });
}
async function shot(page: Page, name: string, options: { mask?: Locator[] } = {}) {
  await expect(page.getByTestId("toast")).toHaveCount(0, { timeout: 10_000 });
  await expect(page.getByTestId("vault-notice")).toHaveCount(0, { timeout: 15_000 });
  if (await page.getByTestId("sync-status").count()) await expect(page.getByTestId("sync-status").first()).toHaveAttribute("data-pending", "0", { timeout: 10_000 }).catch(() => {});
  await page.waitForTimeout(450);
  await page.screenshot({ path: `${OUT}/${name}.png`, mask: options.mask, maskColor: "#e9dfcf" });
}
async function chapter(page: Page, name: RegExp, touch = true) {
  const contents = page.getByRole("button", { name: "Contents" });
  if (touch) await tap(page, contents); else await contents.click();
  const entry = page.getByTestId("toc").getByRole("button", { name }).first();
  if (touch) await tap(page, entry); else await entry.click();
  await expect(page.getByTestId("page-label")).toHaveText(/Page \d+/);
  await page.waitForTimeout(400);
}
/** Turn to the page with these words (line breaks in the book are allowed), then select them like a long press would. */
async function selectWords(page: Page, words: string) {
  const pattern = words.split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
  for (let i = 0; i < 80; i++) {
    const where = await page.evaluate((source) => {
      const doc = document.querySelector("iframe")!.contentDocument!;
      const re = new RegExp(source);
      const walker = doc.createTreeWalker(doc.getElementById("flow")!, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
        const match = re.exec(node.data);
        if (!match) continue;
        const range = doc.createRange();
        range.setStart(node, match.index);
        range.setEnd(node, match.index + match[0].length);
        const rect = [...range.getClientRects()].find((r) => r.width > 1)!;
        const mid = rect.left + rect.width / 2;
        if (mid < 0) return -1;
        if (mid > doc.documentElement.clientWidth) return 1;
        doc.getSelection()!.removeAllRanges();
        doc.getSelection()!.addRange(range);
        doc.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
        return 0;
      }
      return 1;
    }, pattern);
    if (where === 0) return;
    await page.keyboard.press(where < 0 ? "ArrowLeft" : "ArrowRight");
    await page.waitForTimeout(120);
  }
  throw new Error(`could not find "${words}"`);
}
async function keep(page: Page, words: string) {
  await selectWords(page, words);
  const save = page.getByTestId("chips").getByRole("button", { name: "Save to Vault" });
  await expect(save).toBeVisible();
  await page.waitForTimeout(600); // the pop settles where it will stay
  await tap(page, save);
  await expect(page.getByTestId("saved")).toBeVisible();
}
async function fakeIosRecorder(page: Page) {
  await page.addInitScript((base64) => {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const w = window as unknown as Record<string, unknown>;
    const devices = navigator.mediaDevices || ({} as MediaDevices);
    Object.defineProperty(navigator, "mediaDevices", { value: devices, configurable: true });
    devices.getUserMedia = async () => {
      try {
        const ctx = new AudioContext();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        gain.gain.value = 0.6;
        const out = ctx.createMediaStreamDestination();
        osc.connect(gain).connect(out);
        osc.start();
        return out.stream;
      } catch { return new MediaStream(); }
    };
    class FakeRecorder {
      static isTypeSupported(type: string) { return /^audio\/mp4/.test(type); }
      state = "inactive";
      mimeType: string;
      ondataavailable: ((event: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      constructor(_stream: MediaStream, options?: { mimeType?: string }) { this.mimeType = options?.mimeType || "audio/mp4"; }
      start() { this.state = "recording"; }
      stop() { this.state = "inactive"; setTimeout(() => { this.ondataavailable?.({ data: new Blob([bytes], { type: "audio/mp4" }) }); this.onstop?.(); }, 20); }
    }
    w.MediaRecorder = FakeRecorder;
  }, M4A);
}
/** The Vault scrolls inside its own box; bring a card just below the sticky search bar (or back to the top). */
async function reveal(locator: Locator) {
  await locator.evaluate((el) => {
    // Cards above the one on show would peek out around the sticky bar; keep the frame clean.
    for (const card of document.querySelectorAll<HTMLElement>("[data-testid=vault-item]")) {
      if (card !== el && card.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) card.style.visibility = "hidden";
    }
    let scroller: HTMLElement | null = el.parentElement;
    while (scroller && !(/(auto|scroll)/.test(getComputedStyle(scroller).overflowY) && scroller.scrollHeight > scroller.clientHeight)) scroller = scroller.parentElement;
    const box = scroller || (document.scrollingElement as HTMLElement);
    const bar = document.querySelector(".vault-search") as HTMLElement | null;
    const top = (scroller ? scroller.getBoundingClientRect().top : 0) + (bar?.offsetHeight || 0) + 6;
    box.scrollTop += el.getBoundingClientRect().top - top;
  });
}
async function toTop(page: Page) {
  await page.evaluate(() => {
    for (const node of document.querySelectorAll<HTMLElement>("*")) if (node.scrollTop > 0) node.scrollTop = 0;
    window.scrollTo(0, 0);
  });
  await page.waitForTimeout(200);
}
async function paste(field: Locator, text: string) {
  await field.evaluate((node) => node.dispatchEvent(new Event("paste", { bubbles: true })));
  await field.fill(text);
}

test("walkthrough on iPhone: features 1–6", async ({ browser }, info) => {
  test.skip(info.project.name !== "webkit-iphone", "iPhone");
  test.setTimeout(300_000);
  await (await browser.newContext()).request.post(`${SERVER}/api/__reset`);
  await (await browser.newContext()).request.post(`${FAKE}/__voice-text`, { data: "Charlotte isn't cynical, she's honest about how few choices she has. #marriage\n\nSet this against the famous first line: the \"truth\" is really Mrs Bennet's." });

  // The Mac: the book is added there and read to Chapter I.
  desktop = await chromium.launch();
  const mac = await (await desktop.newContext({ ...LAPTOP, baseURL: SERVER, serviceWorkers: "block" })).newPage();
  await mockAi(mac);
  await mac.goto("/");
  await mac.setInputFiles("input[type=file]", [BOOK]);
  await openBook(mac, "Pride and Prejudice");
  await chapter(mac, /^Chapter I\.$/i, false);
  await synced(mac);

  // The iPhone.
  const context = await browser.newContext({ ...devices["iPhone 14"], baseURL: SERVER, serviceWorkers: "block" });
  await context.addInitScript(() => { try { localStorage.setItem("vellum:chrome-hold", "1"); } catch { /* opaque */ } });
  const page = await context.newPage();
  await mockAi(page);
  await fakeIosRecorder(page);
  await page.goto("/");
  await expect(page.getByTestId("cover-card")).toHaveCount(1, { timeout: 30_000 });
  await synced(page);
  await tap(page, page.getByRole("button", { name: "Pride and Prejudice" }).first());
  await expect(page.getByTestId("page-label")).toHaveText(/Page \d+/, { timeout: 30_000 });
  await chapter(page, /^Chapter I\.$/i);

  // A first passage, with a comment and tags.
  await keep(page, "a single man in possession of a good fortune must be in want of a wife.");
  await tap(page, page.getByTestId("comment"));
  await page.waitForTimeout(400);
  await page.keyboard.type("The irony starts in the very first line. #irony #marriage");
  await tap(page, page.getByTestId("note-done"));
  await expect(page.getByTestId("chips")).toHaveCount(0);
  await synced(page);

  // 1 · The Mac reads on to Chapter VI; the iPhone is offered that place, not forced.
  await chapter(mac, /^CHAPTER VI\.$/i, false);
  await mac.keyboard.press("ArrowRight");
  await mac.waitForTimeout(500);
  await synced(mac);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const card = page.getByTestId("resume");
  await expect(card).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("toast")).toHaveCount(0, { timeout: 10_000 });
  await expect(card).toContainText(/on Mac\?/);
  await shot(page, "1-progress-sync_iphone_continue-from-mac");
  await tap(page, card.getByTestId("resume-go"));
  await expect(card).toHaveCount(0);
  await page.waitForTimeout(800);

  // 6 · A voice note on the same passage: tap the mic, speak, stop. Kept and transcribed.
  await keep(page, "Happiness in marriage is entirely a matter of chance.");
  await expect(page.getByTestId("voice-record")).toBeVisible();
  await tap(page, page.getByTestId("voice-record"));
  await expect(page.getByTestId("recording")).toHaveAttribute("data-state", "recording");
  await expect(page.getByTestId("rec-time")).toContainText("0:03", { timeout: 6000 });
  await shot(page, "6-voice-notes_iphone_recording-on-a-passage");
  await tap(page, page.getByTestId("rec-stop"));
  await expect(page.getByTestId("pop-voice-text")).toContainText("Charlotte isn't cynical", { timeout: 15_000 });
  await synced(page);

  // 2 · #tags and [[links]] are suggested while writing a comment.
  await tap(page, page.getByTestId("comment"));
  await page.waitForTimeout(400);
  await page.keyboard.type("Charlotte's realism, the opposite of Mrs Bennet's schemes. #marr");
  const list = page.getByTestId("link-suggest");
  await expect(list.getByTestId("suggestion").first()).toContainText("marriage");
  await tap(page, list.getByTestId("suggestion").first());
  await page.keyboard.type("Compare [[single man");
  await expect(list.locator("[data-kind=card]").first()).toBeVisible();
  await shot(page, "2-tags-links_iphone_suggestions-while-writing");
  await tap(page, list.locator("[data-kind=card]").first());
  await tap(page, page.getByTestId("note-done"));
  await expect(page.getByTestId("chips")).toHaveCount(0);

  // The Vault: tags, links and "Connected to"; the voice note plays, its transcript is searchable and editable.
  await tap(page, page.getByRole("button", { name: "Library", exact: true }));
  await tap(page, page.getByRole("button", { name: "Vault" }));
  await expect(page.getByTestId("vault")).toBeVisible();
  const truth = page.getByTestId("vault-item").filter({ hasText: "The irony starts" });
  await expect(truth.getByTestId("connected")).toBeVisible();
  await reveal(truth);
  await shot(page, "2-tags-links_iphone_vault-connected-to");
  const charlotte = page.getByTestId("vault-item").filter({ hasText: "Charlotte's realism" });
  await expect(charlotte.getByTestId("voice-transcript")).toContainText("Charlotte isn't cynical");
  await reveal(charlotte);
  await shot(page, "6-voice-notes_iphone_vault-player-and-transcript");

  // 3 · The paste box: a quote with who said it, an idea, and a link kept as an article.
  await toTop(page);
  const field = page.getByTestId("inbox-field");
  await tap(page, page.getByTestId("capture-open"));
  await tap(page, page.getByTestId("inbox-open"));
  await paste(field, "“Attention is the rarest and purest form of generosity.” — Simone Weil");
  await expect(page.getByTestId("inbox-by")).toHaveText("— Simone Weil");
  await shot(page, "3-paste-inbox_iphone_quote-with-author-split-out");
  // One field: the thought goes right below the quote.
  await field.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Why close reading feels like kindness #attention");
  await tap(page, page.getByTestId("inbox-add"));
  await expect(page.getByTestId("capture-toast")).toHaveText("Quote kept");
  await tap(page, page.getByTestId("capture-open"));
  await tap(page, page.getByTestId("inbox-open"));
  await page.keyboard.type("Read Persuasion next: Austen on second chances");
  await tap(page, page.getByTestId("inbox-add"));
  await expect(page.getByTestId("capture-toast")).toHaveText("Idea kept");
  await tap(page, page.getByTestId("capture-open"));
  await tap(page, page.getByTestId("inbox-open"));
  await paste(field, ARTICLE);
  await expect(page.getByTestId("inbox-link-title")).toHaveText("The Quiet Art of Attention", { timeout: 15_000 });
  await tap(page, page.getByTestId("inbox-article"));
  await expect(page.getByTestId("capture-toast")).toHaveText("Saved as an article and kept", { timeout: 20_000 });
  await page.waitForTimeout(800);
  await reveal(page.getByTestId("source").filter({ hasText: "Pasted, shared and jotted" }));
  await shot(page, "3-paste-inbox_iphone_inbox-cards");

  // 5 · A page photo becomes a quote card with its source; the photo is kept.
  await toTop(page);
  const chooser = page.waitForEvent("filechooser");
  await tap(page, page.getByTestId("capture-open"));
  await tap(page, page.getByTestId("inbox-photo"));
  await (await chooser).setFiles({ name: "IMG_2041.png", mimeType: "image/png", buffer: PHOTO });
  await expect(page.getByTestId("inbox-photo-preview")).toBeVisible();
  await tap(page, page.getByTestId("inbox-photo-read"));
  const sheet = page.getByTestId("scan-sheet");
  await expect(sheet.getByTestId("scan-para")).toHaveCount(3, { timeout: 15_000 });
  await shot(page, "5-photo-to-quote_iphone_pick-the-passage");
  await tap(page, sheet.getByTestId("scan-para").nth(2));
  await tap(page, sheet.getByTestId("scan-save"));
  await expect(sheet).toBeHidden();
  const quote = page.getByTestId("vault-item").filter({ has: page.locator(".quote-photo") });
  await expect.poll(() => quote.locator(".quote-photo img").evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(900);
  await reveal(quote);
  await shot(page, "5-photo-to-quote_iphone_quote-card");

  // 4 · The iPhone Shortcut page: a revocable capture key for this phone (the key itself is masked).
  await toTop(page);
  await tap(page, page.getByTestId("vault-more"));
  await tap(page, page.getByTestId("vault-shortcut"));
  await expect(page.getByTestId("shortcut-page")).toBeVisible();
  await tap(page, page.getByTestId("sc-label"));
  await page.getByTestId("sc-label").fill("Rohit's iPhone");
  await tap(page, page.getByTestId("sc-make"));
  const token = page.getByTestId("sc-token");
  await expect(token).toBeVisible();
  await shot(page, "4-iphone-shortcut_iphone_capture-key", { mask: [token] });

  await page.request.post(`${FAKE}/__voice-text`, { data: "" });
  await context.close();
});

test("walkthrough on iPad: feature 7, the Pencil on a diagram", async ({ page }, info) => {
  test.skip(info.project.name !== "ipad-mini", "iPad");
  test.setTimeout(120_000);
  await mockAi(page);
  await page.request.post(`${SERVER}/api/__reset`);
  await page.goto("/");
  await page.evaluate(() => { indexedDB.deleteDatabase("vellum"); localStorage.removeItem("vellum:pen-seen"); localStorage.setItem("vellum:chrome-hold", "1"); });
  await page.reload();
  await page.setInputFiles("input[type=file]", ["e2e/fixtures/systems-sketches.epub"]);
  await openBook(page, "Systems Sketches");
  const fig = await page.evaluate(() => {
    const frame = document.querySelector("iframe") as HTMLIFrameElement;
    const img = frame.contentDocument!.querySelector("img[data-fig]") as HTMLImageElement;
    const box = frame.getBoundingClientRect();
    const r = img.getBoundingClientRect();
    return { x: box.left + r.left + r.width / 2, y: box.top + r.top + r.height / 2 };
  });
  // The Pencil touches the figure: it opens full screen.
  await page.evaluate(({ x, y }) => {
    const frame = document.querySelector("iframe") as HTMLIFrameElement;
    const box = frame.getBoundingClientRect();
    const target = frame.contentDocument!.elementFromPoint(x - box.left, y - box.top)!;
    for (const kind of ["pointerdown", "pointerup"]) target.dispatchEvent(new (frame.contentWindow as unknown as typeof window).PointerEvent(kind, { bubbles: true, cancelable: true, pointerId: 31, pointerType: "pen", isPrimary: true, clientX: x - box.left, clientY: y - box.top, pressure: 0.6, buttons: kind === "pointerdown" ? 1 : 0 }));
  }, fig);
  await expect(page.getByTestId("figure-viewer")).toBeVisible();
  const draw = (lines: [number, number][][], colour?: string) => page.evaluate(({ lines }) => {
    const stage = document.querySelector("[data-testid=figure-stage]")!;
    const paper = document.querySelector("[data-testid=figure-ink]")!.getBoundingClientRect();
    let id = 200 + Math.floor(Math.random() * 1000);
    for (const line of lines) {
      id++;
      const at = (i: number) => ({ clientX: paper.left + line[i][0] * paper.width, clientY: paper.top + line[i][1] * paper.height });
      const fire = (kind: string, i: number) => stage.dispatchEvent(new PointerEvent(kind, { bubbles: true, cancelable: true, pointerId: id, pointerType: "pen", isPrimary: true, buttons: kind === "pointerup" ? 0 : 1, pressure: 0.45 + 0.25 * Math.sin(i / 4), ...at(i) }));
      fire("pointerdown", 0);
      for (let i = 1; i < line.length; i++) fire("pointermove", i);
      fire("pointerup", line.length - 1);
    }
  }, { lines, colour });
  const ring = (cx: number, cy: number, rx: number, ry: number): [number, number][] => Array.from({ length: 44 }, (_, i) => [cx + rx * Math.cos((i / 40) * Math.PI * 2 - 2.6), cy + ry * Math.sin((i / 40) * Math.PI * 2 - 2.6) + (i % 7 === 0 ? 0.003 : 0)]);
  const line = (x1: number, y1: number, x2: number, y2: number, steps = 16): [number, number][] => Array.from({ length: steps + 1 }, (_, i) => [x1 + ((x2 - x1) * i) / steps, y1 + ((y2 - y1) * i) / steps + Math.sin(i / 2) * 0.003]);
  // Ring the stock and point at it.
  await draw([ring(0.517, 0.535, 0.17, 0.25), line(0.36, 0.9, 0.44, 0.77, 12), line(0.44, 0.77, 0.43, 0.82, 4), line(0.44, 0.77, 0.395, 0.785, 4)]);
  // Marker over the faucet; a red note under the drain.
  await tapControl(page, page.getByTestId("figure-marker"));
  await draw([line(0.205, 0.34, 0.295, 0.34, 10)]);
  await tapControl(page, page.getByTestId("figure-colour-red"));
  await draw([line(0.8, 0.5, 0.86, 0.6, 8), line(0.86, 0.6, 0.93, 0.48, 8)]);
  await expect(page.getByTestId("figure-ink")).toHaveAttribute("data-strokes", "7");
  await shot(page, "7-pencil-drawing_ipad_drawing-on-a-diagram");
  await tapControl(page, page.getByTestId("figure-done"));
  await expect(page.getByTestId("figure-viewer")).toBeHidden();
  await expect.poll(() => page.evaluate(() => ((document.querySelector("iframe") as HTMLIFrameElement).contentDocument!.querySelector("img[data-fig]") as HTMLImageElement).dataset.inked)).toBe("1");
  await shot(page, "7-pencil-drawing_ipad_ink-on-the-page");
});
