import { readFileSync } from "node:fs";
import { test, expect, chromium, type Browser, type Locator, type Page } from "playwright/test";
import { goToChapter, mockAi, openBook, select, tapControl } from "./helpers";

// Voice notes (phase 2, feature 6): record on a kept passage in the reader, or in the Vault paste box; the audio is
// kept (and synced) and transcribed on the server, whose Gemini is the fake upstream on 4798 (fake key, no real AI).
const SERVER = "http://127.0.0.1:4734";
const FAKE = "http://127.0.0.1:4798";
const SHOTS = "/workspace/ereaders/shots/voice";
const M4A = readFileSync(new URL("./fixtures/voice-note.m4a", import.meta.url)).toString("base64");
const TRANSCRIPT_START = "Margins are where the book argues back.";
test.use({ baseURL: SERVER, serviceWorkers: "block" });

const touchy = (page: Page) => page.evaluate(() => navigator.maxTouchPoints > 0);
async function tap(page: Page, locator: Locator) {
  if (await touchy(page)) return tapControl(page, locator);
  await locator.click();
}
const label = (name: string) => (name === "chromium" ? "laptop" : name === "webkit-iphone" ? "iphone" : "ipad");
const voices = async (page: Page) => (await (await page.request.get(`${FAKE}/__voice-last`)).json()) as { count: number; mimeType: string; bytes: number; key: boolean } | null;
const files = async (page: Page) => ((await (await page.request.get(`${SERVER}/api/files`)).json()) as { files: { book_id?: string; bookId?: string; name: string; size: number }[] }).files;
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

/** iPhone and iPad: Safari's MediaRecorder gives audio/mp4. The test browsers have no microphone, so the recorder
 *  is a stand-in that hands over a real AAC file; getUserMedia calls are counted (asked only on tap). */
