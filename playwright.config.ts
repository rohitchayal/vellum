import { defineConfig, devices } from "playwright/test";

export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  use: { baseURL: "http://127.0.0.1:4731", trace: "off" },
  webServer: [
    {
      // Private fetches are allowed only so the article test can import a local fixture page.
      command: "VELLUM_ALLOW_PRIVATE_FETCH=1 pnpm start",
      port: 4731,
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
    },
    {
      command: "python3 -m http.server 4799 --bind 127.0.0.1 --directory e2e/pages",
      port: 4799,
      reuseExistingServer: !process.env.CI,
      timeout: 15_000,
    },
  ],
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
    { name: "webkit-iphone", use: { ...devices["iPhone 14"] } },
  ],
});
