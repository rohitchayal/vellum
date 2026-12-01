import { chromium, webkit, devices } from "playwright";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync, copyFileSync } from "node:fs";
import { makeEpub } from "../tests/fixture.ts";

mkdirSync("e2e/fixtures", { recursive: true });
mkdirSync("shots", { recursive: true });
writeFileSync("e2e/fixtures/pride.epub", makeEpub({ title: "Pride and Prejudice", author: "Jane Austen", chapters: 3 }));
writeFileSync("e2e/fixtures/frank.epub", makeEpub({ title: "Frankenstein", author: "Mary Shelley", chapters: 2 }));
writeFileSync("e2e/fixtures/long.epub", makeEpub({ title: "Middlemarch", author: "George Eliot", chapters: 8 }));
const pileBooks = [
  "e2e/fixtures/pride.epub",
  ...[84, 2701, 1260, 768, 1400, 1661, 11, 98, 345, 174, 46].map((id) => `/tmp/gutenberg/pg${id}.epub`),
].filter((file) => existsSync(file));

const server = spawn("node", ["dist-server/index.js"], {
  env: { ...process.env, NODE_ENV: "production", PORT: "4731" },
  stdio: "ignore",
});
await new Promise((resolve) => setTimeout(resolve, 600));

const targets = [
  { name: "desktop", browserType: chromium, context: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 } },
  { name: "phone", browserType: webkit, context: { ...devices["iPhone 14"], deviceScaleFactor: 2 } },
];

for (const target of targets) {
  const browser = await target.browserType.launch();
  const context = await browser.newContext(target.context);
  const page = await context.newPage();
  const shot = (file) => page.screenshot({ path: `shots/${target.name}_${file}.png` });
  await page.goto("http://127.0.0.1:4731/");
  await page.evaluate(() => indexedDB.deleteDatabase("vellum"));
  await page.reload();
  await page.getByText("No books yet").waitFor();
  await shot("empty");
  await page.setInputFiles("input[type=file]", pileBooks);
  await page.waitForFunction((count) => document.querySelectorAll("[data-testid=book]").length >= count, pileBooks.length, { timeout: 60_000 });
  await shot("piles");
  const book = page.getByRole("button", { name: "Pride and Prejudice" });
  await book.evaluate((element) => element.scrollIntoView({ block: "center", inline: "center" }));
  const box = await book.boundingBox();
  const x = box.x + Math.min(140, box.width * 0.32);
  const y = box.y + box.height * 0.62;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.getByTestId("loupe").waitFor();
  await page.waitForTimeout(280);
  await shot("loupe");
  await page.mouse.move(x + 30, y);
  await page.mouse.up();
  await page.getByRole("button", { name: "Covers" }).click();
  await shot("covers");
  await book.click();
  await page.getByTestId("page-label").getByText(/Page/).waitFor();
  await shot("reader_light");
  await page.getByRole("button", { name: "Aa" }).click();
  await page.getByTestId("settings").getByRole("button", { name: "sepia", exact: true }).click();
  await waitPaper(page, "243, 228, 204");
  await shot("reader_sepia");
  await page.getByTestId("settings").getByRole("button", { name: "dark", exact: true }).click();
  await waitPaper(page, "20, 19, 17");
  await shot("reader_dark");
  await page.getByTestId("settings").getByRole("button", { name: "light", exact: true }).click();
  await waitPaper(page, "247, 245, 240");
  await page.getByRole("button", { name: "Aa" }).click();
  await select(page, "acknowledged");
  await page.getByTestId("answer").getByText(/generally accepted/i).waitFor();
  await shot("companion_word");
  await select(page, "truth universally acknowledged");
  await shot("companion_passage");
  await page.getByTestId("chips").getByRole("button", { name: "Save highlight" }).click();
  await page.getByRole("button", { name: "Highlights" }).click();
  await page.getByTestId("highlights").waitFor();
  await shot("highlights");
  await browser.close();
}
server.kill();
mkdirSync("/opt/cursor/artifacts", { recursive: true });
for (const file of ["desktop_empty", "desktop_piles", "desktop_loupe", "desktop_covers", "desktop_reader_light", "desktop_reader_sepia", "desktop_reader_dark", "desktop_companion_word", "desktop_companion_passage", "desktop_highlights", "phone_empty", "phone_piles", "phone_loupe", "phone_covers", "phone_reader_light", "phone_reader_sepia", "phone_reader_dark", "phone_companion_word", "phone_companion_passage", "phone_highlights"]) {
  copyFileSync(`shots/${file}.png`, `/opt/cursor/artifacts/app_${file}.png`);
}

async function waitPaper(page, rgb) {
  await page.waitForFunction((color) => {
    const body = document.querySelector("iframe")?.contentDocument?.body;
    return body ? getComputedStyle(body).backgroundColor.includes(color) : false;
  }, rgb);
}

async function select(page, phrase) {
  await page.locator("iframe").first().waitFor();
  await page.evaluate((target) => {
    const frame = document.querySelector("iframe").contentDocument;
    const root = frame.getElementById("flow");
    const walker = frame.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    const lower = target.toLowerCase();
    while (node) {
      const index = node.data.toLowerCase().indexOf(lower);
      if (index >= 0) {
        const range = frame.createRange();
        range.setStart(node, index);
        range.setEnd(node, index + target.length);
        const selection = frame.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        frame.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
        return;
      }
      node = walker.nextNode();
    }
    throw new Error(target);
  }, phrase);
}
