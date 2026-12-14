import { test, expect, type Locator, type Page } from "playwright/test";
import { mkdirSync } from "node:fs";
import { mockAi, tapControl as realTap } from "./helpers";

/**
 * ERE-22 · One field, Logseq style (t117u/t118u): paste or type, Enter keeps writing below, #tags and [[links]]
 * anywhere. Quote or Idea is only a small marker. Old cards with a separate comment get it merged into the body,
 * synced, with nothing lost.
 */
const SHOTS = "/workspace/ereaders/shots/one-field";
mkdirSync(SHOTS, { recursive: true });
test.use({ serviceWorkers: "block" });

const touchy = (page: Page) => page.evaluate(() => navigator.maxTouchPoints > 0);
async function tap(page: Page, locator: Locator) {
  if (await touchy(page)) return realTap(page, locator);
  await locator.click();
}
const label = (name: string) => (name === "chromium" ? "laptop" : name === "webkit-iphone" ? "iphone" : "ipad");
// A card by its own body (another card's "connected" list can name it too).
const card = (page: Page, text: string) => page.getByTestId("vault-item").filter({ has: page.locator("[data-testid=inbox-card]", { hasText: text }) });
async function openVault(page: Page) {
  // A reload can land on the Vault already; else use the tab (iPhone) or the Vault button.
  await expect(page.getByTestId("vault").or(page.getByTestId("library"))).toBeVisible();
  if (await page.getByTestId("vault").isVisible()) return;
  const tab = page.getByTestId("nav-vault");
  if (await tab.isVisible()) return tap(page, tab);
  await tap(page, page.getByRole("button", { name: "Vault", exact: true }));
}

async function fresh(page: Page) {
  await mockAi(page);
  await page.goto("/");
  await page.evaluate(() => indexedDB.deleteDatabase("vellum"));
  await page.reload();
  await openVault(page);
  await expect(page.getByTestId("vault")).toBeVisible();
}

test("one field: Enter writes on, #tags and [[links]] anywhere, cards and search read them", async ({ page }, info) => {
  test.skip(!["chromium", "webkit-iphone", "ipad-mini"].includes(info.project.name), "laptop, iPhone and iPad cover it");
  test.setTimeout(90_000);
  const who = label(info.project.name);
  await fresh(page);

  await tap(page, page.getByTestId("capture-open"));
  await tap(page, page.getByTestId("inbox-open"));
  const field = page.getByTestId("inbox-field");
  await expect(field).toBeFocused();
  await page.keyboard.type("Attention is a muscle");
  await page.keyboard.press("Enter");
  await page.keyboard.type("It grows with #practice");
  await page.keyboard.press("Enter");
  await page.keyboard.type("and fades with feeds");
  // Enter did not keep the card; the sheet is still open with three lines.
  await expect(field).toHaveValue("Attention is a muscle\nIt grows with #practice\nand fades with feeds");
  await expect(page.getByTestId("inbox-note")).toHaveCount(0);
  await expect(page.getByTestId("inbox-idea")).toHaveAttribute("aria-checked", "true");
  await page.screenshot({ path: `${SHOTS}/${who}_composer_idea.png` });
  await tap(page, page.getByTestId("inbox-add"));
  await expect(page.getByTestId("capture-toast")).toHaveText("Idea kept");

  // A second note links to the first with [[ in the same field.
  await tap(page, page.getByTestId("capture-open"));
  await tap(page, page.getByTestId("inbox-open"));
  await page.keyboard.type("Deep work needs it, see [[Attention");
  const suggestions = page.getByTestId("inbox").getByTestId("link-suggest");
  await expect(suggestions.getByTestId("suggestion").first()).toContainText("Attention is a muscle");
  await page.screenshot({ path: `${SHOTS}/${who}_composer_link.png` });
  await tap(page, suggestions.getByTestId("suggestion").first());
  await expect(field).toHaveValue(/\[\[Attention is a muscle.*\]\] ?$/);
  await page.keyboard.type(" #practice");
  await tap(page, page.getByTestId("inbox-add"));
  await expect(page.getByTestId("capture-toast")).toHaveText("Idea kept");

  // Cards: the body shows its lines, tags and links are live, and there is no separate comment.
  const first = card(page, "Attention is a muscle").filter({ hasText: "fades with feeds" });
  await expect(first.getByTestId("inbox-card")).toHaveAttribute("data-kind", "idea");
  await expect(first.getByTestId("comment-tag")).toHaveText("#practice");
  await expect(first.getByTestId("item-comment")).toHaveCount(0);
  const second = card(page, "Deep work needs it");
  await expect(second.getByTestId("comment-link")).toContainText("Attention is a muscle");
  await expect(second.getByTestId("connection").first()).toContainText("Attention is a muscle");
  await page.screenshot({ path: `${SHOTS}/${who}_vault_cards.png` });

  // A tag in the body opens its page (v50); back returns to the Vault.
  await tap(page, first.getByTestId("comment-tag"));
  await expect(page.getByTestId("tag-page")).toBeVisible();
  await expect(page.getByTestId("page-card")).toHaveCount(2);
  await page.goBack();
  await expect(page.getByTestId("vault")).toBeVisible();

  // Edit note edits the body itself.
  await tap(page, second.getByTestId("card-more"));
  await tap(page, second.getByRole("button", { name: "Edit note" }));
  const sheet = page.getByTestId("vault-note-sheet");
  const editor = (await sheet.count()) ? sheet.getByRole("textbox", { name: "Note" }) : page.getByRole("textbox", { name: "Note" });
  await expect(editor).toHaveValue(/^Deep work needs it/);
  await editor.fill("Deep work needs it #practice");
  await editor.press("End");
  // Return writes on in the note (it does not close the editor).
  await editor.press("Enter");
  await page.keyboard.type("#focus");
  await expect(editor).toHaveValue("Deep work needs it #practice\n#focus");
  if (await sheet.count()) await sheet.getByTestId("note-done").click();
  else await second.getByRole("button", { name: "Save", exact: true }).click();
  await expect(card(page, "Deep work needs it").getByTestId("comment-tag")).toHaveText(["#practice", "#focus"]);
});

