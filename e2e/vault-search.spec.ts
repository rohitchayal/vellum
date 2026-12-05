import { test, expect, type Page } from "playwright/test";
import { tapControl } from "./helpers";

// Vault search also finds books and articles; the Search tab is gone.
test.use({ serviceWorkers: "block" });
const FIX = "e2e/fixtures";

async function fresh(page: Page, files = [`${FIX}/pg1342.epub`]) {
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true, model: "mock", companion: true } }));
  await page.goto("/");
  await page.evaluate(() => indexedDB.deleteDatabase("vellum"));
  await page.reload();
  await page.setInputFiles("input[type=file]", files);
  await expect(page.getByTestId("cover-card").first()).toBeVisible({ timeout: 60_000 });
}

async function openVault(page: Page) {
  const vault = page.getByTestId("nav-vault");
  if (await vault.isVisible()) await (page.evaluate(() => navigator.maxTouchPoints > 0).then((t) => (t ? tapControl(page, vault) : vault.click())));
  else await page.getByRole("button", { name: "Vault", exact: true }).click();
  await expect(page.getByTestId("vault")).toBeVisible();
}

async function seedLibrary(page: Page, titles: string[]) {
  await page.evaluate((names) => new Promise<void>((done, fail) => {
    const open = indexedDB.open("vellum");
    open.onerror = () => fail(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction("books", "readwrite");
      const store = tx.objectStore("books");
      names.forEach((title, i) => {
        const rec = {
          id: `seed-book-${i}`, title, author: i === 1 ? "Ada Author" : "Anon",
          kind: i === 3 ? "article" : "book", addedAt: Date.now() - i * 1000, spine: [], toc: [],
          wordCount: 0, color: "paper", ink: "black", progress: 0,
        };
        store.put(rec, rec.id);
      });
      tx.oncomplete = () => { db.close(); done(); };
      tx.onerror = () => fail(tx.error);
    };
  }), titles);
  await page.reload();
  await expect(page.getByTestId("library")).toBeVisible();
}


test("Vault search lists matching books above notes, capped at 3 with Show all", async ({ page }, info) => {
  test.skip(!["chromium", "webkit-iphone", "ipad-mini"].includes(info.project.name), "laptop, iPhone and iPad");
  test.setTimeout(90_000);
  await fresh(page);
  await seedLibrary(page, ["Alpha Book", "Alpha Tale", "Alpha Story", "Alpha Notes", "Other Volume"]);
  await openVault(page);
  await expect(page.getByTestId("nav-search")).toHaveCount(0);
  const field = page.getByLabel("Search the Vault");
  await expect(field).toHaveAttribute("placeholder", /books/i);
  // Empty query: the normal Vault, no book group.
  await expect(page.getByTestId("search-books")).toHaveCount(0);
  await field.fill("al");
  const books = page.getByTestId("search-book");
  await expect(books).toHaveCount(3);
  await expect(page.getByTestId("search-books")).toContainText("Books and articles");
  await expect(page.getByTestId("result-count")).toHaveText("4 books");
  await expect(page.getByTestId("search-books-more")).toHaveText("Show all 4");
  await expect(books.nth(0)).toContainText("Alpha Book");
  await page.getByTestId("search-books-more").click();
  await expect(books).toHaveCount(4);
  await expect(page.getByTestId("search-books-more")).toHaveText("Show less");
  // Author match.
  await field.fill("ada au");
  await expect(page.getByTestId("search-book")).toHaveCount(1);
  await expect(page.getByTestId("search-book")).toContainText("Ada Author");
  // A tap opens the book (Pride is a real file; seeded rows have no bytes — use Pride via its title).
  await field.fill("pride");
  const pride = page.getByTestId("search-book").filter({ hasText: "Pride and Prejudice" });
  await expect(pride).toBeVisible();
  if (await page.evaluate(() => navigator.maxTouchPoints > 0)) await tapControl(page, pride);
  else await pride.click();
  await expect(page.getByTestId("reader")).toBeVisible({ timeout: 30_000 });
});
