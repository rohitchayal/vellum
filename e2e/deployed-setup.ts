import { chromium, type FullConfig } from "playwright/test";
import { readFileSync } from "node:fs";

/** Log in once to the hosted app and keep the session cookie for the deployed smoke run. */
export default async function setup(config: FullConfig) {
  const base = process.env.VELLUM_URL!;
  const password = readFileSync(process.env.VELLUM_PASSWORD_FILE || "/workspace/ereaders/deploy/vellum-password.txt", "utf8").trim();
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto(`${base}/login`);
  await page.getByPlaceholder("Password").fill(password);
  await page.getByRole("button", { name: "Open" }).click();
  await page.waitForURL(`${base}/`);
  // Hold the reading bar up (it auto-hides after 3 s); the smoke steps tap it at any time.
  await page.evaluate(() => localStorage.setItem("vellum:chrome-hold", "1"));
  await page.context().storageState({ path: "test-results/deployed-state.json" });
  await browser.close();
  void config;
}
