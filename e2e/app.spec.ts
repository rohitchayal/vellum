import { test, expect } from "playwright/test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { makeEpub } from "../tests/fixture";

const dir = "e2e/fixtures";
mkdirSync(dir, { recursive: true });
writeFileSync(`${dir}/pride.epub`, makeEpub({ title: "Pride and Prejudice", author: "Jane Austen", chapters: 4 }));
writeFileSync(`${dir}/frank.epub`, makeEpub({ title: "Frankenstein", author: "Mary Shelley", chapters: 2 }));
writeFileSync(`${dir}/long.epub`, makeEpub({ title: "Middlemarch", author: "George Eliot", chapters: 24 }));

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => indexedDB.deleteDatabase("vellum"));
  await page.reload();
  await expect(page.getByText("No books yet")).toBeVisible();
});

test("library, reader, and companion chips", async ({ page }, info) => {
  await page.setInputFiles("input[type=file]", [`${dir}/pride.epub`, `${dir}/frank.epub`, `${dir}/long.epub`]);
  await expect(page.getByRole("button", { name: "Pride and Prejudice" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Frankenstein" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Middlemarch" })).toBeVisible();
  await expect(page.getByTestId("pile")).toBeVisible();

  const book = page.getByRole("button", { name: "Pride and Prejudice" });
  await book.hover();
  if (info.project.name !== "webkit-iphone") await expect(page.getByTestId("loupe")).toBeVisible();

  await page.getByRole("button", { name: "Covers" }).click();
  await expect(page.getByTestId("covers")).toBeVisible();
  await page.getByRole("button", { name: "Piles" }).click();

  const opened = Date.now();
  await book.click();
  await expect(page.getByTestId("reader")).toBeVisible();
  await expect(page.getByTestId("page-label")).toHaveText(/Page 1/, { timeout: 15_000 });
  const openMs = await page.evaluate(() => window.__vellumPerf?.openMs || Date.now() - opened);
  expect(openMs).toBeLessThan(4000);

  await page.keyboard.press("ArrowRight");
  await expect(page.getByTestId("page-label")).not.toHaveText("Opening");
  const turnMs = await page.evaluate(() => window.__vellumPerf?.turnMs ?? 0);
  expect(turnMs).toBeLessThan(80);

  await page.getByRole("button", { name: "Contents" }).click();
  await expect(page.getByTestId("toc")).toBeVisible();
  await page.getByTestId("toc").getByRole("button", { name: "Chapter 2" }).click();
  await expect(page.getByText("Chapter 2").first()).toBeVisible();

  await page.getByRole("button", { name: "Aa" }).click();
  await page.getByRole("radio", { name: "Dark" }).click();
  await expect(page.getByTestId("reader")).toHaveAttribute("data-theme", "dark");
  await page.getByRole("radio", { name: "Paper" }).click();
  await expect(page.getByTestId("reader")).toHaveAttribute("data-theme", "sepia");
  await page.getByTestId("settings").getByRole("radio", { name: "Light", exact: true }).click();
  await page.getByTestId("settings").getByRole("button", { name: "Done" }).click();
  await expect(page.getByTestId("settings")).toHaveCount(0);

  await expect(page.locator(".chapter")).toHaveText("Chapter 2");
  await expect(page.getByTestId("page-label")).toHaveText(/Page/);
  await page.reload();
  await expect(page.locator(".chapter")).toHaveText("Chapter 2", { timeout: 15_000 });
  await expect(page.getByTestId("page-label")).toHaveText(/Page/);

  await select(page, "acknowledged");
  await expect(page.getByTestId("chips").getByRole("button", { name: "Meaning" })).toBeVisible();
  await expect(page.getByTestId("chips").getByRole("button", { name: "Synonyms" })).toBeVisible();
  await expect(page.getByTestId("inline-answer")).toHaveCount(0); // nothing is answered before a tap
  await page.getByTestId("chips").getByRole("button", { name: "Meaning" }).click();
  await expect(page.getByTestId("answer").first()).toContainText(/accepted|admit|receipt/i);

  await select(page, "truth universally acknowledged");
  await expect(page.getByTestId("chips").getByRole("button", { name: "What is the author saying?" })).toBeVisible();
  await expect(page.getByTestId("chips").getByRole("button", { name: "Explain simply" })).toBeVisible();
  await page.getByTestId("chips").getByRole("button", { name: "Explain simply" }).click();
  await expect(page.getByTestId("answer").first()).toContainText("AI not configured");
  await page.getByTestId("chips").getByRole("button", { name: "Save to Vault" }).click();
  await expect(page.getByTestId("saved")).toBeVisible();
  await page.getByRole("button", { name: "Highlights" }).click();
  await expect(page.getByTestId("highlights")).toContainText("truth universally acknowledged");
  const perf = await page.evaluate(() => window.__vellumPerf);
  console.log(`PERF ${info.project.name} ${JSON.stringify({ openMs, turnMs, ...perf })}`);
});

