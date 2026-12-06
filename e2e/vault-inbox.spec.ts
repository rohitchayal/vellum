import { test, expect, type Locator, type Page } from "playwright/test";
import { mockAi, tapControl as realTap } from "./helpers";

// Paste-anything inbox in the Vault (phase 2, feature 3): links, quotes and ideas become Vault cards.
const SHOTS = "/workspace/ereaders/shots/inbox";
const ARTICLE = "http://127.0.0.1:4799/article.html";
const MISSING = "http://127.0.0.1:4799/nothing-here.html";
test.use({ serviceWorkers: "block" });

const touchy = (page: Page) => page.evaluate(() => navigator.maxTouchPoints > 0);
async function tap(page: Page, locator: Locator) {
  if (await touchy(page)) return realTap(page, locator);
  await locator.click();
}
const label = (name: string) => (name === "chromium" ? "laptop" : name === "webkit-iphone" ? "iphone" : "ipad");
async function paste(field: Locator, text: string) {
  await field.evaluate((node) => node.dispatchEvent(new Event("paste", { bubbles: true })));
  await field.fill(text);
}

test("paste a link, a quote or an idea into the Vault; links can become articles", async ({ page }, info) => {
  test.skip(!["chromium", "webkit-iphone", "ipad-mini"].includes(info.project.name), "laptop, iPhone and iPad cover it");
  test.setTimeout(90_000);
  const calls = await mockAi(page);
  const who = label(info.project.name);
  await page.goto("/");
  await page.evaluate(() => indexedDB.deleteDatabase("vellum"));
  await page.reload();
  await tap(page, page.getByRole("button", { name: "Vault" }));
  await expect(page.getByTestId("vault")).toBeVisible();

  // An idea, typed.
  await tap(page, page.getByTestId("capture-open"));
  await tap(page, page.getByTestId("inbox-open"));
  const field = page.getByTestId("inbox-field");
  await expect(field).toBeFocused();
  await page.keyboard.type("Margins are a conversation with the author");
  await expect(page.getByTestId("inbox-idea")).toHaveAttribute("aria-checked", "true");
  // One field, Logseq style: Enter writes on below; #tags go anywhere in it. There is no comment field.
  await page.keyboard.press("Enter");
  await page.keyboard.type("#attention");
  await expect(field).toHaveValue("Margins are a conversation with the author\n#attention");
  await expect(page.getByTestId("inbox-note")).toHaveCount(0);
  await tap(page, page.getByTestId("inbox-add"));
  await expect(page.getByTestId("capture-toast")).toHaveText("Idea kept");
  const cards = page.getByTestId("inbox-card");
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toHaveAttribute("data-kind", "idea");

  // A quote, pasted with who said it.
  await tap(page, page.getByTestId("capture-open"));
  await tap(page, page.getByTestId("inbox-open"));
  await paste(field, "“Attention is the rarest and purest form of generosity.” — Simone Weil");
  await expect(page.getByTestId("inbox-quote")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("inbox-by")).toHaveText("— Simone Weil");
  await field.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("#att");
  const suggestions = page.getByTestId("inbox").getByTestId("link-suggest");
  await expect(suggestions.getByTestId("suggestion").first()).toContainText("attention");
  await page.screenshot({ path: `${SHOTS}/${who}_quote_composer.png` });
  await tap(page, suggestions.getByTestId("suggestion").first());
  await expect(field).toHaveValue("“Attention is the rarest and purest form of generosity.” — Simone Weil\n\n#attention ");
  await tap(page, page.getByTestId("inbox-add"));
  await expect(page.getByTestId("capture-toast")).toHaveText("Quote kept");
  const quote = page.getByTestId("vault-item").filter({ has: page.locator("[data-kind=quote]") });
  await expect(quote.locator("blockquote")).toContainText("Attention is the rarest and purest form of generosity.");
  await expect(quote.locator("cite")).toHaveText("— Simone Weil");
  // Shared tag: the quote and the idea are connected.
  await expect(quote.getByTestId("connection")).toContainText("Margins are a conversation");

  // A link: its title is read (no AI), then it is saved as an article and kept as a card.
  await tap(page, page.getByTestId("capture-open"));
  await tap(page, page.getByTestId("inbox-open"));
  await paste(field, ARTICLE);
  await expect(page.getByTestId("inbox-link-title")).toHaveText("The Quiet Art of Attention", { timeout: 15_000 });
  await expect(page.getByTestId("inbox-article")).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/${who}_link_preview.png` });
  await tap(page, page.getByTestId("inbox-article"));
  await expect(page.getByTestId("capture-toast")).toHaveText("Saved as an article and kept", { timeout: 20_000 });
  const linkCard = page.getByTestId("vault-item").filter({ has: page.locator("[data-kind=link]") });
  await expect(linkCard.getByTestId("inbox-card-link")).toHaveText("The Quiet Art of Attention");
  await expect(linkCard.getByTestId("inbox-card-link")).toHaveAttribute("href", ARTICLE);
  await expect(linkCard.getByTestId("inbox-read")).toBeVisible();

  // A link that cannot be read is still kept, by its address.
  await tap(page, page.getByTestId("capture-open"));
  await tap(page, page.getByTestId("inbox-open"));
  await paste(field, MISSING);
  await expect(page.getByTestId("inbox-link")).toHaveAttribute("data-state", /ready|failed/, { timeout: 15_000 });
  await expect(page.getByTestId("inbox-article")).toHaveCount(0);
  await tap(page, page.getByTestId("inbox-add"));
  await expect(page.getByTestId("capture-toast")).toHaveText("Link kept");
  await expect(cards).toHaveCount(4);
  const unreadable = page.getByTestId("vault-item").filter({ hasText: "nothing-here.html" });
  await expect(unreadable.getByTestId("inbox-card-article")).toHaveCount(0);

  // They live under Inbox, are found by search and by the Inbox filter.
  const inbox = page.getByTestId("source").filter({ hasText: "Pasted, shared and jotted" });
  await expect(inbox.getByRole("heading", { name: "Inbox" })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/${who}_vault_inbox.png` });
  await page.getByLabel("Search the Vault").fill("Weil");
  await expect(page.getByTestId("vault-item")).toHaveCount(1);
  await page.getByLabel("Search the Vault").fill("");
  expect(calls).toHaveLength(0); // nothing here asks the AI

  // The saved article opens in the reader.
  await tap(page, linkCard.getByTestId("inbox-read"));
  await expect(page.getByTestId("reader")).toHaveAttribute("data-kind", "article", { timeout: 20_000 });
  await expect(page.frameLocator("iframe[data-testid=page]").locator("#flow")).toContainText("The Quiet Art of Attention", { timeout: 20_000 });

  // Dark theme: the inbox, suggestions and Connected to stay legible.
  await tap(page, page.getByRole("button", { name: "Aa" }));
  await tap(page, page.getByTestId("settings").getByRole("radio", { name: "Dark" }));
  await tap(page, page.getByTestId("settings").getByRole("button", { name: "Done" }));
  await tap(page, page.getByRole("button", { name: "Library", exact: true }));
  await tap(page, page.getByRole("button", { name: "Vault" }));
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/${who}_vault_dark.png` });
  await quote.scrollIntoViewIfNeeded();
  await quote.screenshot({ path: `${SHOTS}/${who}_quote_connected_dark.png` });
  await tap(page, page.getByTestId("capture-open"));
  await tap(page, page.getByTestId("inbox-open"));
  await tap(page, field);
  await page.keyboard.type("Second thought");
  await expect(field).toHaveValue("Second thought");
  await page.keyboard.press("Enter");
  await page.keyboard.type("see [[Attention");
  await expect(page.getByTestId("inbox").getByTestId("link-suggest")).toBeVisible();
  await page.waitForTimeout(200);
  await page.screenshot({ path: `${SHOTS}/${who}_composer_suggest_dark.png` });
});
