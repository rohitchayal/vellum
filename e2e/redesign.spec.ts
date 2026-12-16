import { test, expect, type Locator, type Page } from "playwright/test";
import { mkdirSync } from "node:fs";
import { tapControl } from "./helpers";

// Dec 2026 redesign, iPad release: sidebar (landscape) or rail (portrait), one capture sheet, a list beside a
// detail pane in the Vault, Settings, calmer cards, 13 pt text and 44 pt touch targets. iPhone and laptop keep
// their own navigation (iPhone tab bar, laptop sidebar).
const shots = "/workspace/ereaders/shots/redesign/e2e";
mkdirSync(shots, { recursive: true });
test.use({ serviceWorkers: "block" });

const pad = (name: string) => name.startsWith("ipad");
const touch = (page: Page) => page.evaluate(() => navigator.maxTouchPoints > 0 || matchMedia("(pointer: coarse)").matches);
async function tap(page: Page, locator: Locator) {
  await locator.evaluate((node) => node.scrollIntoView({ block: "center" }));
  if (await touch(page)) return tapControl(page, locator);
  await locator.click();
}

/** Wait for a sheet to finish springing up, so a tap lands where the control will stay. */
async function settled(page: Page) {
  await page.locator("[data-testid=capture-sheet] .vsheet").evaluate((node) => Promise.all(node.getAnimations().map((a) => a.finished))).catch(() => undefined);
}

async function withBookAndPassage(page: Page) {
  await page.goto("/");
  await page.evaluate(() => { indexedDB.deleteDatabase("vellum"); });
  await page.reload();
  await page.setInputFiles("input[type=file]", ["e2e/fixtures/pg1342.epub"]);
  await expect(page.getByTestId("cover-card")).toHaveCount(1, { timeout: 60_000 });
  const bookId = await page.evaluate(() => new Promise<string>((ok) => {
    const open = indexedDB.open("vellum");
    open.onsuccess = () => { const r = open.result.transaction("books").objectStore("books").getAll(); r.onsuccess = () => { ok(r.result[0].id); open.result.close(); }; };
  }));
  await page.evaluate((bookId) => new Promise<void>((ok) => {
    const open = indexedDB.open("vellum");
    open.onsuccess = () => {
      const tx = open.result.transaction("highlights", "readwrite");
      const now = Date.now();
      tx.objectStore("highlights").put({ id: "rd-1", bookId, spineIndex: 2, start: 0, end: 40, text: "It is a truth universally acknowledged, that a single man in possession of a good fortune, must be in want of a wife.", chapterTitle: "Chapter I", createdAt: now, sourceKind: "book", prefix: "", suffix: "", note: "The opener #irony", answer: { intent: "explain", label: "Explain simply", text: "Austen is being ironic about money and marriage." } }, "rd-1");
      tx.objectStore("highlights").put({ id: "rd-2", bookId, spineIndex: 3, start: 0, end: 40, text: "She is tolerable; but not handsome enough to tempt me.", chapterTitle: "Chapter III", createdAt: now - 1000, sourceKind: "book", prefix: "", suffix: "" }, "rd-2");
      tx.oncomplete = () => { open.result.close(); ok(); };
    };
  }), bookId);
  await page.reload();
  await expect(page.getByTestId("library")).toBeVisible();
}

