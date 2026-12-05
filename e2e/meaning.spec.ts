import { test, expect, type BrowserContext, type Locator, type Page } from "playwright/test";
import { mockAi, tapControl as realTap } from "./helpers";

// Search by meaning (ERE-23): the server embeds notes with a fake Gemini (port 4798), the device keeps the vectors and ranks them.
const SERVER = "http://127.0.0.1:4734";
const FAKE = "http://127.0.0.1:4798";
const SHOTS = "/workspace/ereaders/shots/meaning";
test.use({ baseURL: SERVER, serviceWorkers: "block" });

const label = (name: string) => (name === "chromium" ? "laptop" : name === "webkit-iphone" ? "iphone" : "ipad");
const touchy = (page: Page) => page.evaluate(() => navigator.maxTouchPoints > 0);
async function tap(page: Page, locator: Locator) {
  if (await touchy(page)) return realTap(page, locator);
  await locator.click();
}

const NOTES: [string, string][] = [
  ["m1", "I keep putting off launching because I am scared to ship something imperfect #reel"],
  ["m2", "Compound interest rewards patience more than cleverness."],
  ["m3", "Publish early and often."],
  ["m4", "The recipe: roast chickpeas with smoked paprika."],
  ["m5", "Sleep is the most underrated performance enhancer."],
];

async function seed(page: Page, notes = NOTES): Promise<number> {
  await page.request.post(`${SERVER}/api/__reset`);
  await page.request.post(`${FAKE}/__embed-reset`);
  const t = Date.now();
  // Fresh ids each time: the server keeps the vectors of earlier runs (it is only the notes that /api/__reset clears).
  const changes = notes.map(([id, text], i) => ({
    kind: "highlight",
    id: `${id}-${t}`,
    f: Object.fromEntries(Object.entries({ bookId: "inbox", spineIndex: 0, start: 0, end: 0, text, chapterTitle: "Idea", createdAt: t - i * 1000, updatedAt: t - i * 1000, sourceTitle: "Inbox", sourceKind: "inbox", kind: "idea" }).map(([k, v]) => [k, [v, t]])),
  }));
  const res = await page.request.post(`${SERVER}/api/sync`, { data: { changes, pull: false } });
  expect(res.ok()).toBe(true);
  await expect.poll(async () => (await (await page.request.get(`${FAKE}/__embed-count`)).json()).docs, { timeout: 15_000 }).toBe(notes.length);
  return t;
}

async function openSearch(page: Page) {
  await page.goto("/");
  await expect(page.getByTestId("library")).toBeVisible();
  const vault = page.getByTestId("nav-vault");
  if (await vault.isVisible()) await tap(page, vault);
  else await tap(page, page.getByRole("button", { name: "Vault", exact: true }));
  await expect(page.getByTestId("vault")).toBeVisible();
  // The notes arrive by sync; the vectors follow.
  await expect(page.getByTestId("vault-item")).toHaveCount(NOTES.length, { timeout: 20_000 });
  // On an iPhone, search is its own tab.
  const search = page.getByTestId("nav-search");
  if (await search.isVisible()) await tap(page, search);
  const field = page.getByLabel("Search the Vault");
  await expect(field).toBeVisible();
  return field;
}

async function darkTheme(page: Page) {
  await page.evaluate(() => new Promise<void>((done, fail) => {
    const open = indexedDB.open("vellum");
    open.onerror = () => fail(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction("kv", "readwrite");
      const kv = tx.objectStore("kv");
      const get = kv.get("settings");
      get.onsuccess = () => { kv.put({ ...(get.result || { fontSize: 20, view: "grid" }), theme: "dark", auto: false }, "settings"); };
      tx.oncomplete = () => { open.result.close(); done(); };
    };
  }));
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
}

