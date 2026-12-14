import { test, expect, type Locator, type Page } from "playwright/test";
import { bringIntoView, goToChapter, mockAi, openBook, saveVaultComment, select, tapControl as realTap } from "./helpers";

// #tag and [[link]] autocomplete in comments, and "Connected to" on Vault cards (phase 2, feature 2).
const SHOTS = "/workspace/ereaders/shots/links";
test.use({ serviceWorkers: "block" });

const touchy = (page: Page) => page.evaluate(() => navigator.maxTouchPoints > 0);
async function tap(page: Page, locator: Locator) {
  if (await touchy(page)) return realTap(page, locator);
  await locator.click();
}
const label = (info: { project: { name: string } }) => info.project.name === "chromium" ? "laptop" : info.project.name === "webkit-iphone" ? "iphone" : "ipad";

async function keepPassage(page: Page, chapter: string, phrase: string) {
  await goToChapter(page, chapter);
  await bringIntoView(page, phrase);
  await select(page, phrase);
  await tap(page, page.getByTestId("chips").getByRole("button", { name: "Save to Vault" }));
  await expect(page.getByTestId("saved")).toBeVisible();
}

test("comments suggest #tags, cards and concepts; the Vault shows what is connected", async ({ page }, info) => {
  test.skip(!["chromium", "webkit-iphone", "ipad-mini"].includes(info.project.name), "laptop, iPhone and iPad cover it");
  test.setTimeout(120_000);
  const calls = await mockAi(page);
  await page.goto("/");
  await page.evaluate(() => indexedDB.deleteDatabase("vellum"));
  await page.reload();
  await page.setInputFiles("input[type=file]", ["e2e/fixtures/pride.epub"]);
  await openBook(page, "Pride and Prejudice");

  // First card, tagged.
  await keepPassage(page, "Chapter 2", "Chapter 2, passage 1");
  const comment = page.getByTestId("comment");
  await tap(page, comment);
  // Focusing the comment opens the note sheet; the lifted finger must not press a chip that moved under it.
  await page.waitForTimeout(400);
  expect(calls).toHaveLength(0);
  await page.keyboard.type("The opening irony #attention");
  await tap(page, page.getByTestId("note-done"));
  await expect(page.getByTestId("chips")).toHaveCount(0);

  // Second card: #att offers #attention, [[Chapter 2 offers the first card. Picked with a real tap.
  await keepPassage(page, "Chapter 3", "Chapter 3, passage 1");
  await tap(page, comment);
  await page.keyboard.type("Echoes #att");
  const list = page.getByTestId("link-suggest");
  await expect(list).toBeVisible();
  await expect(list.getByTestId("suggestion").first()).toContainText("attention");
  await expect(list.getByTestId("suggestion").first()).toContainText("1 card");
  await tap(page, list.getByTestId("suggestion").first());
  await expect(comment).toHaveValue("Echoes #attention ");
  await expect(comment).toBeFocused();
  await page.keyboard.type("see [[Chapter 2");
  await expect(list).toBeVisible();
  const cardOption = list.locator("[data-kind=card]").filter({ hasText: "Chapter 2, passage 1" });
  await expect(cardOption).toBeVisible();
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${SHOTS}/${label(info)}_reader_suggest.png` });
  await tap(page, cardOption);
  await expect(comment).toHaveValue("Echoes #attention see [[Chapter 2, passage 1]] ");
  await expect(list).toHaveCount(0);
  // Keyboard: a fresh concept, chosen with Enter (Enter picks, it does not close the note).
  await page.keyboard.type("[[Slow reading");
  await expect(list.getByTestId("suggestion").last()).toContainText("New concept");
  await page.waitForTimeout(200);
  await page.screenshot({ path: `${SHOTS}/${label(info)}_reader_new_concept.png` });
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  const before = await list.locator("[aria-selected=true]").textContent();
  await page.keyboard.press("Enter");
  await expect(comment).toBeVisible();
  expect(before).toContain("Slow reading");
  await expect(comment).toHaveValue("Echoes #attention see [[Chapter 2, passage 1]] [[Slow reading]] ");
  await tap(page, page.getByTestId("note-done"));
  // Picking suggestions never asks the AI (a stray tap through to a chip would).
  await page.waitForTimeout(300);
  expect(calls).toHaveLength(0);

  // The Vault: comments show tappable tags and links; both cards list each other under "Connected to".
  await tap(page, page.getByRole("button", { name: "Library", exact: true }));
  await tap(page, page.getByRole("button", { name: "Vault" }));
  const first = page.getByTestId("vault-item").filter({ hasText: "The opening irony" });
  const second = page.getByTestId("vault-item").filter({ hasText: "Echoes" });
  await expect(first.getByTestId("connected")).toContainText("Chapter 3, passage 1");
  await expect(first.getByTestId("connection")).toContainText("#attention");
  await expect(second.getByTestId("connected")).toContainText("Chapter 2, passage 1");
  await expect(second.getByTestId("comment-link").first()).toHaveText("Chapter 2, passage 1");
  await page.screenshot({ path: `${SHOTS}/${label(info)}_vault_connected.png`, fullPage: false });
  // Tapping the link brings its card into view and marks it briefly.
  await tap(page, second.getByTestId("comment-link").first());
  await expect(first).toHaveClass(/focused/);
  await expect(first).toBeInViewport();

  // Vault editor: a third card's comment can use the concept; it then connects through it.
  await tap(page, first.getByTestId("card-more"));
  await tap(page, first.getByRole("button", { name: "Edit comment" }));
  const editor = page.getByLabel("Comment");
  await editor.press("End");
  await page.keyboard.type(" [[slow");
  const vaultList = page.getByTestId("link-suggest");
  await expect(vaultList.locator("[data-kind=concept]").first()).toContainText("Slow reading");
  await page.screenshot({ path: `${SHOTS}/${label(info)}_vault_suggest.png` });
  await tap(page, vaultList.locator("[data-kind=concept]").first());
  await expect(editor).toHaveValue("The opening irony #attention [[Slow reading]] ");
  await saveVaultComment(page, first);
  await expect(first.getByTestId("connection")).toContainText("[[Slow reading]]");
  // A tag in a comment opens its page (v50), with the two tagged cards linked on it.
  await tap(page, first.getByTestId("comment-tag"));
  await expect(page.getByTestId("tag-page")).toBeVisible();
  await expect(page.getByTestId("page-card")).toHaveCount(2);
  await page.goBack();
  await expect(page.getByTestId("vault")).toBeVisible();
  // The same in the dark.
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/${label(info)}_vault_connected_dark.png` });
});