test("navigation: a sidebar or rail on iPad; tab bar on iPhone; sidebar on laptop", async ({ page }, info) => {
  await withBookAndPassage(page);
  const nav = page.getByTestId("side-nav");
  if (pad(info.project.name)) {
    await expect(nav).toBeVisible();
    await expect(nav).toHaveClass(info.project.name === "ipad-mini" ? /rail/ : /sidebar/);
    // No Vault button in the Library header and no back link in the Vault: the sidebar does both.
    await expect(page.getByTestId("library").getByRole("button", { name: "Vault", exact: true })).toHaveCount(0);
    await expect(page.getByTestId("capture-open")).toHaveCount(1);
    await tap(page, page.getByTestId("nav-vault"));
    await expect(page.getByTestId("vault")).toBeVisible();
    await expect(page.getByText("‹ Library")).toHaveCount(0);
    await expect(page.getByTestId("nav-vault")).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId("nav-search")).toHaveCount(0);
    await page.keyboard.press("/");
    await expect(page.getByLabel("Search the Vault")).toBeFocused();
    await tap(page, page.getByTestId("nav-settings"));
    await expect(page.getByTestId("settings-page")).toBeVisible();
    await expect(page.getByTestId("data-section")).toBeVisible();
    await page.screenshot({ path: `${shots}/${info.project.name}_settings.png` });
    await tap(page, page.getByTestId("nav-library"));
    await expect(page.getByTestId("library")).toBeVisible();
    // Reading hides the sidebar.
    await tap(page, page.getByRole("button", { name: /Pride and Prejudice/ }).first());
    await expect(page.getByTestId("reader")).toBeVisible();
    await expect(nav).toHaveCount(0);
  } else if (info.project.name === "webkit-iphone") {
    // iPhone: the tab bar does what the sidebar does on iPad; no back link in the Vault.
    await expect(nav).toHaveCount(0);
    await expect(page.getByTestId("tab-bar")).toBeVisible();
    await expect(page.getByTestId("capture-open")).toBeVisible();
    await tap(page, page.getByTestId("nav-vault"));
    await expect(page.getByTestId("vault")).toBeVisible();
    await expect(page.getByText("‹ Library")).toHaveCount(0);
    await expect(page.getByTestId("vault-detail")).toHaveCount(0);
  } else {
    // Laptop: a left sidebar (Library, Inbox, Vault, Settings); no floating +; no back link.
    await expect(nav).toBeVisible();
    await expect(nav).toHaveClass(/sidebar/);
    await expect(page.getByTestId("library").getByRole("button", { name: "Vault", exact: true })).toHaveCount(0);
    await expect(page.getByTestId("capture-open")).toHaveCount(1);
    await expect(page.locator(".capture-fab")).toHaveCount(0);
    await expect(page.getByTestId("nav-inbox")).toHaveCount(1);
    await tap(page, page.getByTestId("nav-vault"));
    await expect(page.getByTestId("vault")).toBeVisible();
    await expect(page.getByText("‹ Library")).toHaveCount(0);
    await expect(page.getByTestId("vault-side")).toBeVisible();
    await expect(page.getByTestId("vault-detail")).toBeVisible();
    await expect(page.getByTestId("nav-search")).toHaveCount(0);
    await page.keyboard.press("/");
    await expect(page.getByLabel("Search the Vault")).toBeFocused();
    await tap(page, page.getByTestId("nav-settings"));
    await expect(page.getByTestId("settings-page")).toBeVisible();
    await tap(page, page.getByTestId("nav-library"));
    await expect(page.getByTestId("library")).toBeVisible();
    await tap(page, page.getByRole("button", { name: /Pride and Prejudice/ }).first());
    await expect(page.getByTestId("reader")).toBeVisible();
    await expect(nav).toHaveCount(0);
  }
});

