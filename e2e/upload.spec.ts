import { expect, test } from "playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { strToU8, unzipSync, zipSync } from "fflate";
import { mockAi } from "./helpers";
import { calibreStyle } from "./messy";

test.use({ serviceWorkers: "block" });

test("a broken EPUB is turned away with a clear reason, an untidy one is accepted", async ({ page }) => {
  mkdirSync("e2e/fixtures", { recursive: true });
  const files = unzipSync(calibreStyle());
  delete files["index_split_002.html"];
  writeFileSync("e2e/fixtures/_broken.epub", zipSync(files));
  writeFileSync("e2e/fixtures/_garbage.epub", strToU8("PK not really a zip"));
  writeFileSync("e2e/fixtures/_untidy.epub", calibreStyle());
  await mockAi(page);
  await page.goto("/");
  await page.evaluate(() => indexedDB.deleteDatabase("vellum"));
  await page.reload();

  await page.setInputFiles("input[type=file]", ["e2e/fixtures/_broken.epub"]);
  await expect(page.getByText(/1 of its 4 chapters is missing from the file \(index_split_002\.html\)/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Calibre Style Book" })).toHaveCount(0);

  await page.setInputFiles("input[type=file]", ["e2e/fixtures/_garbage.epub"]);
  await expect(page.getByText(/isn't a valid EPUB/)).toBeVisible();
  await expect(page.getByText(/missing from the file/)).toHaveCount(0);

  // Dead links, no cover text, split files, blank spacing: untidy, but it reads.
  await page.setInputFiles("input[type=file]", ["e2e/fixtures/_untidy.epub"]);
  await expect(page.getByRole("button", { name: "Calibre Style Book" })).toBeVisible();
  await expect(page.getByText(/isn't a valid EPUB/)).toHaveCount(0);
});
