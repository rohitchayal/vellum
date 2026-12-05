import { test, expect, devices, type Browser, type Locator, type Page } from "playwright/test";
import { mkdirSync } from "node:fs";
import { mockAi, tapControl as realTap } from "./helpers";

/**
 * Rohit deleted a note in the Vault by accident and there was no undo (t116u). Every delete now shows an Undo for a few
 * seconds, goes to a Bin for 30 days (synced), and a cleared comment is kept as a recoverable version.
 */
const SHOTS = "/workspace/ereaders/shots/bin";
mkdirSync(SHOTS, { recursive: true });
test.use({ serviceWorkers: "block" });

const touchy = (page: Page) => page.evaluate(() => navigator.maxTouchPoints > 0);
async function tap(page: Page, locator: Locator) {
  if (await touchy(page)) return realTap(page, locator);
  await locator.click();
}
const label = (name: string) => (name === "chromium" ? "laptop" : name === "webkit-iphone" ? "iphone" : "ipad");
const COVERED = ["chromium", "webkit-iphone", "ipad-mini"];

async function fresh(page: Page) {
  await mockAi(page);
  await page.goto("/");
  await page.evaluate(() => indexedDB.deleteDatabase("vellum"));
  await page.reload();
  await tap(page, page.getByRole("button", { name: "Vault" }));
  await expect(page.getByTestId("vault")).toBeVisible();
}

async function addIdea(page: Page, text: string, note = "") {
  await tap(page, page.getByTestId("capture-open"));
  await tap(page, page.getByTestId("inbox-open"));
  await expect(page.getByTestId("inbox-field")).toBeFocused();
  await page.keyboard.type(text);
  if (note) {
    // One field (Logseq style): Enter goes on writing below.
    await page.keyboard.press("Enter");
    await page.keyboard.type(note);
  }
  await tap(page, page.getByTestId("inbox-add"));
  await expect(page.getByTestId("capture-toast")).toHaveText("Idea kept");
}

/** A link with the reader's note on the lines below it: links keep a separate comment. */
async function addLink(page: Page, url: string, note: string) {
  await tap(page, page.getByTestId("capture-open"));
  await tap(page, page.getByTestId("inbox-open"));
  const field = page.getByTestId("inbox-field");
  await field.fill(`${url}\n${note}`);
  await expect(page.getByTestId("inbox-link")).toHaveAttribute("data-state", /ready|failed/, { timeout: 15_000 });
  await tap(page, page.getByTestId("inbox-add"));
  await expect(page.getByTestId("capture-toast")).toHaveText("Link kept");
}

const card = (page: Page, text: string) => page.getByTestId("vault-item").filter({ hasText: text });

async function deleteCard(page: Page, text: string) {
  const item = card(page, text);
  await tap(page, item.getByTestId("card-more"));
  await tap(page, item.getByRole("button", { name: "Remove from Vault" }));
}

async function openBin(page: Page) {
  await tap(page, page.getByTestId("vault-more"));
  await tap(page, page.getByTestId("vault-bin"));
  await expect(page.getByTestId("bin-sheet")).toBeVisible();
}

async function closeBin(page: Page) {
  await tap(page, page.getByTestId("bin-close"));
  await expect(page.getByTestId("bin-sheet")).toHaveCount(0);
}

test("delete shows an Undo for several seconds; Undo brings the item back", async ({ page }, info) => {
  test.skip(!COVERED.includes(info.project.name), "laptop, iPhone and iPad cover it");
  test.setTimeout(90_000);
  const who = label(info.project.name);
  await fresh(page);
  await addIdea(page, "Distribution is everything", "#startup");
  await deleteCard(page, "Distribution is everything");
  await expect(card(page, "Distribution is everything")).toHaveCount(0);
  const toast = page.getByTestId("undo-toast");
  await expect(toast).toContainText("Note deleted");
  // Clear of the home indicator and the + button, and with a finger-sized Undo.
  const box = (await toast.boundingBox())!;
  const view = page.viewportSize()!;
  expect(box.y + box.height).toBeLessThanOrEqual(view.height);
  const button = (await page.getByTestId("undo-toast-button").boundingBox())!;
  expect(button.height).toBeGreaterThanOrEqual(44);
  const fab = page.getByTestId("capture-open");
  if (await fab.isVisible()) {
    const f = (await fab.boundingBox())!;
    expect(box.y + box.height <= f.y + 1 || box.x + box.width <= f.x || f.x + f.width <= box.x).toBe(true);
  }
  await page.screenshot({ path: `${SHOTS}/${who}_undo_toast.png` });
  // It stays long enough to act on (the old 5 s was not), then goes by itself.
  await page.waitForTimeout(5500);
  await expect(toast).toBeVisible();
  await tap(page, page.getByTestId("undo-toast-button"));
  await expect(toast).toHaveCount(0);
  await expect(card(page, "Distribution is everything")).toHaveCount(1);
  await expect(card(page, "Distribution is everything")).toContainText("#startup");

  await deleteCard(page, "Distribution is everything");
  await expect(toast).toBeVisible();
  await expect(toast).toHaveCount(0, { timeout: 9_000 });
  await expect(card(page, "Distribution is everything")).toHaveCount(0);
});