test("loupe magnifies the spine under a drag", async ({ page }, info) => {
  test.skip(info.project.name !== "webkit-iphone", "press-and-drag is checked on iPhone WebKit");
  await page.setInputFiles("input[type=file]", [`${dir}/pride.epub`, `${dir}/frank.epub`, `${dir}/long.epub`]);
  await page.waitForFunction(() => document.querySelectorAll("[data-testid=book]").length >= 3);
  const pride = page.getByRole("button", { name: "Pride and Prejudice" });
  await pride.scrollIntoViewIfNeeded();
  const box = await pride.boundingBox();
  if (!box) throw new Error("missing book");
  const x = box.x + Math.min(120, box.width * 0.34);
  const y = box.y + box.height * 0.62;
  await page.mouse.move(x, y);
  await page.mouse.down();
  const loupe = page.getByTestId("loupe");
  await expect(loupe).toBeVisible();
  await expect(loupe).toContainText("Pride and Prejudice");
  const grown = await page.evaluate(() => {
    const lens = document.querySelector<HTMLElement>("[data-testid=loupe]")!.getBoundingClientRect();
    const face = document.querySelector<HTMLElement>(".book.out")!.getBoundingClientRect();
    const books = [...document.querySelectorAll<HTMLElement>("[data-testid=book]")].map((node) => node.getBoundingClientRect());
    const coversBook = books.some((rect) => lens.bottom > rect.top + 4 && lens.top < rect.bottom - 4 && lens.right > rect.left + 4 && lens.left < rect.right - 4);
    return { lens: lens.height, face: face.height, coversBook, round: Math.abs(lens.width - lens.height) < 2 };
  });
  expect(grown.lens).toBeGreaterThan(grown.face * 1.45);
  expect(grown.coversBook).toBe(false);
  expect(grown.round).toBe(true); // the round lens of the approved mockup
  await page.mouse.move(x, Math.max(24, y - box.height - 28), { steps: 12 });
  await expect(loupe).toContainText(/Frankenstein|Middlemarch/);
  await expect(loupe).toBeVisible();
  await page.mouse.up();
});

test("opens a Project Gutenberg EPUB", async ({ page }) => {
  const dest = `${dir}/pg1342.epub`;
  if (!existsSync(dest)) {
    const response = await fetch("https://aleph.pglaf.org/cache/epub/1342/pg1342.epub");
    if (!response.ok) test.skip(true, "Project Gutenberg mirror was unreachable");
    writeFileSync(dest, Buffer.from(await response.arrayBuffer()));
  }
  await page.setInputFiles("input[type=file]", [dest]);
  const book = page.getByRole("button", { name: "Pride and Prejudice" });
  await expect(book).toBeVisible({ timeout: 20_000 });
  await book.dispatchEvent("pointerdown");
  await expect(page.getByTestId("loupe")).toBeVisible();
  await expect(page.getByTestId("loupe")).toContainText("Pride and Prejudice");
  const opened = Date.now();
  await book.click();
  await expect(page.getByTestId("reader")).toBeVisible();
  await expect(page.getByTestId("page-label")).toHaveText(/Page/, { timeout: 20_000 });
  const openMs = await page.evaluate(() => window.__vellumPerf?.openMs || Date.now() - opened);
  expect(openMs).toBeLessThan(4000);
  await page.getByRole("button", { name: "Contents" }).click();
  const toc = page.getByTestId("toc");
  await expect(toc).toBeVisible();
  const entries = toc.getByRole("button");
  expect(await entries.count()).toBeGreaterThan(3);
  await entries.nth(3).click();
  await expect(page.frameLocator("iframe").locator("#flow")).toContainText(/[A-Za-z]{5,}/);
  console.log(`GUTENBERG openMs ${openMs}`);
});

