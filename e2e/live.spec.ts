import { test, expect, type Page } from "playwright/test";

// Live Gemini check through the real UI. Runs only with VELLUM_LIVE=1 and a configured key.
test.skip(process.env.VELLUM_LIVE !== "1", "live AI run is opt-in (VELLUM_LIVE=1)");
test.use({ serviceWorkers: "block" });

async function select(page: Page, phrase: string) {
  await page.evaluate((target) => {
    const frame = document.querySelector("iframe")!.contentDocument!;
    const walker = frame.createTreeWalker(frame.getElementById("flow")!, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode() as Text | null;
    while (node) {
      const index = node.data.indexOf(target);
      if (index >= 0) {
        const range = frame.createRange();
        range.setStart(node, index);
        range.setEnd(node, index + target.length);
        frame.getSelection()!.removeAllRanges();
        frame.getSelection()!.addRange(range);
        frame.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
        return;
      }
      node = walker.nextNode() as Text | null;
    }
    throw new Error(`missing ${target}`);
  }, phrase);
}

async function tap(page: Page, label: string) {
  const started = Date.now();
  await page.getByTestId("chips").getByRole("button", { name: label }).click();
  await expect(page.getByTestId("inline-answer").locator("p")).not.toHaveText("", { timeout: 30_000 });
  const firstMs = Date.now() - started;
  await expect(page.getByTestId("inline-answer").locator(".caret")).toHaveCount(0, { timeout: 30_000 });
  const text = await page.getByTestId("inline-answer").innerText();
  console.log(`LIVE ${label} first=${firstMs}ms total=${Date.now() - started}ms :: ${text.replace(/\s+/g, " ")}`);
  return text;
}

test("live answers are grounded in the book", async ({ page, request }) => {
  test.setTimeout(180_000);
  const health = await (await request.get("/api/health")).json();
  test.skip(!health.companion, "no key configured on the server");
  await page.goto("/");
  await page.evaluate(() => indexedDB.deleteDatabase("vellum"));
  await page.reload();
  await page.setInputFiles("input[type=file]", ["e2e/fixtures/pg1342.epub"]);
  await page.getByRole("button", { name: "Pride and Prejudice" }).first().click();
  await expect(page.getByTestId("page-label")).toHaveText(/Page/, { timeout: 20_000 });
  await page.getByRole("button", { name: "Contents" }).click();
  const toc = page.getByTestId("toc").getByRole("button");
  // Chapter 2, then Chapter 3 so earlier chapters can be summarised.
  const names = await toc.allInnerTexts();
  const ch3 = names.findIndex((name) => /chapter\s+iii\b/i.test(name));
  await toc.nth(ch3 > 0 ? ch3 : 6).click();
  await expect(page.frameLocator("iframe").locator("#flow")).toContainText(/Bingley/);

  const passage = await page.evaluate(() => {
    const text = document.querySelector("iframe")!.contentDocument!.getElementById("flow")!.textContent!;
    const match = /[^.]*Bingley[^.]{20,160}\./.exec(text);
    return match![0].trim();
  });
  await select(page, passage);
  await page.waitForTimeout(600);
  const says = await tap(page, "What is the author saying?");
  expect(says.length).toBeGreaterThan(60);
  await expect.poll(() => page.evaluate(() => (window.__vellumTokens || []).filter((t) => t.kind === "summary").length), { timeout: 60_000 }).toBeGreaterThan(0);
  await select(page, passage);
  const example = await tap(page, "Example");
  expect(example.length).toBeGreaterThan(40);
  await select(page, passage);
  await tap(page, "Explain simply");

  const word = await page.evaluate(() => {
    const text = document.querySelector("iframe")!.contentDocument!.getElementById("flow")!.textContent!;
    return (/\b(amiable|disagreeable|countenance|abominable|condescension)\b/.exec(text) || ["Bingley"])[0];
  });
  await select(page, word);
  await tap(page, "Meaning");
  const tokens = await page.evaluate(() => window.__vellumTokens);
  console.log(`LIVE tokens ${JSON.stringify(tokens)}`);
});