test("old cards with a separate comment are merged into one body, synced, nothing lost", async ({ page }, info) => {
  test.skip(!["chromium", "webkit-iphone"].includes(info.project.name), "laptop and iPhone cover it");
  test.setTimeout(60_000);
  const who = label(info.project.name);
  await fresh(page);
  // Cards as an older Vellum kept them: a quote and an idea each with a comment, a link with one (it keeps it).
  await page.evaluate(async () => {
    const open = () => new Promise<IDBDatabase>((resolve, reject) => { const r = indexedDB.open("vellum"); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    const db = await open();
    const now = Date.now();
    const base = { bookId: "inbox", spineIndex: 0, start: 0, end: 0, sourceTitle: "Inbox", sourceKind: "inbox", createdAt: now - 60_000, updatedAt: now - 60_000 };
    const rows = [
      { ...base, id: "old-quote", kind: "quote", chapterTitle: "Quote", text: "The unexamined life is not worth living.", attribution: "Socrates", note: "Still true. #examine [[Apology]]" },
      { ...base, id: "old-idea", kind: "idea", chapterTitle: "Idea", text: "Read slower", note: "#slow because skimming forgets" },
      { ...base, id: "old-link", kind: "link", chapterTitle: "Link", text: "A page", url: "https://example.com/page", note: "#web keep this" },
    ];
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("highlights", "readwrite");
      for (const row of rows) tx.objectStore("highlights").put(row, row.id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  });
  await page.reload();
  await openVault(page);
  const quote = card(page, "The unexamined life");
  await expect(quote).toContainText("Still true.", { timeout: 10_000 });
  await expect(quote.getByTestId("item-comment")).toHaveCount(0);
  await expect(quote.locator("cite")).toHaveText("— Socrates");
  await expect(quote.getByTestId("comment-tag")).toHaveText("#examine");
  await expect(card(page, "Read slower").getByTestId("comment-tag")).toHaveText("#slow");
  await expect(card(page, "A page").getByTestId("item-comment")).toContainText("keep this");
  await page.screenshot({ path: `${SHOTS}/${who}_migrated.png` });

  const stored = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => { const r = indexedDB.open("vellum"); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    const get = (store: string, key: string) => new Promise<Record<string, unknown> | undefined>((resolve) => { const r = db.transaction(store).objectStore(store).get(key); r.onsuccess = () => resolve(r.result); r.onerror = () => resolve(undefined); });
    const out = { quote: await get("highlights", "old-quote"), idea: await get("highlights", "old-idea"), link: await get("highlights", "old-link") };
    db.close();
    return out;
  });
  expect(stored.quote?.text).toBe("The unexamined life is not worth living.\n\nStill true. #examine [[Apology]]");
  expect(stored.quote?.note).toBeUndefined();
  expect(stored.quote?.noteHistory).toBeUndefined();
  expect(stored.idea?.text).toBe("Read slower\n\n#slow because skimming forgets");
  expect(stored.link?.note).toBe("#web keep this");
  // No Undo toast: nothing was removed.
  await expect(page.getByTestId("undo-toast")).toHaveCount(0);

  // Search finds the merged words and tags.
  await page.reload();
  await openVault(page);
  await expect(card(page, "The unexamined life")).toContainText("Still true.");
  await expect(card(page, "The unexamined life")).toHaveCount(1);
});

const SERVER = "http://127.0.0.1:4734";
test("the merge syncs to the server", async ({ browser }, info) => {
  test.skip(info.project.name !== "webkit", "runs once, against the sync server");
  test.setTimeout(60_000);
  const context = await browser.newContext({ viewport: { width: 1100, height: 800 }, baseURL: SERVER, serviceWorkers: "block" });
  const page = await context.newPage();
  expect((await page.request.post(`${SERVER}/api/__reset`)).ok()).toBe(true);
  await page.goto("/");
  await expect(page.getByTestId("sync-status").first()).toHaveAttribute("data-state", "synced", { timeout: 20_000 });
  // An old card as it was synced before: a body and a separate comment, queued for the server.
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => { const r = indexedDB.open("vellum"); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    const now = Date.now() - 60_000;
    const row = { id: "sync-old", bookId: "inbox", spineIndex: 0, start: 0, end: 0, kind: "idea", chapterTitle: "Idea", sourceTitle: "Inbox", sourceKind: "inbox", text: "Synced body", note: "synced comment #kept", createdAt: now, updatedAt: now };
    const f = Object.fromEntries(Object.entries(row).filter(([key]) => key !== "id").map(([key, value]) => [key, [value, now]]));
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(["highlights", "outbox"], "readwrite");
      tx.objectStore("highlights").put(row, row.id);
      tx.objectStore("outbox").put({ key: "record:highlight:sync-old", type: "record", kind: "highlight", id: row.id, f }, "record:highlight:sync-old");
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  });
  await page.reload();
  await expect.poll(async () => {
    const server = await (await page.request.get(`${SERVER}/api/export`)).json() as { records: { kind: string; id: string; f: Record<string, [unknown, number]> }[] };
    const record = server.records.find((r) => r.id === "sync-old");
    return record ? [record.f.text?.[0], record.f.note?.[0] ?? null] : null;
  }, { timeout: 20_000 }).toEqual(["Synced body\n\nsynced comment #kept", null]);
  await context.close();
});