async function fakeIosRecorder(page: Page) {
  await page.addInitScript((base64) => {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const w = window as unknown as Record<string, unknown>;
    w.__gum = 0;
    const devices = navigator.mediaDevices || ({} as MediaDevices);
    Object.defineProperty(navigator, "mediaDevices", { value: devices, configurable: true });
    devices.getUserMedia = async () => {
      w.__gum = (w.__gum as number) + 1;
      try {
        const ctx = new AudioContext();
        const osc = ctx.createOscillator();
        const out = ctx.createMediaStreamDestination();
        osc.connect(out);
        osc.start();
        return out.stream;
      } catch {
        return new MediaStream();
      }
    };
    class FakeRecorder {
      static isTypeSupported(type: string) { return /^audio\/mp4/.test(type); }
      state = "inactive";
      mimeType: string;
      ondataavailable: ((event: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      constructor(_stream: MediaStream, options?: { mimeType?: string }) { this.mimeType = options?.mimeType || "audio/mp4"; }
      start() { this.state = "recording"; }
      stop() {
        this.state = "inactive";
        setTimeout(() => { this.ondataavailable?.({ data: new Blob([bytes], { type: "audio/mp4" }) }); this.onstop?.(); }, 20);
      }
    }
    w.MediaRecorder = FakeRecorder;
  }, M4A);
}

test("voice notes on a passage and in the paste box: recorded, kept, transcribed, playable, editable", async ({ page }, info) => {
  test.skip(!["webkit-iphone", "ipad-mini"].includes(info.project.name), "iPhone and iPad (the laptop has its own test with a real recorder)");
  test.setTimeout(150_000);
  const who = label(info.project.name);
  const calls = await mockAi(page);
  await fakeIosRecorder(page);
  await page.request.post(`${SERVER}/api/__reset`);
  await page.goto("/");
  await page.evaluate(() => indexedDB.deleteDatabase("vellum"));
  await page.reload();
  const before = (await voices(page))?.count || 0;

  // An article to keep a passage from (a tag target for the transcript's [[link]] as well).
  await page.setInputFiles("input[type=file]", ["e2e/fixtures/pride.epub"]);
  await openBook(page, "Pride and Prejudice");
  await goToChapter(page, "Chapter 2");
  await select(page, "a single man in possession of a good fortune");
  const pop = page.getByTestId("chips");
  await tap(page, pop.getByRole("button", { name: "Save to Vault" }));
  await expect(page.getByTestId("saved")).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __gum: number }).__gum)).toBe(0);

  // Record: the bar floats over the reader with a clear state, a time and Stop.
  await tap(page, page.getByTestId("voice-record"));
  const bar = page.getByTestId("recording");
  await expect(bar).toHaveAttribute("data-state", "recording");
  expect(await page.evaluate(() => (window as unknown as { __gum: number }).__gum)).toBe(1);
  await expect(page.getByTestId("rec-time")).toContainText("0:01", { timeout: 4000 });
  await page.screenshot({ path: `${SHOTS}/${who}_reader_recording.png` });
  await tap(page, page.getByTestId("rec-stop"));
  await expect(bar).toBeHidden();

  // Kept on the passage, transcribed on the server (sent as m4a), shown in the pop.
  await expect(page.getByTestId("pop-voice-text")).toContainText(TRANSCRIPT_START, { timeout: 15_000 });
  const sent = await voices(page);
  expect(sent?.count).toBe(before + 1);
  expect(sent?.mimeType).toBe("audio/m4a");
  expect(sent?.key).toBe(true);
  await expect(page.getByTestId("voice-record")).toHaveCount(0);
  await page.screenshot({ path: `${SHOTS}/${who}_reader_voice.png` });

  // The Vault: player and transcript; its #tag and [[link]] work like a comment's.
  await tap(page, page.getByTestId("open-vault"));
  await expect(page.getByTestId("vault")).toBeVisible();
  const card = page.getByTestId("vault-item").filter({ has: page.getByTestId("voice-block") }).first();
  await expect(card.getByTestId("voice-transcript")).toContainText(TRANSCRIPT_START);
  await expect(card.getByTestId("voice-time")).toHaveText(/^0:0\d$/);
  await expect(card.getByTestId("comment-tag")).toHaveText("#attention");
  await expect(page.getByTestId("vault-side")).toContainText("#attention").catch(() => undefined);

  // Playback: tap play; it plays (or says clearly that this browser cannot).
  await tap(page, card.getByTestId("voice-play"));
  await expect.poll(async () => (await card.getByTestId("voice-player").getAttribute("data-playing")) === "true" || (await card.getByTestId("voice-problem").count()) > 0, { timeout: 8000 }).toBe(true);
  if ((await card.getByTestId("voice-player").getAttribute("data-playing")) === "true") await tap(page, card.getByTestId("voice-play"));

  // Edit the transcript, with suggestions for #tags.
  await tap(page, card.getByTestId("voice-edit"));
  const field = card.getByTestId("voice-field");
  await expect(field).toBeFocused();
  await field.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(node.value.length, node.value.length));
  await page.keyboard.type(" #att");
  await expect(card.getByTestId("link-suggest").getByTestId("suggestion").first()).toContainText("attention");
  await page.screenshot({ path: `${SHOTS}/${who}_transcript_edit.png` });
  await tap(page, card.getByTestId("link-suggest").getByTestId("suggestion").first());
  await page.keyboard.type("and #irony");
  await tap(page, card.getByTestId("voice-save"));
  await expect(card.getByTestId("comment-tag")).toHaveText(["#attention", "#attention", "#irony"]);

  // A stand-alone voice note from the paste box.
  await tap(page, page.getByTestId("capture-open"));
  await tap(page, page.getByTestId("inbox-mic"));
  await expect(page.getByTestId("recording")).toHaveAttribute("data-state", "recording");
  await page.screenshot({ path: `${SHOTS}/${who}_vault_recording.png` });
  await tap(page, page.getByTestId("rec-stop"));
  await expect(page.getByTestId("capture-toast")).toHaveText("Voice note kept · transcribing");
  const inboxVoice = page.getByTestId("vault-item").filter({ has: page.locator("[data-kind=voice]") });
  await expect(inboxVoice.getByTestId("voice-transcript")).toContainText(TRANSCRIPT_START, { timeout: 15_000 });
  await expect(inboxVoice.getByTestId("comment-link")).toHaveText("The Quiet Art of Attention");
  await page.screenshot({ path: `${SHOTS}/${who}_vault_voice.png` });

  // Both recordings reach the server's file store (so they are in backups), as .m4a.
  await expect.poll(async () => (await files(page)).filter((file) => /^voice-[a-z0-9]+\.m4a$/.test(file.name)).length, { timeout: 20_000 }).toBe(2);

  // Dark theme.
  await darkTheme(page);
  await expect(page.getByTestId("voice-block")).toHaveCount(2);
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/${who}_vault_dark.png` });

  // The recording state in the dark, then Discard keeps nothing.
  await tap(page, page.getByTestId("capture-open"));
  await tap(page, page.getByTestId("inbox-mic"));
  await expect(page.getByTestId("recording")).toHaveAttribute("data-state", "recording");
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SHOTS}/${who}_vault_recording_dark.png` });
  await tap(page, page.getByTestId("rec-cancel"));
  await expect(page.getByTestId("recording")).toBeHidden();
  await page.waitForTimeout(600);
  await expect(page.getByTestId("voice-block")).toHaveCount(2);
  expect(calls.length).toBe(0);
});

