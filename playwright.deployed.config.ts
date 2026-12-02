import { defineConfig, devices } from "playwright/test";

// Smoke run against the hosted app. VELLUM_URL=https://... playwright test -c playwright.deployed.config.ts
const URL = process.env.VELLUM_URL;
if (!URL) throw new Error("set VELLUM_URL");
const IPAD = {
  browserName: "webkit" as const,
  userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  defaultBrowserType: "webkit" as const,
};

export default defineConfig({
  testDir: "e2e",
  testMatch: /deployed(-sync)?\.spec\.ts/,
  globalSetup: "./e2e/deployed-setup.ts",
  timeout: 90_000,
  expect: { timeout: 15_000 },
  workers: 1,
  retries: 0,
  use: { baseURL: URL, storageState: "test-results/deployed-state.json" },
  projects: [
    { name: "ipad-mini", use: { ...IPAD, viewport: { width: 744, height: 1133 }, screen: { width: 744, height: 1133 } } },
    { name: "ipad-mini-landscape", use: { ...IPAD, viewport: { width: 1133, height: 744 }, screen: { width: 1133, height: 744 } } },
    { name: "webkit-iphone", use: { ...devices["iPhone 14"] } },
  ],
});