async function select(page: import("playwright").Page, phrase: string) {
  await page.locator("iframe").first().waitFor();
  await page.evaluate((target) => {
    const frame = document.querySelector("iframe")!.contentDocument!;
    const root = frame.getElementById("flow")!;
    const walker = frame.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode() as Text | null;
    const lower = target.toLowerCase();
    while (node) {
      const index = node.data.toLowerCase().indexOf(lower);
      if (index >= 0) {
        const range = frame.createRange();
        range.setStart(node, index);
        range.setEnd(node, index + target.length);
        const selection = frame.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        frame.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
        return;
      }
      node = walker.nextNode() as Text | null;
    }
    throw new Error(`missing phrase ${target}`);
  }, phrase);
}

test("piles are painted spines and the loupe magnifies the book under the finger", async ({ page }) => {
  await page.setInputFiles("input[type=file]", [`${dir}/pride.epub`, `${dir}/frank.epub`, `${dir}/long.epub`]);
  await expect(page.getByTestId("book")).toHaveCount(3);
  await expect.poll(() => page.evaluate(() => [...document.querySelectorAll<HTMLCanvasElement>("[data-testid=book] canvas")].every((c) => c.dataset.painted === "1" && c.width > 0))).toBe(true);
  // every spine shows its own title: the painted pixels differ from book to book
  const prints = await page.evaluate(() => [...document.querySelectorAll<HTMLCanvasElement>("[data-testid=book] canvas")].map((c) => c.toDataURL().length));
  expect(new Set(prints).size).toBe(3);

  const book = page.getByRole("button", { name: "Frankenstein" });
  const box = (await book.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  const loupe = page.getByTestId("loupe");
  await expect(loupe).toBeVisible();
  const lens = (await loupe.boundingBox())!;
  expect(lens.y + lens.height).toBeLessThanOrEqual(box.y + 2); // above the book, not over it
  // the lens is drawn: it holds more than the plain background colour
  const colours = await page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>("[data-testid=loupe] canvas")!;
    const data = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
    const seen = new Set<number>();
    for (let i = 0; i < data.length; i += 4 * 97) seen.add((data[i] >> 4) * 256 + (data[i + 1] >> 4) * 16 + (data[i + 2] >> 4));
    return seen.size;
  });
  expect(colours).toBeGreaterThan(20);
  await page.mouse.move(box.x + box.width / 2 + 60, box.y - 200);
  await page.mouse.up();
  await expect(loupe).toBeHidden();
  await expect(page.getByTestId("library")).toBeVisible();

  await page.getByRole("switch", { name: "Show covers" }).click();
  await expect(page.getByTestId("covers")).toBeVisible();
  await page.getByRole("switch", { name: "Show covers" }).click();
  await expect(page.getByTestId("pile")).toBeVisible();
});

test("companion answers from Gemini when a key is configured", async ({ page, request }) => {
  const health = await request.get("/api/health");
  const body = await health.json();
  test.skip(!body.companion, "VELLUM_GEMINI_API_KEY and GEMINI_API_KEY are not set");
  await page.setInputFiles("input[type=file]", [`${dir}/pride.epub`]);
  await page.getByRole("button", { name: "Pride and Prejudice" }).click();
  await expect(page.getByTestId("page-label")).toHaveText(/Page 1/, { timeout: 15_000 });
  await select(page, "truth universally acknowledged");
  await page.getByTestId("chips").getByRole("button", { name: "What is the author saying?" }).click();
  await expect(page.getByTestId("answer").first()).not.toHaveText("", { timeout: 30_000 });
  const answer = await page.getByTestId("answer").first().innerText();
  expect(answer.length).toBeGreaterThan(40);
  expect(answer.toLowerCase()).toMatch(/austen|wife|fortune|marriage|neighbour|neighbor|social|truth|daughter/);
});
