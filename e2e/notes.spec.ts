import { test, expect, type Page } from "playwright/test";
import { FOLLOW_ANSWER, goToChapter, mockAi, openBook, select } from "./helpers";
import { draw, wordStrokes } from "./pen";

const dir = "e2e/fixtures";
const shots = "/workspace/ereaders/shots";
test.use({ serviceWorkers: "block" });

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => indexedDB.deleteDatabase("vellum"));
  await page.reload();
  await expect(page.getByText("No books yet")).toBeVisible();
});

const isPad = (name: string) => name.startsWith("ipad");

async function stored(page: Page) {
  return page.evaluate(() => new Promise<{ note?: string; answer?: { label: string; text: string }; thread?: { q: string; a: string }[]; ink?: { strokes: string[]; text?: string } }[]>((resolve) => {
    const open = indexedDB.open("vellum");
    open.onsuccess = () => {
      const request = open.result.transaction("highlights").objectStore("highlights").getAll();
      request.onsuccess = () => resolve(request.result);
    };
  }));
}

test("Save to Vault is a chip; it keeps the answer, its follow-ups and the reader's comment", async ({ page }, info) => {
  const calls = await mockAi(page);
  await page.setInputFiles("input[type=file]", [`${dir}/pride.epub`]);
  await openBook(page, "Pride and Prejudice");
  await goToChapter(page, "Chapter 2");
  const phrase = "a single man in possession of a good fortune";
  await select(page, phrase);
  const pop = page.getByTestId("chips");
  // The save action sits with the questions, as a chip.
  await expect(pop.locator(".pop-chips").getByRole("button", { name: "Save to Vault" })).toBeVisible();

  await pop.getByRole("button", { name: "Explain simply" }).click();
  await expect(page.getByTestId("answer")).toContainText("Austen opens with irony");
  await expect(page.getByTestId("answer").locator(".caret")).toHaveCount(0);

  // A clarifying follow-up, typed under the answer, streams inline with the same passage and the earlier turn.
  const follow = page.getByTestId("follow-up");
  await expect(follow).toBeVisible();
  await follow.fill("simpler?");
  await follow.press("Enter");
  await expect(page.getByTestId("turn-answer")).toContainText(FOLLOW_ANSWER);
  const last = calls[calls.length - 1];
  expect(last.intent).toBe("followup");
  expect(last.question).toBe("simpler?");
  expect(last.history).toEqual([{ q: "Explain simply", a: expect.stringContaining("Austen opens with irony") }]);
  expect(last.surroundingText).toContain("⟦");

  await pop.getByRole("button", { name: "Save to Vault" }).click();
  await expect(page.getByTestId("saved")).toBeVisible();
  const comment = page.getByLabel("Comment");
  await comment.fill("The narrator is teasing the families #irony");
  await comment.press("Enter");
  if (info.project.name === "ipad-mini") await page.screenshot({ path: `${shots}/ipad_mini_saved_comment.png` });
  await expect.poll(async () => (await stored(page))[0]?.note).toBe("The narrator is teasing the families #irony");
  const [kept] = await stored(page);
  expect(kept.answer?.label).toBe("Explain simply");
  expect(kept.answer?.text).toContain("Austen opens with irony");
  expect(kept.thread).toEqual([{ q: "simpler?", a: FOLLOW_ANSWER }]);

  // The Vault shows all of it, and search reaches the comment, the answer and the follow-up.
  // (On touch, Enter in the note sheet is ✓ and has already closed it; Escape would leave the book.)
  if (await page.getByTestId("chips").count()) await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /Library/ }).first().click();
  await page.getByRole("button", { name: "Vault" }).click();
  const item = page.getByTestId("vault-item");
  await expect(item).toHaveCount(1);
  await expect(item).toContainText("teasing the families");
  await expect(item.locator("summary")).toHaveText("Explain simply");
  await item.locator("summary").click();
  await expect(item).toContainText("simpler?");
  await expect(item).toContainText("Put simply");
  const search = page.getByLabel("Search the Vault");
  for (const query of ["teasing", "ambitous", "whatever he thinks", "#irony", "pride prejud"]) {
    await search.fill(query);
    await expect(item, query).toHaveCount(1);
  }
  await search.fill("teasing");
  await expect(item.locator("mark").first()).toHaveText(/teasing/i);
  await search.fill("zebra");
  await expect(page.getByTestId("no-results")).toBeVisible();

  // Comments stay editable in the Vault.
  await search.fill("");
  await item.getByTestId("card-more").click();
  await item.getByRole("button", { name: "Edit comment" }).click();
  await item.getByLabel("Comment").fill("Edited later #irony #opening");
  await item.getByRole("button", { name: "Save", exact: true }).click();
  await expect(item.getByTestId("item-comment")).toHaveText("Edited later #irony #opening");
  await page.getByTestId("vault-filter").click();
  await page.getByTestId("tag-chip").filter({ hasText: "#opening" }).first().click();
  await expect(item).toHaveCount(1);
});

