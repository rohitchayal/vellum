import { test, expect, devices, type Browser, type BrowserContext, type Page } from "playwright/test";
import { mkdirSync } from "node:fs";
import { mockAi } from "./helpers";
import { makeEpub } from "../tests/fixture";

// "Read in Vellum": opening /add while signed in imports with the same rules as a Shortcut capture, then opens the work.
// Port 4734 is the durable store (and the article / book lookup fixtures on 4799).
const SERVER = "http://127.0.0.1:4734";
const ARTICLE = "http://127.0.0.1:4799/long-article.html";
const THIN = "http://127.0.0.1:4799/thin.html";
const TITLE = "On Slow Reading";
const SHOTS = "/workspace/ereaders/scratch/add-shots";
test.use({ baseURL: SERVER, serviceWorkers: "block" });

async function device(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ ...devices["iPhone 14"], baseURL: SERVER, serviceWorkers: "block" });
  await context.addInitScript(() => { try { localStorage.setItem("vellum:chrome-hold", "1"); } catch { /* opaque origin */ } });
  const page = await context.newPage();
  await mockAi(page);
  return { context, page };
}

async function synced(page: Page) {
  await expect(page.getByTestId("sync-status").first()).toHaveAttribute("data-state", "synced", { timeout: 20_000 });
  await expect(page.getByTestId("sync-status").first()).toHaveAttribute("data-pending", "0", { timeout: 20_000 });
}

test("an article opened via /add waits in the Inbox, a book lands in the Library, and a bad address explains itself", async ({ browser }, info) => {
  test.skip(info.project.name !== "webkit-iphone", "the iPhone is the handoff device");
  test.setTimeout(150_000);
  mkdirSync(SHOTS, { recursive: true });
  const phone = await device(browser);
  try {
    expect((await phone.page.request.post(`${SERVER}/api/__reset`)).ok()).toBe(true);
    await phone.page.goto("/");
    await expect(phone.page.getByText("No books yet")).toBeVisible();
    await synced(phone.page);

    // Hold the import long enough to photograph the quiet loading state.
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    await phone.page.route("**/api/add", async (route) => {
      await held;
      await route.continue();
    });
    const addUrl = `/add?url=${encodeURIComponent(ARTICLE)}&from=reely`;
    const loading = phone.page.goto(addUrl);
    await expect(phone.page.getByTestId("add-status")).toHaveText("Adding to your Library…", { timeout: 20_000 });
    await phone.page.waitForTimeout(250);
    await phone.page.screenshot({ path: `${SHOTS}/iphone-add-loading.png` });
    release();
    await loading;
    await expect(phone.page.getByTestId("reader")).toHaveAttribute("data-kind", "article", { timeout: 30_000 });
    await expect(phone.page.frameLocator("iframe[data-testid=page]").locator("#flow")).toContainText("Slow", { timeout: 20_000 });
    expect(new URL(phone.page.url()).pathname).toMatch(/^\/read\/a-/);
    await phone.page.waitForTimeout(400);
    await phone.page.screenshot({ path: `${SHOTS}/iphone-add-article.png` });

    // The same address again just opens the existing article.
    // An untouched article waits in the Inbox (one card, however often it is added), not on a Library shelf (Rohit, 16 Dec).
    await phone.page.getByRole("button", { name: "Library", exact: true }).click();
    await phone.page.getByTestId("nav-inbox").click();
    await expect(phone.page.getByTestId("vault-item").filter({ hasText: TITLE })).toHaveCount(1);
    await phone.page.goto(`/add?url=${encodeURIComponent(ARTICLE)}`);
    await expect(phone.page.getByTestId("reader")).toHaveAttribute("data-kind", "article", { timeout: 30_000 });
    // An untouched article waits in the Inbox (one card, however often it is added), not on a Library shelf (Rohit, 16 Dec).
    await phone.page.getByRole("button", { name: "Library", exact: true }).click();
    await phone.page.getByTestId("nav-inbox").click();
    await expect(phone.page.getByTestId("vault-item").filter({ hasText: TITLE })).toHaveCount(1);

    // A thin page that is not an article becomes an Inbox link card.
    await phone.page.goto(`/add?url=${encodeURIComponent(THIN)}`);
    await expect(phone.page.getByTestId("vault")).toBeVisible({ timeout: 30_000 });
    expect(phone.page.url()).toContain("/inbox");
    // The thin link joins the untouched article in the Inbox (two link cards).
    await expect(phone.page.locator("[data-kind=link]")).toHaveCount(2);

    // A book from Instabot: a Library entry with no file yet, and the EPUB action.
    await phone.page.goto(`/add?title=${encodeURIComponent("Still Born")}&author=${encodeURIComponent("Guadalupe Nettel")}&from=reely`);
    await expect(phone.page.getByTestId("waiting-book")).toBeVisible({ timeout: 30_000 });
    await expect(phone.page.getByTestId("waiting-title")).toHaveText("Still Born");
    await expect(phone.page.getByTestId("waiting-add")).toHaveText("Add the EPUB");

    // A book already in the Library with a file opens in the reader, not a second entry.
    const token = await (await phone.page.request.post(`${SERVER}/api/capture/tokens`, { data: { label: "iPhone" } })).json();
    const book = await phone.page.request.post(`${SERVER}/api/capture`, {
      headers: { authorization: `Bearer ${token.token}`, "user-agent": "BackgroundShortcutRunner" },
      multipart: { file: { name: "novel.epub", mimeType: "application/epub+zip", buffer: Buffer.from(makeEpub({ title: "A Shared Novel", author: "Ann Other", cover: false })) } },
    });
    expect((await book.json()).kind).toBe("book");
    await phone.page.goto(`/add?title=${encodeURIComponent("A Shared Novel")}&author=${encodeURIComponent("Ann Other")}`);
    await expect(phone.page.getByTestId("reader")).toBeVisible({ timeout: 30_000 });
    await expect(phone.page.getByTestId("page-label")).toHaveText(/Page \d+/, { timeout: 20_000 });
    await expect(phone.page.getByTestId("waiting-book")).toHaveCount(0);
    await phone.page.getByRole("button", { name: "Library", exact: true }).click();
    await expect(phone.page.getByRole("button", { name: "A Shared Novel" })).toHaveCount(1);

    // A rejected address stays on /add with a clear error and a way back.
    await phone.page.goto("/add?url=javascript:alert(1)");
    await expect(phone.page.getByTestId("add-error")).toBeVisible({ timeout: 15_000 });
    await expect(phone.page.getByTestId("add-error")).toContainText(/http or https|web address/i);
    await phone.page.getByRole("button", { name: "Back" }).click();
    await expect(phone.page.getByText("Library").first()).toBeVisible({ timeout: 15_000 });
  } finally {
    await phone.context.close();
  }
});