test("a deleted item waits in Recently deleted; Restore puts it back with its comment", async ({ page }, info) => {
  test.skip(!COVERED.includes(info.project.name), "laptop, iPhone and iPad cover it");
  test.setTimeout(90_000);
  const who = label(info.project.name);
  await fresh(page);
  await addIdea(page, "Ship the ugly version", "#lesson");
  await addIdea(page, "A second idea to keep");
  await deleteCard(page, "Ship the ugly version");
  await expect(page.getByTestId("undo-toast")).toBeVisible();

  await openBin(page);
  await expect(page.getByTestId("undo-toast")).toHaveCount(0);
  const rows = page.getByTestId("bin-row");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Ship the ugly version");
  await expect(rows.first()).toContainText("30 days left");
  await page.screenshot({ path: `${SHOTS}/${who}_bin.png` });
  await tap(page, page.getByTestId("bin-restore"));
  await expect(page.getByTestId("bin-none")).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/${who}_bin_empty.png` });
  await closeBin(page);
  await expect(card(page, "Ship the ugly version")).toHaveCount(1);
  await expect(card(page, "Ship the ugly version")).toContainText("#lesson");
  await expect(card(page, "A second idea to keep")).toHaveCount(1);
});

test("clearing a comment keeps the old text: Undo, then the Bin's Restore", async ({ page }, info) => {
  test.skip(!COVERED.includes(info.project.name), "laptop, iPhone and iPad cover it");
  test.setTimeout(90_000);
  await fresh(page);
  // Ideas are one field now; a link still carries a separate comment.
  await addLink(page, "https://reading-is-thinking.invalid/essay", "My long thought about reading #think");
  const clear = async () => {
    const item = card(page, "reading-is-thinking");
    await tap(page, item.getByTestId("card-more"));
    await tap(page, item.getByRole("button", { name: /comment/i }));
    const sheet = page.getByTestId("vault-note-sheet");
    const field = sheet.count().then((n) => (n ? sheet.getByLabel("Comment") : page.getByLabel("Comment")));
    await (await field).fill("");
    if (await sheet.count()) await sheet.getByTestId("note-done").click();
    else await item.getByRole("button", { name: "Save", exact: true }).click();
  };
  await clear();
  await expect(card(page, "reading-is-thinking")).not.toContainText("My long thought");
  const toast = page.getByTestId("undo-toast");
  await expect(toast).toContainText("Comment cleared");
  await tap(page, page.getByTestId("undo-toast-button"));
  await expect(card(page, "reading-is-thinking")).toContainText("My long thought about reading");
  // Undo took it out of the Bin: nothing is waiting there.
  await openBin(page);
  await expect(page.getByTestId("bin-none")).toBeVisible();
  await closeBin(page);

  await clear();
  await expect(toast).toContainText("Comment cleared");
  await expect(toast).toHaveCount(0, { timeout: 9_000 });
  await openBin(page);
  const row = page.getByTestId("bin-row");
  await expect(row).toHaveCount(1);
  await expect(row).toHaveAttribute("data-kind", "note");
  await expect(row).toContainText("My long thought about reading #think");
  await tap(page, page.getByTestId("bin-restore"));
  await closeBin(page);
  await expect(card(page, "reading-is-thinking")).toContainText("My long thought about reading");
});

test("Delete now and Empty Bin ask first, and what is deleted for good stays gone", async ({ page }, info) => {
  test.skip(!COVERED.includes(info.project.name), "laptop, iPhone and iPad cover it");
  test.setTimeout(90_000);
  const who = label(info.project.name);
  await fresh(page);
  await addIdea(page, "First thing");
  await addIdea(page, "Second thing");
  await addIdea(page, "Third thing");
  for (const text of ["First thing", "Second thing", "Third thing"]) {
    await deleteCard(page, text);
    await expect(card(page, text)).toHaveCount(0);
  }
  await openBin(page);
  const rows = page.getByTestId("bin-row");
  await expect(rows).toHaveCount(3);

  // Delete now: a confirmation first; "Keep it" changes nothing.
  await tap(page, rows.first().getByTestId("bin-delete"));
  await expect(page.getByTestId("bin-confirm")).toContainText("for good");
  await page.screenshot({ path: `${SHOTS}/${who}_bin_confirm.png` });
  await tap(page, page.getByTestId("bin-confirm-no"));
  await expect(page.getByTestId("bin-confirm")).toHaveCount(0);
  await expect(rows).toHaveCount(3);
  await tap(page, rows.first().getByTestId("bin-delete"));
  await tap(page, page.getByTestId("bin-confirm-yes"));
  await expect(rows).toHaveCount(2);

  // Empty Bin: a confirmation too.
  await tap(page, page.getByTestId("bin-empty"));
  await expect(page.getByTestId("bin-confirm")).toContainText("all 2 items");
  await tap(page, page.getByTestId("bin-confirm-no"));
  await expect(rows).toHaveCount(2);
  await tap(page, page.getByTestId("bin-empty"));
  await tap(page, page.getByTestId("bin-confirm-yes"));
  await expect(page.getByTestId("bin-none")).toBeVisible();
  await closeBin(page);
  await expect(page.getByTestId("vault-item")).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("vault")).toBeVisible();
  await expect(page.getByTestId("vault-item")).toHaveCount(0);
  await openBin(page);
  await expect(page.getByTestId("bin-none")).toBeVisible();
});

test("a deleted item older than 30 days is no longer in the Bin", async ({ page }, info) => {
  test.skip(info.project.name !== "chromium", "one project is enough");
  await fresh(page);
  await addIdea(page, "Old news");
  await deleteCard(page, "Old news");
  // Age the deletion by 31 days straight in IndexedDB.
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open("vellum");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction("highlights", "readwrite");
      const store = tx.objectStore("highlights");
      store.getAll().onsuccess = (event) => {
        for (const row of (event.target as IDBRequest).result as { id: string; deletedAt?: number }[]) store.put({ ...row, deletedAt: Date.now() - 31 * 86_400_000 }, row.id);
      };
      tx.oncomplete = () => { db.close(); resolve(); };
    };
  }));
  await page.waitForTimeout(100);
  await openBin(page);
  await expect(page.getByTestId("bin-none")).toBeVisible();
});

// ── Two devices: a delete and a restore both reach the other one. ─────────────────────────────────────────────
const SERVER = "http://127.0.0.1:4734";
const poke = (page: Page) => page.evaluate(() => { window.dispatchEvent(new Event("online")); document.dispatchEvent(new Event("visibilitychange")); });
async function synced(page: Page) {
  await expect(page.getByTestId("sync-status").first()).toHaveAttribute("data-state", "synced", { timeout: 20_000 });
  await expect(page.getByTestId("sync-status").first()).toHaveAttribute("data-pending", "0", { timeout: 20_000 });
}
async function device(browser: Browser, kind: "iphone" | "desktop") {
  const context = await browser.newContext({ ...(kind === "iphone" ? devices["iPhone 14"] : { viewport: { width: 1100, height: 800 } }), baseURL: SERVER, serviceWorkers: "block" });
  const page = await context.newPage();
  await mockAi(page);
  return { context, page };
}

test("the Bin syncs: deleted on one device it is in the other's Bin; restored there it returns everywhere", async ({ browser }, info) => {
  test.skip(info.project.name !== "webkit", "two emulated devices run once, in WebKit");
  test.setTimeout(150_000);
  const a = await device(browser, "desktop");
  const b = await device(browser, "iphone");
  expect((await a.page.request.post(`${SERVER}/api/__reset`)).ok()).toBe(true);
  await a.page.goto("/");
  await tap(a.page, a.page.getByRole("button", { name: "Vault" }));
  await addIdea(a.page, "Synced idea", "#bin");
  await synced(a.page);
  await b.page.goto("/");
  await tap(b.page, b.page.getByRole("button", { name: "Vault" }));
  await expect(card(b.page, "Synced idea")).toHaveCount(1, { timeout: 20_000 });

  // The laptop deletes it; the iPhone loses it and finds it in its Bin.
  await deleteCard(a.page, "Synced idea");
  await synced(a.page);
  await poke(b.page);
  await expect(card(b.page, "Synced idea")).toHaveCount(0, { timeout: 20_000 });
  await openBin(b.page);
  await expect(b.page.getByTestId("bin-row")).toHaveCount(1);
  await expect(b.page.getByTestId("bin-row")).toContainText("Synced idea");
  const server = await (await a.page.request.get(`${SERVER}/api/export`)).json() as { records: { kind: string; id: string; f: Record<string, [unknown, number]> }[] };
  const record = server.records.find((r) => r.kind === "highlight" && JSON.stringify(r.f.text?.[0]).includes("Synced idea"))!;
  expect(record.f.deleted[0]).toBe(true);
  expect(typeof record.f.deletedAt[0]).toBe("number");

  // The iPhone restores it; the laptop gets it back, comment included, and nothing deletes it again.
  await tap(b.page, b.page.getByTestId("bin-restore"));
  await closeBin(b.page);
  await synced(b.page);
  await poke(a.page);
  await expect(card(a.page, "Synced idea")).toHaveCount(1, { timeout: 20_000 });
  await expect(card(a.page, "Synced idea")).toContainText("#bin");
  await synced(a.page);
  await poke(b.page);
  await synced(b.page);
  await expect(card(b.page, "Synced idea")).toHaveCount(1);
  const after = await (await a.page.request.get(`${SERVER}/api/export`)).json() as { records: { kind: string; id: string; f: Record<string, [unknown, number]> }[] };
  const again = after.records.find((r) => r.id === record.id)!;
  expect(again.f.deleted[0]).toBe(false);
  expect(again.f.deletedAt?.[0] ?? null).toBeNull();
  await a.context.close();
  await b.context.close();
});