test("Vault search: filters, keyboard and jump back", async ({ page }) => {
  await mockAi(page);
  await page.setInputFiles("input[type=file]", [`${dir}/pride.epub`, `${dir}/frank.epub`]);
  await openBook(page, "Pride and Prejudice");
  await goToChapter(page, "Chapter 2");
  await select(page, "a single man in possession of a good fortune");
  await page.getByTestId("chips").getByRole("button", { name: "Save to Vault" }).click();
  await page.getByLabel("Comment").fill("money and marriage");
  await page.getByLabel("Comment").press("Enter");
  await select(page, "must be in want of a wife");
  await page.getByTestId("chips").getByRole("button", { name: "Save to Vault" }).click();
  await expect(page.getByTestId("saved")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /Library/ }).first().click();
  await page.getByRole("button", { name: "Vault" }).click();
  await expect(page.getByTestId("vault-item")).toHaveCount(2);

  await page.getByTestId("vault-filter").click();
  await page.getByRole("button", { name: "Comments" }).click();
  await expect(page.getByTestId("vault-item")).toHaveCount(1);
  await page.getByRole("button", { name: "Comments" }).click();
  await page.getByRole("button", { name: "Handwriting" }).click();
  await expect(page.getByTestId("no-results")).toBeVisible();
  await page.getByRole("button", { name: "Handwriting" }).click();

  // Keyboard: / focuses search, arrows move, Enter opens at the passage.
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("/");
  await expect(page.getByLabel("Search the Vault")).toBeFocused();
  await page.keyboard.type("wife");
  await expect(page.getByTestId("vault-item")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("reader")).toBeVisible();
  await expect(page.getByTestId("reader")).toHaveAttribute("data-flash", /.+/);
});

test("Apple Pencil: write on a kept passage; palm and finger do not draw; handwriting is read and searchable", async ({ page }, info) => {
  const calls = await mockAi(page, { ocr: "lighthouse" });
  const ocr = (calls as unknown as { ocr: { image: string }[] }).ocr;
  await page.setInputFiles("input[type=file]", [`${dir}/pride.epub`]);
  await openBook(page, "Pride and Prejudice");
  await goToChapter(page, "Chapter 2");
  const phrase = "a single man in possession of a good fortune";
  await select(page, phrase);
  await page.getByTestId("chips").getByRole("button", { name: "Save to Vault" }).click();
  await expect(page.getByTestId("saved")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("chips")).toHaveCount(0);

  const line = await page.evaluate((target) => {
    const frame = document.querySelector("iframe")!;
    const doc = frame.contentDocument!;
    const walker = doc.createTreeWalker(doc.getElementById("flow")!, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      const at = node.data.indexOf(target);
      if (at < 0) continue;
      const range = doc.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + target.length);
      const rect = range.getClientRects()[0];
      const box = frame.getBoundingClientRect();
      return { left: box.left + rect.left, top: box.top + rect.top, bottom: box.top + rect.bottom };
    }
    return null;
  }, phrase);
  expect(line).not.toBeNull();

  // A finger near the passage does nothing special: no writing surface (a long sideways drag would turn the page).
  await draw(page, [[[line!.left + 20, line!.bottom + 12, 0.5], [line!.left + 25, line!.bottom + 15, 0.5]]], { type: "touch", firstInFrame: true });
  await expect(page.getByTestId("ink-session")).toHaveCount(0);

  // Pencil just under the kept line starts a note there; the word continues on the writing surface.
  const strokes = wordStrokes("NOTE", line!.left + 10, line!.bottom + 8, 34);
  await draw(page, strokes.slice(0, 1), { type: "pen", firstInFrame: true });
  await expect(page.getByTestId("ink-session")).toBeVisible();
  await draw(page, strokes.slice(1), { type: "pen" });
  // A resting palm (touch) while writing leaves no mark.
  await draw(page, [[[line!.left + 200, line!.bottom + 120, 0.5], [line!.left + 260, line!.bottom + 160, 0.5]]], { type: "touch" });
  if (isPad(info.project.name)) await page.screenshot({ path: `${shots}/${info.project.name.replace(/-/g, "_")}_pencil_writing.png` });
  await page.getByTestId("ink-done").click();
  await expect(page.getByTestId("ink-session")).toHaveCount(0);

  await expect.poll(async () => (await stored(page))[0]?.ink?.strokes.length).toBe(strokes.length);
  await expect.poll(async () => (await stored(page))[0]?.ink?.text).toBe("lighthouse");
  expect(ocr).toHaveLength(1);
  expect(Buffer.from(ocr[0].image, "base64").subarray(1, 4).toString()).toBe("PNG");
  const bytes = JSON.stringify((await stored(page))[0].ink).length;
  console.log(`INK ${info.project.name} strokes=${strokes.length} points=${strokes.flat().length} storedBytes=${bytes}`);
  expect(bytes).toBeLessThan(6000);

  // Drawn back beside the passage on the page.
  await expect(page.getByTestId("ink-mark")).toHaveCount(1);
  const mark = (await page.getByTestId("ink-mark").boundingBox())!;
  expect(Math.abs(mark.y - line!.top)).toBeLessThan(4);
  if (isPad(info.project.name)) await page.screenshot({ path: `${shots}/${info.project.name.replace(/-/g, "_")}_pencil_margin.png` });

  // In the Vault: the strokes, the recognised text (correctable), and search by it.
  await page.getByRole("button", { name: /Library/ }).first().click();
  await page.getByRole("button", { name: "Vault" }).click();
  const item = page.getByTestId("vault-item");
  await expect(item.getByTestId("item-ink").locator("path")).toHaveCount(strokes.length);
  await expect(item.getByTestId("ink-text")).toHaveText("lighthouse");
  await page.getByLabel("Search the Vault").fill("lighthous");
  await expect(item).toHaveCount(1);
  await page.getByLabel("Search the Vault").fill("");
  await item.getByRole("button", { name: "Correct" }).click();
  await item.getByLabel("Handwriting text").fill("note");
  await item.getByLabel("Handwriting text").press("Enter");
  await expect(item.getByTestId("ink-text")).toHaveText("note");
  await page.getByLabel("Search the Vault").fill("note");
  await expect(item).toHaveCount(1);
  if (isPad(info.project.name)) await page.screenshot({ path: `${shots}/${info.project.name.replace(/-/g, "_")}_vault_handwriting.png` });
  expect((await stored(page))[0].ink?.text).toBe("note");
});
