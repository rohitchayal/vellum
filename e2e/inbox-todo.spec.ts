import { mkdirSync } from "node:fs";
import { test, expect, type Locator, type Page } from "playwright/test";
import { tapControl as realTap } from "./helpers";

// The Inbox as a to-do pile and the Library's four stages (Rohit, 16 Dec):
// a shared link is only in the Inbox until 5% read/watched, then Library > Reading or Watching; Finished at the end.
const SERVER = "http://127.0.0.1:4734";
const SHOTS = "/workspace/ereaders/shots/inbox-todo";
test.use({ baseURL: SERVER, serviceWorkers: "block" });

const label = (name: string) => (name === "chromium" ? "laptop" : name === "webkit-iphone" ? "iphone" : name);
const touchy = (page: Page) => page.evaluate(() => navigator.maxTouchPoints > 0);
async function tap(page: Page, locator: Locator) {
  if (await touchy(page)) return realTap(page, locator);
  await locator.click();
}
const YT = (id: string) => `https://www.youtube.com/watch?v=${id}`;

async function seed(page: Page) {
  await page.request.post(`${SERVER}/api/__reset`);
  const t = Date.now();
  const rec = (kind: string, id: string, values: Record<string, unknown>) => ({ kind, id, f: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, [v, t]])) });
  const link = (id: string, text: string, url: string, at: number, extra: Record<string, unknown> = {}) =>
    rec("highlight", id, { bookId: "inbox", kind: "link", spineIndex: 0, start: 0, end: 0, text, url, siteName: url.includes("youtube") ? "YouTube" : "Substack", chapterTitle: "Link", sourceTitle: "Inbox", sourceKind: "inbox", createdAt: t - at * 60_000, updatedAt: t - at * 60_000, ...extra });
  const book = (id: string, title: string, author: string, extra: Record<string, unknown> = {}) =>
    rec("book", id, { title, author, addedAt: t, progress: 0, color: "#2f4a3a", ink: "#f1e9da", spine: [], toc: [], ...extra });
  const changes = [
    book("b-unread", "The Creative Act", "Rick Rubin"),
    book("b-reading", "Thinking in Systems", "Donella Meadows", { progress: 0.42 }),
    book("b-done", "Atomic Habits", "James Clear", { progress: 1 }),
    book("a-new", "How to do great work", "Paul Graham", { kind: "article", url: "https://paulgraham.com/greatwork.html", progress: 0.01 }),
    book("a-started", "The Bitter Lesson", "Rich Sutton", { kind: "article", url: "https://example.com/bitter", progress: 0.3, color: "#3b3550" }),
    link("t-a-new", "How to do great work", "https://paulgraham.com/greatwork.html", 5, { articleId: "a-new", readable: true }),
    link("v-new", "Charlie Munger on mental models", YT("dQw4w9WgXcQ"), 2),
    link("v-pinned", "Systems thinking, explained", YT("jNQXAC9IVRw"), 30, { pinnedAt: t - 1000 }),
    link("l-plain", "A page that would not open", "https://example.com/locked", 1, { readable: false }),
    link("v-watching", "Lex Fridman: the art of learning", YT("9bZkp7q19f0"), 60, { progress: 0.35 }),
    link("v-watching2", "Shreyas Doshi on product sense", YT("kJQP7kiw5Fk"), 50, { progress: 0.72 }),
    link("v-done", "Naval: how to get rich", YT("JGwWNGJdvx8"), 90, { progress: 1 }),
    rec("highlight", "q-1", { bookId: "inbox", kind: "quote", spineIndex: 0, start: 0, end: 0, text: "What gets measured gets managed.", chapterTitle: "Quote", sourceTitle: "Inbox", sourceKind: "inbox", createdAt: t, updatedAt: t }),
  ];
  const res = await page.request.post(`${SERVER}/api/sync`, { data: { changes, pull: false } });
  expect(res.ok()).toBe(true);
}

async function go(page: Page, place: "library" | "inbox" | "vault") {
  const nav = page.getByTestId(`nav-${place}`).first();
  await tap(page, nav);
}

