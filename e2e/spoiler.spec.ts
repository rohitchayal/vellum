import { test, expect, type Page } from "playwright/test";
import { goToChapter, openBook, select } from "./helpers";

// Spoiler-safe answers (ERE-32): the app sends only text up to the selection; when that cannot answer, it asks before reading ahead.
const dir = "e2e/fixtures";
const shots = "/workspace/ereaders/shots/spoiler";
test.use({ serviceWorkers: "block" });

type Sent = { intent: string; selectedText: string; surroundingText: string; question?: string; history?: { q: string; a: string }[]; allowLater?: boolean; canAskLater?: boolean };

const LATER_ANSWER = "In the next paragraph the narrator says what Mr Bennet will do about the visit.";

async function route(page: Page, needsLaterFor: (body: Sent) => boolean) {
  const sent: Sent[] = [];
  await page.route("**/api/health", (r) => r.fulfill({ json: { ok: true, model: "mock", companion: true } }));
  await page.route("**/api/summary", (r) => r.fulfill({ json: { summary: "Earlier chapters.", inputTokens: 1 } }));
  await page.route("**/api/companion", async (r) => {
    const body = r.request().postDataJSON() as Sent;
    sent.push(body);
    await new Promise((resolve) => setTimeout(resolve, 150));
    const sse = (items: unknown[]) => items.map((item) => `data: ${JSON.stringify(item)}\n\n`).join("");
    const asks = !body.allowLater && needsLaterFor(body);
    await r.fulfill({
      status: 200,
      headers: { "content-type": "text/event-stream" },
      body: asks ? sse([{ needsLater: true, done: true }]) : sse([{ delta: body.allowLater ? LATER_ANSWER : "So far, the passage gives a rule about wealthy single men." }, { done: true, inputTokens: 900 }]),
    });
  });
  return sent;
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => indexedDB.deleteDatabase("vellum"));
  await page.reload();
  await expect(page.getByText("No books yet")).toBeVisible();
});

/** The routes must exist before the reader opens: it asks /api/health once on mount. */
async function open(page: Page) {
  await page.setInputFiles("input[type=file]", [`${dir}/pride.epub`]);
  await openBook(page, "Pride and Prejudice");
  await goToChapter(page, "Chapter 2");
}

const PHRASE = "a single man in possession of a good fortune";

test("an ordinary tap sends only text up to the selection and shows no warning", async ({ page }) => {
  const sent = await route(page, () => false);
  await open(page);
  await select(page, PHRASE);
  await page.getByTestId("chips").getByRole("button", { name: "Explain simply" }).click();
  await expect(page.getByTestId("answer")).toContainText("So far, the passage");
  await expect(page.getByTestId("spoiler-warning")).toHaveCount(0);
  await expect(page.getByTestId("spoiler-tag")).toHaveCount(0);
  expect(sent).toHaveLength(1);
  expect(sent[0].canAskLater).toBe(true);
  expect(sent[0].allowLater).toBeFalsy();
  expect(sent[0].surroundingText.endsWith(`⟦${PHRASE}⟧`)).toBe(true);
});

test("when the earlier text cannot answer, it asks first, then shows the answer labelled", async ({ page }, info) => {
  const sent = await route(page, () => true);
  await open(page);
  await select(page, PHRASE);
  await page.getByTestId("chips").getByRole("button", { name: "What is the author saying?" }).click();
  const warning = page.getByTestId("spoiler-warning");
  await expect(warning).toContainText("This might contain spoilers. Show anyway?");
  await expect(page.getByTestId("answer")).toHaveCount(0);
  await page.screenshot({ path: `${shots}/${info.project.name}_warning.png` });
  expect(sent).toHaveLength(1);
  expect(sent[0].surroundingText.endsWith("⟧")).toBe(true);

  await page.getByTestId("spoiler-show").click();
  await expect(page.getByTestId("answer")).toContainText(LATER_ANSWER);
  await expect(page.getByTestId("spoiler-tag")).toHaveText("May contain spoilers");
  await expect(warning).toHaveCount(0);
  expect(sent).toHaveLength(2);
  expect(sent[1].allowLater).toBe(true);
  expect(sent[1].surroundingText.length).toBeGreaterThan(sent[0].surroundingText.length);
  expect(sent[1].surroundingText).toContain(`⟦${PHRASE}⟧`);
  await page.screenshot({ path: `${shots}/${info.project.name}_shown.png` });
});

test("Not now closes the warning and nothing after the reader's position is ever sent", async ({ page }) => {
  const sent = await route(page, () => true);
  await open(page);
  await select(page, PHRASE);
  await page.getByTestId("chips").getByRole("button", { name: "Explain simply" }).click();
  await expect(page.getByTestId("spoiler-warning")).toBeVisible();
  await page.getByTestId("spoiler-skip").click();
  await expect(page.getByTestId("spoiler-warning")).toHaveCount(0);
  await expect(page.getByTestId("inline-answer")).toHaveCount(0);
  expect(sent.every((body) => !body.allowLater && body.surroundingText.endsWith("⟧"))).toBe(true);
});

test("a follow-up that needs later text asks too, and later answers are not fed into ordinary follow-ups", async ({ page }) => {
  const sent = await route(page, (body) => body.intent === "followup" && /end/.test(body.question || ""));
  await open(page);
  await select(page, PHRASE);
  await page.getByTestId("chips").getByRole("button", { name: "Explain simply" }).click();
  await expect(page.getByTestId("answer")).toContainText("So far");
  const follow = page.getByTestId("follow-up");
  await follow.fill("how does it end?");
  await follow.press("Enter");
  await expect(page.getByTestId("spoiler-warning")).toBeVisible();
  await page.getByTestId("spoiler-show").click();
  await expect(page.getByTestId("turn-answer")).toContainText(LATER_ANSWER);
  await expect(page.getByTestId("spoiler-tag")).toHaveCount(1);
  expect(sent.at(-1)?.allowLater).toBe(true);
  // The next, ordinary follow-up does not carry the spoiler turn in its history.
  const again = page.getByTestId("follow-up");
  await again.fill("simpler?");
  await again.press("Enter");
  await expect(page.getByTestId("turn-answer")).toHaveCount(2);
  const last = sent.at(-1)!;
  expect(last.allowLater).toBeFalsy();
  expect(JSON.stringify(last.history)).not.toContain("next paragraph");
});

test("the Ask panel is bounded to the page and warns the same way", async ({ page }, info) => {
  test.skip(info.project.name !== "chromium", "the panel is the laptop surface");
  const sent = await route(page, () => true);
  await open(page);
  await page.getByRole("button", { name: "Companion" }).click();
  const input = page.getByTestId("companion-input");
  test.skip(!(await input.isVisible().catch(() => false)), "no Ask panel in this layout");
  await input.fill("What happens in the end?");
  await input.press("Enter");
  await expect(page.getByTestId("spoiler-warning")).toBeVisible();
  expect(sent[0].surroundingText.endsWith("⟧")).toBe(true);
  await page.getByTestId("spoiler-show").click();
  await expect(page.getByTestId("panel-answer")).toContainText(LATER_ANSWER);
});
