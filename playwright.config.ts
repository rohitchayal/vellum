import { defineConfig, devices } from "playwright/test";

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
  testIgnore: /deployed(-sync)?\.spec\.ts/, // runs against the hosted app with playwright.deployed.config.ts
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  use: {
    baseURL: "http://127.0.0.1:4731",
    trace: "off",
    // The reading chrome auto-hides after 3 s; most tests tap the bar at any time, so it is held up.
    // e2e/fixes.spec.ts clears this to test the real auto-hide.
    storageState: { cookies: [], origins: [4731, 4733, 4734].map((port) => ({ origin: `http://127.0.0.1:${port}`, localStorage: [{ name: "vellum:chrome-hold", value: "1" }] })) },
  },
  webServer: [
    {
      // Private fetches are allowed only so the article test can import a local fixture page.
      command: "VELLUM_PASSWORD= VELLUM_ALLOW_PRIVATE_FETCH=1 pnpm start",
      port: 4731,
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
    },
    {
      // Fake Gemini upstream and a second app server wired to it (fake key; the real key is never used here).
      command: "node e2e/fake-gemini.mjs",
      port: 4798,
      reuseExistingServer: !process.env.CI,
      timeout: 10_000,
    },
    {
      command: "VELLUM_PASSWORD= VELLUM_ANSWER_CACHE=0 VELLUM_GEMINI_API_KEY=fake-test-key GEMINI_API_KEY= VELLUM_GEMINI_ORIGIN=http://127.0.0.1:4798 PORT=4733 NODE_ENV=production node dist-server/index.js",
      port: 4733,
      reuseExistingServer: !process.env.CI,
      timeout: 20_000,
    },
    {
      // The durable store is on here (VELLUM_DATA_DIR), with the test-only reset route; the other servers stay local-only.
      command: "rm -rf /tmp/vellum-sync-e2e && VELLUM_PASSWORD= VELLUM_MAIL_ALLOW=me@example.test VELLUM_MAIL_ADDRESS=inbox-1@example.com VELLUM_MAIL_SECRET=relay-e2e-secret VELLUM_DATA_DIR=/tmp/vellum-sync-e2e VELLUM_TEST_RESET=1 VELLUM_EMBED_DELAY_MS=150 VELLUM_EMBED_START_MS=300 VELLUM_ALLOW_PRIVATE_FETCH=1 VELLUM_ITUNES_URL=http://127.0.0.1:4799 VELLUM_OPENLIBRARY_URL=http://127.0.0.1:4799 VELLUM_GOOGLEBOOKS_URL=http://127.0.0.1:4799 VELLUM_GEMINI_API_KEY=fake-test-key GEMINI_API_KEY= VELLUM_GEMINI_ORIGIN=http://127.0.0.1:4798 PORT=4734 NODE_ENV=production node dist-server/index.js",
      port: 4734,
      reuseExistingServer: false,
      timeout: 20_000,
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
    // iPad mini (6th gen): 744×1133 CSS px. iPadOS Safari sends a desktop-class (Macintosh) UA with touch.
    { name: "ipad-mini", use: { ...IPAD, viewport: { width: 744, height: 1133 }, screen: { width: 744, height: 1133 } } },
    { name: "ipad-mini-landscape", use: { ...IPAD, viewport: { width: 1133, height: 744 }, screen: { width: 1133, height: 744 } } },
  ],
});