/** WCAG contrast of an element's text against the first opaque background above it. */
const contrast = (locator: Locator) => locator.evaluate((node) => {
  const parse = (value: string) => (value.match(/[\d.]+/g) || []).map(Number);
  const lum = ([r, g, b]: number[]) => { const f = (c: number) => { const x = c / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const fg = parse(getComputedStyle(node).color);
  let bg = [255, 255, 255];
  for (let el: Element | null = node; el; el = el.parentElement) {
    const c = parse(getComputedStyle(el).backgroundColor);
    if (c.length >= 3 && (c.length === 3 || c[3] > 0.95)) { bg = c; break; }
  }
  const [a, b] = [lum(fg), lum(bg)];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
});
const titles = (page: Page) => page.getByTestId("vault-item").locator("[data-testid=inbox-card]").evaluateAll((nodes) => nodes.map((n) => (n.textContent || "").trim().slice(0, 40)));

test("search by meaning: 'fear of failing' finds 'scared to ship'; keyword hits stay first and meaning matches are marked", async ({ page }, info) => {
  test.skip(!["chromium", "webkit-iphone", "ipad-mini"].includes(info.project.name), "laptop, iPhone and iPad cover it");
  test.setTimeout(90_000);
  await mockAi(page);
  await seed(page);
  const field = await openSearch(page);
  const who = label(info.project.name);

  // In other words: no word of the note is in the query.
  const asked = async () => (await (await page.request.get(`${FAKE}/__embed-count`)).json()).queries as number;
  const before = await asked();
  await field.pressSequentially("fear of failing", { delay: 40 });
  const tag = page.getByTestId("meaning-tag");
  await expect(tag.first()).toBeVisible({ timeout: 10_000 });
  const first = page.getByTestId("vault-item").first();
  await expect(first).toContainText("scared to ship");
  await expect(first.getByTestId("meaning-tag")).toHaveText("Similar meaning");
  // Not everything matches: the recipe and the sleep note stay out.
  await expect(page.getByTestId("vault-item").filter({ hasText: "chickpeas" })).toHaveCount(0);
  await expect(page.getByTestId("vault-item").filter({ hasText: "Sleep is" })).toHaveCount(0);
  await expect(page.getByTestId("result-count")).toContainText(/\d+ match/);
  await expect(page.getByTestId("meaning-hint")).toHaveCount(0);
  await page.screenshot({ path: `${SHOTS}/${who}_meaning_light.png` });

  expect(await contrast(first.getByTestId("meaning-tag"))).toBeGreaterThanOrEqual(4.5);

  // Typing does not call the network on every key: at most one query for the finished phrase (none if the server had it already).
  expect(await asked() - before).toBeLessThanOrEqual(1);

  // A keyword hit comes first and carries no tag; the near-meaning note follows with one.
  await field.fill("publish");
  await expect(page.getByTestId("vault-item").first()).toContainText("Publish early and often");
  await expect(page.getByTestId("vault-item").nth(1)).toContainText("scared to ship", { timeout: 10_000 });
  await expect.poll(() => titles(page)).toEqual([expect.stringContaining("Publish early"), expect.stringContaining("I keep putting off")]);
  await expect(page.getByTestId("vault-item").first().getByTestId("meaning-tag")).toHaveCount(0);
  await expect(page.getByTestId("vault-item").nth(1).getByTestId("meaning-tag")).toBeVisible();

  // Plain search is untouched: a #tag filter still narrows, and a nonsense query shows nothing.
  await field.fill("#reel");
  await expect(page.getByTestId("vault-item")).toHaveCount(1);
  await expect(page.getByTestId("meaning-tag")).toHaveCount(0);
  await field.fill("xyzzy plugh");
  await expect(page.getByTestId("vault-item")).toHaveCount(0);
  await field.fill("");
  // The phone's Search tab stays empty until you type; the laptop and iPad list everything.
  if (info.project.name !== "webkit-iphone") await expect(page.getByTestId("vault-item")).toHaveCount(NOTES.length);

  // The dark theme: the tag stays readable.
  await darkTheme(page);
  const dark = await openSearch(page);
  await dark.pressSequentially("fear of failing", { delay: 40 });
  await expect(page.getByTestId("vault-item").first().getByTestId("meaning-tag")).toBeVisible({ timeout: 10_000 });
  expect(await contrast(page.getByTestId("vault-item").first().getByTestId("meaning-tag"))).toBeGreaterThanOrEqual(4.5);
  await page.screenshot({ path: `${SHOTS}/${who}_meaning_dark.png` });
});

test("offline: keyword search still works, queries already asked still rank, and a new one shows a small hint", async ({ page, context }, info) => {
  test.skip(!["chromium", "webkit-iphone", "ipad-mini"].includes(info.project.name), "laptop, iPhone and iPad cover it");
  test.setTimeout(90_000);
  await mockAi(page);
  await seed(page);
  const field = await openSearch(page);
  const who = label(info.project.name);
  await field.fill("fear of failing");
  await expect(page.getByTestId("meaning-tag").first()).toBeVisible({ timeout: 10_000 });
  await field.fill("");

  await (context as BrowserContext).setOffline(true);
  // A new phrase: keyword search answers at once (no hits for it), and the hint explains why nothing similar appears.
  await field.fill("afraid to publish");
  await expect(page.getByTestId("meaning-hint")).toHaveText("Meaning search needs a connection", { timeout: 10_000 });
  await expect(page.getByTestId("meaning-tag")).toHaveCount(0);
  expect(await contrast(page.getByTestId("meaning-hint"))).toBeGreaterThanOrEqual(4.5);
  await page.screenshot({ path: `${SHOTS}/${who}_meaning_offline_light.png` });
  // Plain keyword search keeps working offline.
  await field.fill("compound");
  await expect(page.getByTestId("vault-item")).toHaveCount(1);
  await expect(page.getByTestId("meaning-hint")).toHaveCount(0);
  // A phrase asked before is remembered on the device: it still ranks offline, with no hint.
  await field.fill("fear of failing");
  await expect(page.getByTestId("meaning-tag").first()).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId("meaning-hint")).toHaveCount(0);
  await (context as BrowserContext).setOffline(false);
  await field.fill("afraid to publish");
  await expect(page.getByTestId("meaning-tag").first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("meaning-hint")).toHaveCount(0);
});

test("an edited note is embedded again, and only that one", async ({ page }, info) => {
  test.skip(info.project.name !== "chromium", "server behaviour, once");
  const stamp = await seed(page);
  const docs = async () => (await (await page.request.get(`${FAKE}/__embed-count`)).json()).docs;
  expect(await docs()).toBe(NOTES.length);
  const t = Date.now() + 1000;
  await page.request.post(`${SERVER}/api/sync`, { data: { changes: [{ kind: "highlight", id: `m4-${stamp}`, f: { note: ["Cooking for friends on Sunday", t] } }], pull: false } });
  await expect.poll(docs, { timeout: 10_000 }).toBe(NOTES.length + 1);
  // Asking twice costs one embedding, whatever the casing.
  const ask = (q: string) => page.request.post(`${SERVER}/api/vectors/query`, { data: { q } });
  // (a phrase no other test used: the server remembers queries across tests)
  expect((await ask(`dread of failure ${stamp}`)).ok()).toBe(true);
  expect((await ask(`Dread  of failure ${stamp}`)).ok()).toBe(true);
  expect((await (await page.request.get(`${FAKE}/__embed-count`)).json()).queries).toBe(1);
  expect((await ask("a")).status()).toBe(400);
});
