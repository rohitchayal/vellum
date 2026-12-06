import { test, expect, devices, chromium, type Browser, type BrowserContext, type Page } from "playwright/test";
import { mockAi } from "./helpers";

// A link shared from an iPhone (Firefox puts "Page title\nhttps://…" in the Shortcut's `url` field) is saved as a Library article
// by the server. It must reach every device, stay there after sync, reload and a wiped device, and open. Port 4734 is the sync server.
const SERVER = "http://127.0.0.1:4734";
const ARTICLE = "http://127.0.0.1:4799/long-article.html";
const TITLE = "On Slow Reading";
test.use({ baseURL: SERVER, serviceWorkers: "block" });

let desktop: Browser | null = null;
test.afterAll(async () => { await desktop?.close(); desktop = null; });
async function device(browser: Browser, kind: "laptop" | "iphone"): Promise<{ context: BrowserContext; page: Page }> {
  if (kind === "laptop") desktop ??= await chromium.launch();
  const options = kind === "iphone" ? devices["iPhone 14"] : { viewport: { width: 1280, height: 800 } };
  const context = await (kind === "laptop" ? desktop! : browser).newContext({ ...options, baseURL: SERVER, serviceWorkers: "block" });
  await context.addInitScript(() => { try { localStorage.setItem("vellum:chrome-hold", "1"); } catch { /* opaque origin */ } });
  const page = await context.newPage();
  await mockAi(page);
  return { context, page };
}
async function synced(page: Page) {
  await expect(page.getByTestId("sync-status").first()).toHaveAttribute("data-state", "synced", { timeout: 20_000 });
  await expect(page.getByTestId("sync-status").first()).toHaveAttribute("data-pending", "0", { timeout: 20_000 });
}
async function wipeDevice(page: Page) {
  await page.evaluate(async () => {
    const names = ((await indexedDB.databases?.()) || []).map((db) => db.name).filter((name): name is string => Boolean(name));
    await Promise.all(names.map((name) => new Promise<void>((resolve, reject) => {
      const req = indexedDB.deleteDatabase(name);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
      req.onblocked = () => resolve();
    })));
    try {
      const root = await navigator.storage.getDirectory();
      const entries = (root as FileSystemDirectoryHandle & { entries?: () => AsyncIterable<[string, FileSystemHandle]> }).entries;
      if (entries) for await (const [name] of entries.call(root)) await root.removeEntry(name, { recursive: true });
    } catch { /* some browsers have no OPFS in this context */ }
  });
  await page.reload();
}
const card = (page: Page) => page.getByRole("button", { name: TITLE }).first();
async function opens(page: Page) {
  await card(page).click();
  await expect(page.getByTestId("reader")).toHaveAttribute("data-kind", "article", { timeout: 20_000 });
  await expect(page.frameLocator("iframe[data-testid=page]").locator("#flow")).toContainText("Slow", { timeout: 20_000 });
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await expect(card(page)).toBeVisible();
}

test("a link shared with its title (Firefox) becomes a Library article that stays, reaches every device and opens", async ({ browser }, info) => {
  test.skip(!["chromium", "webkit-iphone"].includes(info.project.name), "the phone and the laptop cover it");
  test.setTimeout(150_000);
  const phone = await device(browser, "iphone");
  const laptop = await device(browser, "laptop");
  try {
    expect((await phone.page.request.post(`${SERVER}/api/__reset`)).ok()).toBe(true);
    await phone.page.goto("/");
    await expect(phone.page.getByText("No books yet")).toBeVisible();
    await synced(phone.page);

    // The Shortcut: Form body, url = "Title\nlink", from a background runner.
    const made = await (await phone.page.request.post(`${SERVER}/api/capture/tokens`, { data: { label: "iPhone" } })).json();
    const shot = await phone.page.request.post(`${SERVER}/api/capture`, {
      headers: { authorization: `Bearer ${made.token}`, "user-agent": "BackgroundShortcutRunner" },
      form: { url: `Hugging the X-Axis - David Perell\n${ARTICLE}` },
    });
    expect(shot.status()).toBe(201);
    expect((await shot.json()).message).toBe(`Article saved to your Library: ${TITLE}`);

    // The phone that is already open picks it up, and it stays (nothing removes it behind the reader's back).
    await phone.page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(card(phone.page)).toBeVisible({ timeout: 20_000 });
    await synced(phone.page);
    await phone.page.waitForTimeout(6_000);
    await expect(card(phone.page)).toBeVisible();
    await phone.page.reload();
    await expect(card(phone.page)).toBeVisible({ timeout: 20_000 });
    await synced(phone.page);
    await expect(card(phone.page)).toBeVisible();
    await opens(phone.page);

    // Another device, then the phone with everything on it wiped: both still get it from the server.
    await laptop.page.goto("/");
    await expect(card(laptop.page)).toBeVisible({ timeout: 20_000 });
    await synced(laptop.page);
    await opens(laptop.page);
    await wipeDevice(phone.page);
    await expect(card(phone.page)).toBeVisible({ timeout: 20_000 });
    await synced(phone.page);
    await opens(phone.page);

    // On the server: still a live book with its file; no Inbox card was made for it.
    const exported = await (await phone.page.request.get(`${SERVER}/api/export`)).json() as { records: { kind: string; id: string; f: Record<string, [unknown, number]> }[]; files: { book_id: string; name: string }[] };
    const book = exported.records.find((record) => record.kind === "book" && record.f.title?.[0] === TITLE)!;
    expect(book.f.deleted?.[0]).not.toBe(true);
    expect((book.f.spine?.[0] as unknown[]).length).toBeGreaterThan(0);
    expect(exported.files.some((file) => file.book_id === book.id && file.name === "article.html")).toBe(true);
    expect(exported.records.filter((record) => record.kind === "highlight")).toHaveLength(0);
  } finally {
    await phone.context.close();
    await laptop.context.close();
  }
});