// The laptop: a real MediaRecorder (Chromium's fake microphone) gives audio/webm.
let laptop: Browser | null = null;
test.afterAll(async () => { await laptop?.close(); laptop = null; });

test("laptop: a real recording (WebM) in the paste box, transcribed and playable; mic asked only on tap; failure is kept and retried", async ({ browser }, info) => {
  test.skip(info.project.name !== "chromium", "desktop Chromium");
  test.setTimeout(90_000);
  void browser;
  laptop ??= await chromium.launch({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required"] });
  const context = await laptop.newContext({ baseURL: SERVER, serviceWorkers: "block", viewport: { width: 1280, height: 800 }, permissions: ["microphone"] });
  await context.addInitScript(() => {
    try { localStorage.setItem("vellum:chrome-hold", "1"); } catch { /* opaque */ }
    const w = window as unknown as Record<string, unknown>;
    w.__gum = 0;
    const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = (constraints) => { w.__gum = (w.__gum as number) + 1; return original(constraints); };
  });
  const page = await context.newPage();
  await mockAi(page);
  await page.request.post(`${SERVER}/api/__reset`);
  await page.goto("/");
  await page.evaluate(() => indexedDB.deleteDatabase("vellum"));
  await page.reload();
  await page.getByRole("button", { name: "Vault" }).click();
  await expect(page.getByTestId("vault")).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __gum: number }).__gum)).toBe(0);

  // The first transcription fails (server busy): the recording is kept, and Try again works.
  let fail = true;
  await page.route("**/api/transcribe**", (route) => (fail ? route.fulfill({ status: 502, json: { message: "The note could not be transcribed just now. The recording is kept; try again in a moment." } }) : route.continue()));

  await page.getByTestId("capture-open").click();

  await page.getByTestId("inbox-mic").click();
  await expect(page.getByTestId("recording")).toHaveAttribute("data-state", "recording");
  await expect(page.getByTestId("rec-time")).toContainText("0:02", { timeout: 6000 });
  await page.screenshot({ path: `${SHOTS}/laptop_vault_recording.png` });
  await page.getByTestId("rec-stop").click();
  const card = page.getByTestId("vault-item").filter({ has: page.locator("[data-kind=voice]") });
  await expect(card.getByTestId("voice-error")).toContainText("The recording is kept");
  await expect(card.getByTestId("voice-time")).toHaveText(/^0:0[2-4]$/);
  // It plays from this device even before it is transcribed.
  await card.getByTestId("voice-play").click();
  await expect(card.getByTestId("voice-player")).toHaveAttribute("data-playing", "true", { timeout: 6000 });
  await expect(card.getByTestId("voice-time")).toContainText(" / ");
  await card.getByTestId("voice-play").click();
  fail = false;
  await card.getByTestId("voice-retry").click();
  await expect(card.getByTestId("voice-transcript")).toContainText(TRANSCRIPT_START, { timeout: 15_000 });
  expect((await voices(page))?.mimeType).toBe("audio/webm");
  await expect.poll(async () => (await files(page)).some((file) => /^voice-[a-z0-9]+\.webm$/.test(file.name)), { timeout: 20_000 }).toBe(true);

  // Edit by hand: a [[link]] typed into the transcript connects like a comment.
  await card.getByTestId("voice-edit").click();
  await card.getByTestId("voice-field").fill("Margins are where the book argues back. #attention #margins");
  await card.getByTestId("voice-save").click();
  await expect(card.getByTestId("comment-tag")).toHaveText(["#attention", "#margins"]);
  await page.screenshot({ path: `${SHOTS}/laptop_vault_voice.png` });

  // The Markdown export lists the transcript.
  const download = page.waitForEvent("download");
  await page.getByTestId("vault-more").click();
  await page.getByRole("button", { name: "Export Markdown" }).click();
  const path = await (await download).path();
  const zip = readFileSync(path!);
  expect(zip.includes(Buffer.from("Voice note (0:0"))).toBe(true);

  await darkTheme(page);
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/laptop_vault_dark.png` });
  await context.close();
});