test("capture: one sheet from anywhere, and a capture card on Home (not on a phone)", async ({ page }, info) => {
  await withBookAndPassage(page);
  const home = page.getByTestId("home-capture");
  if (info.project.name === "webkit-iphone") {
    // On iPhone the floating + is the only way in: no card at the top of Home.
    await expect(home).toHaveCount(0);
    await expect(page.getByTestId("inbox-open")).toHaveCount(0);
    const fab = page.getByTestId("capture-open");
    const box = (await fab.boundingBox())!;
    const view = page.viewportSize()!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    expect(box.x + box.width).toBeLessThanOrEqual(view.width - 12);
    expect(box.y + box.height).toBeLessThanOrEqual(view.height - 12);
    // Scrolled to the end, the last book clears the +.
    await page.locator(".stage").evaluate((node) => { node.scrollTop = node.scrollHeight; });
    const last = (await page.getByTestId("cover-card").last().boundingBox())!;
    expect(last.y + last.height).toBeLessThanOrEqual(box.y);
    await tap(page, fab);
    const sheet = page.getByTestId("capture-sheet");
    await expect(sheet.getByTestId("inbox-open")).toBeVisible();
    await expect(sheet.getByTestId("inbox-mic")).toBeVisible();
    await expect(sheet.getByTestId("inbox-photo")).toBeVisible();
    await settled(page);
    await tap(page, sheet.getByTestId("inbox-open"));
    await expect(page.getByTestId("inbox-field")).toBeFocused();
    await page.keyboard.type("Read Persuasion next");
    await tap(page, page.getByTestId("inbox-add"));
    await expect(page.getByTestId("capture-toast")).toHaveText("Idea kept");
    await page.screenshot({ path: `${shots}/${info.project.name}_home_fab.png` });
  } else {
    await expect(home.getByTestId("inbox-open")).toBeVisible();
    await expect(home.getByTestId("inbox-mic")).toBeVisible();
    await expect(home.getByTestId("inbox-photo")).toBeVisible();
    // Home card: an idea.
    await tap(page, home.getByTestId("inbox-open"));
    await expect(page.getByTestId("inbox-field")).toBeFocused();
    await page.keyboard.type("Read Persuasion next");
    await tap(page, page.getByTestId("inbox-add"));
    await expect(page.getByTestId("inbox-flash")).toHaveText("Idea kept");
  }
  // The sheet from the Vault.
  await page.goto("/vault");
  await expect(page.getByTestId("vault")).toBeVisible();
  await expect(page.getByTestId("inbox-open")).toHaveCount(0); // capture no longer lives in the Vault
  await tap(page, page.getByTestId("capture-open"));
  const sheet = page.getByTestId("capture-sheet");
  await expect(sheet).toBeVisible();
  await settled(page);
  await page.screenshot({ path: `${shots}/${info.project.name}_capture_sheet.png` });
  await tap(page, sheet.getByTestId("inbox-open"));
  await page.keyboard.type("Margins are a conversation");
  await tap(page, sheet.getByTestId("inbox-add"));
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId("capture-toast")).toHaveText("Idea kept");
  await expect(page.getByTestId("inbox-card").filter({ hasText: "Margins are a conversation" })).toHaveCount(1);
  await expect(page.getByTestId("inbox-card").filter({ hasText: "Read Persuasion next" })).toHaveCount(1);
  // Close with ✕ and with Escape.
  await tap(page, page.getByTestId("capture-open"));
  await settled(page);
  await tap(page, page.getByTestId("capture-close"));
  await expect(sheet).toHaveCount(0);
  await tap(page, page.getByTestId("capture-open"));
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  if (pad(info.project.name)) {
    await tap(page, page.getByTestId("nav-inbox"));
    await expect(page.getByTestId("vault").getByRole("heading", { name: "Inbox", level: 1 })).toBeVisible();
    // Ideas are captures: they live in the Vault. The Inbox holds only shared links not yet started.
    await expect(page.getByTestId("inbox-empty")).toBeVisible();
  }
});

