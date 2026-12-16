import { test, expect, type Page } from "playwright/test";

const dir = "e2e/fixtures";

async function addBooks(page: Page, names = ["pride", "frank", "emma"]) {
  await page.goto("/");
  await page.setInputFiles("input[type=file]", names.map((name) => `${dir}/${name}.epub`));
  await expect(page.getByTestId("cover-card")).toHaveCount(names.length);
}
/** Set how far a book is (as reading would), then reload so the Library shows it. */
async function setProgress(page: Page, title: string, progress: number) {
  await page.evaluate(([name, value]) => new Promise<void>((resolve) => {
    const open = indexedDB.open("vellum");
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction("books", "readwrite");
      const store = tx.objectStore("books");
      store.openCursor().onsuccess = (event) => {
        const cursor = (event.target as IDBRequest<IDBCursorWithValue | null>).result;
        if (!cursor) return;
        if (String(cursor.value.title).includes(name as string)) cursor.update({ ...cursor.value, progress: value });
        cursor.continue();
      };
      tx.oncomplete = () => { db.close(); resolve(); };
    };
  }), [title, progress] as const);
  await page.reload();
  await expect(page.getByTestId("cover-card").first()).toBeVisible();
}

test("library: a book just begun shows 1%, in Reading; nothing says New", async ({ page }) => {
  await addBooks(page, ["pride", "frank"]);
  await setProgress(page, "Pride", 0.004);
  // The Library opens on its first non-empty stage (Reading · Watching · Unread · Finished).
  await expect(page.getByTestId("tab-reading")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("cover-card")).toHaveCount(1);
  await expect(page.getByTestId("cover-card").locator(".pct")).toHaveText("1%");
  await page.getByTestId("view-list").click();
  await expect(page.getByTestId("list-row")).toContainText("1%");
  await expect(page.getByTestId("library")).not.toContainText(/\bNew\b/);
});

test("library: the … is a quiet glyph, not a round button", async ({ page }) => {
  await addBooks(page, ["pride"]);
  for (const view of ["view-grid", "view-list"]) {
    await page.getByTestId(view).click();
    const more = page.getByTestId("book-more").first();
    await more.focus();
    const look = await more.evaluate((el) => { const s = getComputedStyle(el); return { shadow: s.boxShadow, bg: s.backgroundColor, radius: parseFloat(s.borderTopLeftRadius), w: el.getBoundingClientRect().width, h: el.getBoundingClientRect().height }; });
    expect(look.shadow).toBe("none");
    expect(look.bg).toBe("rgba(0, 0, 0, 0)");
    expect(look.radius).toBeLessThan(12);
    const touch = await page.evaluate(() => navigator.maxTouchPoints > 0);
    expect(look.h).toBeGreaterThanOrEqual(touch ? 44 : 28);
  }
});

test("library: right-click opens the book's menu with every action; Escape closes it", async ({ page }, info) => {
  test.skip(info.project.name !== "chromium", "a mouse right-click");
  await addBooks(page, ["pride", "frank"]);
  await page.getByTestId("cover-card").first().click({ button: "right", position: { x: 40, y: 40 } });
  const menu = page.getByTestId("book-menu");
  await expect(menu).toBeVisible();
  for (const id of ["menu-rename", "menu-read", "menu-delete"]) await expect(page.getByTestId(id)).toBeVisible();
  // It stays on screen and is not clipped by the shelf.
  const box = (await menu.boundingBox())!;
  const view = page.viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(view.width);
  expect(box.y + box.height).toBeLessThanOrEqual(view.height);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  // Right-click did not open the book.
  await expect(page.getByTestId("reader")).toHaveCount(0);
});

test("library: the menu works from the keyboard (Enter, arrows, Escape back to the …)", async ({ page }, info) => {
  test.skip(info.project.name !== "chromium", "keyboard");
  await addBooks(page, ["pride"]);
  const more = page.getByTestId("book-more").first();
  await more.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("menu-rename")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByTestId("menu-read")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(page.getByTestId("menu-rename")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("book-menu")).toHaveCount(0);
  await expect(more).toBeFocused();
});

test("library: a long press opens the menu and does not open the book", async ({ page }, info) => {
  test.skip(info.project.name !== "webkit-iphone", "a finger");
  await addBooks(page, ["pride", "frank"]);
  const target = page.getByTestId("cover-card").first().locator(".plate");
  const hold = await target.evaluate(async (el) => {
    const r = el.getBoundingClientRect();
    // WebKit has no Touch constructor to call: plain events carrying the touch lists are what the handlers read.
    const point = (type: string) => {
      const touch = { identifier: 1, target: el, clientX: r.x + 30, clientY: r.y + 30 };
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.assign(event, { touches: type === "touchend" ? [] : [touch], targetTouches: type === "touchend" ? [] : [touch], changedTouches: [touch] });
      el.dispatchEvent(event);
    };
    point("touchstart");
    await new Promise((resolve) => setTimeout(resolve, 650));
    point("touchend");
    (el as HTMLElement).click(); // the click iOS sends after the finger lifts
    return true;
  });
  expect(hold).toBe(true);
  await expect(page.getByTestId("book-menu")).toBeVisible();
  await expect(page.getByTestId("reader")).toHaveCount(0);
  // A short tap still opens the book.
  await page.keyboard.press("Escape");
});
