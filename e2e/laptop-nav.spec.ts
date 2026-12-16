import { test, expect, type Page } from "playwright/test";

/** ERE-19 B2: laptop left sidebar, ⌘K palette, N and / shortcuts, three-pane Vault. */
test.use({ serviceWorkers: "block" });
const FIX = "e2e/fixtures";

async function fresh(page: Page) {
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true, model: "mock", companion: true } }));
  await page.goto("/");
  await page.evaluate(() => indexedDB.deleteDatabase("vellum"));
  await page.reload();
  await page.setInputFiles("input[type=file]", [`${FIX}/pg1342.epub`]);
  await expect(page.getByTestId("cover-card")).toHaveCount(1, { timeout: 60_000 });
}

test("laptop sidebar, three-pane Vault, N / and ⌘K", async ({ page }, info) => {
  test.skip(info.project.name !== "chromium", "laptop only");
  test.setTimeout(90_000);
  await fresh(page);

  const nav = page.getByTestId("side-nav");
  await expect(nav).toBeVisible();
  const box = (await nav.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(220);
  expect(box.width).toBeLessThanOrEqual(260);
  await expect(page.getByTestId("nav-library")).toHaveAttribute("aria-current", "page");
  await expect(page.getByTestId("nav-vault")).toBeVisible();
  await expect(page.getByTestId("nav-search")).toHaveCount(0);
  await expect(page.getByTestId("nav-settings")).toBeVisible();
  // Library · Inbox · Vault on every device (Rohit, 16 Dec).
  await expect(page.getByTestId("nav-inbox")).toHaveCount(1);
  await expect(page.getByTestId("tab-bar")).toHaveCount(0);
  await expect(page.locator(".capture-fab")).toHaveCount(0);

  await page.getByTestId("nav-vault").click();
  await expect(page.getByTestId("vault")).toBeVisible();
  await expect(page.getByTestId("vault-side")).toBeVisible();
  await expect(page.getByTestId("vault-detail")).toBeVisible();
  await expect(page.getByTestId("vault-detail")).toContainText("Select a passage");

  // N opens capture; Escape closes it.
  await page.keyboard.press("n");
  await expect(page.getByTestId("capture-sheet")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("capture-sheet")).toHaveCount(0);

  // / searches the Vault.
  await page.keyboard.press("/");
  await expect(page.getByLabel("Search the Vault")).toBeFocused();

  // ⌘/Ctrl+K opens the palette; Enter on New capture opens the sheet.
  const chord = "Control+k";
  await page.keyboard.press(chord);
  const palette = page.getByTestId("command-palette");
  await expect(palette).toBeVisible();
  await expect(palette.getByTestId("palette-item").first()).toContainText("New capture");
  await page.keyboard.press("Enter");
  await expect(palette).toHaveCount(0);
  await expect(page.getByTestId("capture-sheet")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("capture-sheet")).toHaveCount(0);

  // Palette search jumps to Settings.
  await page.getByTestId("nav-library").click();
  await page.keyboard.press(chord);
  await expect(palette).toBeVisible();
  await page.getByTestId("palette-field").fill("sett");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("settings-page")).toBeVisible();

  // / from another screen opens the Vault and focuses search; an old Search link does the same.
  await page.keyboard.press("/");
  await expect(page.getByTestId("vault")).toBeVisible();
  await expect(page.getByLabel("Search the Vault")).toBeFocused();
  await page.getByTestId("nav-library").click();
  await page.goto("/vault?search=1");
  await expect(page.getByTestId("vault")).toBeVisible();
  await expect(page.getByLabel("Search the Vault")).toBeFocused();
  await expect(page.getByRole("heading", { name: "Vault", level: 1 })).toBeVisible();
  await expect.poll(() => page.url()).not.toContain("search=1");
});

test("iPhone and iPad are unchanged by the laptop sidebar", async ({ page }, info) => {
  test.skip(!["webkit-iphone", "ipad-mini"].includes(info.project.name), "phones and iPads");
  await page.goto("/");
  await expect(page.getByTestId("library").or(page.getByRole("button", { name: "Open" }))).toBeVisible({ timeout: 20_000 });
  if (info.project.name === "webkit-iphone") {
    // May land on the password-free local app empty library.
    await expect(page.getByTestId("side-nav")).toHaveCount(0);
    await expect(page.getByTestId("command-palette")).toHaveCount(0);
  } else {
    await expect(page.getByTestId("side-nav")).toBeVisible();
    await expect(page.getByTestId("nav-inbox")).toBeVisible();
    await expect(page.getByTestId("command-palette")).toHaveCount(0);
  }
});