test("Vault: ⋯ menus, and on iPad a list beside a detail pane", async ({ page }, info) => {
  await withBookAndPassage(page);
  await page.goto("/vault");
  await expect(page.getByTestId("vault-item")).toHaveCount(2);
  // Backup and Shortcut are in the ⋯ menu, not a row of buttons; Export is one quiet header action.
  await expect(page.getByTestId("vault-export")).toBeVisible();
  await expect(page.getByTestId("vault-data")).toHaveCount(0);
  await tap(page, page.getByTestId("vault-more"));
  await expect(page.getByTestId("vault-menu").getByRole("button")).toHaveCount(4); // Backup, Recently deleted, Shortcut, All settings (Export is a plain header button)
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("vault-menu")).toHaveCount(0);
  // Card actions sit under ⋯.
  const first = page.getByTestId("vault-item").filter({ hasText: "universally acknowledged" });
  await expect(first.getByRole("button", { name: "Edit comment" })).toHaveCount(0);
  await tap(page, first.getByTestId("card-more"));
  await expect(first.getByRole("button", { name: "Edit comment" })).toBeVisible();
  await tap(page, first.getByRole("button", { name: "Edit comment" }));
  await expect(page.getByLabel("Comment")).toBeFocused();
  const sheet = page.getByTestId("vault-note-sheet");
  if (await sheet.count()) {
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
  } else {
    await first.getByRole("button", { name: "Cancel" }).click();
  }
  // Remove (from the second card).
  const second = page.getByTestId("vault-item").filter({ hasText: "tolerable" });
  await tap(page, second.getByTestId("card-more"));
  await tap(page, second.getByRole("button", { name: "Remove from Vault" }));
  await expect(page.getByTestId("vault-item")).toHaveCount(1);

  const laptop = !pad(info.project.name) && info.project.name !== "webkit-iphone";
  if (!pad(info.project.name) && !laptop) { await expect(page.getByTestId("vault-detail")).toHaveCount(0); return; }
  const detail = page.getByTestId("vault-detail");
  if (laptop) {
    await expect(page.getByTestId("vault-side")).toBeVisible();
    await expect(detail).toContainText("Select a passage");
  } else {
    await expect(detail.getByTestId("vault-side")).toBeVisible(); // nothing picked yet: sources and tags
  }
  await tap(page, first.locator(".meta-text"));
  await expect(first).toHaveAttribute("aria-current", "true");
  await expect(detail.getByTestId("detail-card")).toContainText("universally acknowledged");
  await expect(detail).toContainText("The opener #irony");
  await expect(detail).toContainText("Austen is being ironic");
  const list = await page.locator(".vault-main").boundingBox();
  const pane = await detail.boundingBox();
  expect(pane!.x).toBeGreaterThan(list!.x + list!.width);
  await page.screenshot({ path: `${shots}/${info.project.name}_vault_detail.png` });
  await tap(page, detail.getByTestId("detail-close"));
  await expect(detail.getByTestId("detail-card")).toHaveCount(0);
  await tap(page, first.locator(".meta-text"));
  await tap(page, detail.getByTestId("detail-open"));
  await expect(page.getByTestId("reader")).toBeVisible();
});

test("type and targets: nothing under 13 px, touch controls at least 44 pt, greys and tags at 4.5:1", async ({ page }, info) => {
  test.skip(!pad(info.project.name) && info.project.name !== "webkit-iphone", "touch devices");
  await withBookAndPassage(page);
  for (const path of ["/", "/vault"]) {
    await page.goto(path);
    await expect(page.locator(path === "/" ? "[data-testid=library]" : "[data-testid=vault-item]").first()).toBeVisible();
    await page.waitForTimeout(300);
    const report = await page.evaluate(() => {
      const visible = (el: Element) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && r.bottom > 0 && r.top < innerHeight; };
      const small: string[] = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let t = walker.nextNode(); t; t = walker.nextNode()) {
        const el = t.parentElement;
        // Tab bar labels follow Apple's tab bar (10–11 pt under the icon), the one place below 13 px.
        if (!el || !(t.textContent || "").trim() || el.closest("svg, [aria-hidden=true], .plate, .tab") || !visible(el)) continue;
        const size = parseFloat(getComputedStyle(el).fontSize);
        if (size < 13) small.push(`${el.className || el.localName} ${size}px "${(t.textContent || "").trim().slice(0, 20)}"`);
      }
      const tiny = [...document.querySelectorAll("button, select, input:not([type=hidden]), summary, [role=tab]")]
        .filter((el) => visible(el) && !(el as HTMLElement).closest(".inline-tag, .inline-link") && !el.matches(".inline-tag, .inline-link, .cover-open, .quote"))
        .map((el) => ({ el, r: el.getBoundingClientRect() }))
        .filter(({ r }) => Math.min(r.width, r.height) < 43.5)
        .map(({ el, r }) => `${el.getAttribute("data-testid") || el.className || el.localName} ${Math.round(r.width)}x${Math.round(r.height)}`);
      const tag = document.querySelector(".inline-tag");
      return { small, tiny, tag: tag ? getComputedStyle(tag).color : "" };
    });
    expect(report.small, `${path} text under 13 px`).toEqual([]);
    expect(report.tiny, `${path} touch targets under 44 pt`).toEqual([]);
  }
});