test("Inbox holds untouched links only; the Library has four stages that fit an iPhone", async ({ page }, info) => {
  test.skip(!["chromium", "webkit-iphone"].includes(info.project.name), "laptop and iPhone");
  mkdirSync(SHOTS, { recursive: true });
  const who = label(info.project.name);
  await seed(page);
  await page.goto("/");
  await expect(page.getByTestId("library")).toBeVisible();

  // The Library: four even segments in one row, inside the screen.
  const tabs = page.getByTestId("shelf-tabs").getByRole("tab");
  await expect(tabs).toHaveText([/Reading\s*2/, /Watching\s*2/, /Unread\s*1/, /Finished\s*2/], { timeout: 20_000 });
  const boxes = await tabs.evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect()).map((r) => ({ top: Math.round(r.top), w: Math.round(r.width), right: r.right })));
  expect(new Set(boxes.map((b) => b.top)).size).toBe(1);
  expect(Math.max(...boxes.map((b) => b.w)) - Math.min(...boxes.map((b) => b.w))).toBeLessThanOrEqual(1);
  const width = await page.evaluate(() => window.innerWidth);
  expect(Math.max(...boxes.map((b) => b.right))).toBeLessThanOrEqual(width);

  // Reading: the started book and the started article; the untouched article is not in the Library.
  await tap(page, page.getByTestId("tab-reading"));
  await expect(page.getByText("The Bitter Lesson").first()).toBeVisible();
  await expect(page.getByText("How to do great work")).toHaveCount(0);
  await tap(page, page.getByTestId("tab-unread"));
  await expect(page.getByText("The Creative Act").first()).toBeVisible();
  await expect(page.getByText("How to do great work")).toHaveCount(0);

  // Watching: started videos as thumbnails with the red play icon.
  await tap(page, page.getByTestId("tab-watching"));
  await expect(page.getByTestId("video-card")).toHaveCount(2);
  await expect(page.getByTestId("video-card").first().getByTestId("youtube-icon")).toBeVisible();
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${SHOTS}/${who}-library-watching.png` });

  // Finished: the finished book and the finished video together.
  await tap(page, page.getByTestId("tab-finished"));
  await expect(page.getByText("Atomic Habits").first()).toBeVisible();
  await expect(page.getByTestId("video-card")).toHaveCount(1);
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${SHOTS}/${who}-library-finished.png` });
  await page.getByTestId("section-videos").scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SHOTS}/${who}-library-finished-videos.png` });

  // Mark as finished from the ⋯ menu moves a watching video to Finished; Mark as unfinished brings it back.
  await tap(page, page.getByTestId("tab-watching"));
  const card = page.getByTestId("video-card").filter({ hasText: "Shreyas Doshi" });
  await tap(page, card.getByTestId("book-more"));
  await tap(page, page.getByTestId("menu-finished"));
  await expect(page.getByTestId("video-card")).toHaveCount(1);
  await expect(page.getByTestId("tab-finished")).toContainText("3");
  await tap(page, page.getByTestId("tab-finished"));
  const done = page.getByTestId("video-card").filter({ hasText: "Shreyas Doshi" });
  await tap(page, done.getByTestId("book-more"));
  await expect(page.getByTestId("menu-unfinished")).toBeVisible();
  await tap(page, page.getByTestId("menu-unfinished"));
  await expect(page.getByTestId("tab-watching")).toContainText("2");

  // The Inbox: pinned first, then newest; nothing started, no notes.
  await go(page, "inbox");
  await expect(page.getByRole("heading", { name: "Inbox" })).toBeVisible();
  const items = page.getByTestId("vault-item");
  await expect(items).toHaveCount(4);
  await expect(items.first()).toContainText("Systems thinking, explained");
  await expect(items.nth(1)).toContainText("A page that would not open");
  await expect(page.getByText("Lex Fridman")).toHaveCount(0);
  await expect(page.getByText("What gets measured")).toHaveCount(0);
  await expect(page.getByTestId("vault-tabs")).toHaveCount(0);
  await page.screenshot({ path: `${SHOTS}/${who}-inbox.png` });
  // Pin the oldest unpinned one: it goes to the top.
  const target = items.filter({ hasText: "How to do great work" });
  await tap(page, target.getByTestId("pin"));
  await expect(items.first()).toContainText("How to do great work");

  // The Vault: captures only (the quote), no tabs.
  await go(page, "vault");
  await expect(page.getByText("What gets measured gets managed.").first()).toBeVisible();
  await expect(page.getByText("Charlie Munger on mental models")).toHaveCount(0);
  await page.screenshot({ path: `${SHOTS}/${who}-vault.png` });
});
