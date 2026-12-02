// Vault at scale: ~2,000 entries (15% handwritten), measured in the page. Opt-in: VELLUM_PERF=1.
import { test, expect, type Page } from "playwright/test";
import { writeFileSync, mkdirSync } from "node:fs";
import { encodeStroke, simplify } from "../shared/ink";
import { wordStrokes } from "./pen";

test.skip(process.env.VELLUM_PERF !== "1", "performance run is opt-in (VELLUM_PERF=1)");
test.use({ serviceWorkers: "block" });
test.setTimeout(240_000);

const N = Number(process.env.VELLUM_PERF_N || 2000);
const VOCAB = ("fortune marriage estate entailed neighbourhood daughters ambitious irony pride prejudice civility "
  + "officers regiment militia letter visit ball dance conversation temper manners vanity reserve affection "
  + "inheritance sister brother mother father cousin clergyman parsonage garden library carriage journey "
  + "opinion character judgement prospect folly sense sensibility rumour gossip parish society wealth income "
  + "honour duty scheme horses weather rain walk acquaintance proposal refusal humility gratitude").split(" ");
const INK_WORDS = ["NOTE", "IDEA", "LATE", "HOLD", "TONE", "DEAL", "HINT", "LION", "TIDE", "ODE"];
const TAGS = ["irony", "money", "marriage", "class", "character", "theme", "quote", "todo"];

function rng(seed: number) {
  return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

function seedItems(books: string[]) {
  const random = rng(42);
  const pick = <T,>(list: T[]) => list[Math.floor(random() * list.length)];
  const sentence = (n: number) => Array.from({ length: n }, () => pick(VOCAB)).join(" ");
  const items = [];
  let inkBytes = 0;
  let inkCount = 0;
  const now = Date.now();
  for (let i = 0; i < N; i++) {
    const bookId = books[i % books.length];
    const spineIndex = 1 + (i % 40);
    const start = Math.floor(random() * 12000);
    const text = sentence(8 + Math.floor(random() * 30));
    const item: Record<string, unknown> = {
      id: `perf-${i}`, bookId, spineIndex, start, end: start + text.length, text,
      chapterTitle: `Chapter ${spineIndex}`, createdAt: now - i * 60_000, sourceKind: "book",
      prefix: sentence(4), suffix: sentence(4),
    };
    if (random() < 0.45) item.note = `${sentence(6 + Math.floor(random() * 14))} #${pick(TAGS)}${random() < 0.3 ? ` #${pick(TAGS)}` : ""}`;
    if (random() < 0.35) {
      item.answer = { intent: "explain", label: "Explain simply", text: sentence(30 + Math.floor(random() * 40)) };
      if (random() < 0.3) item.thread = [{ q: "simpler?", a: sentence(20) }];
    }
    if (random() < 0.15) {
      const word = pick(INK_WORDS);
      const strokes = wordStrokes(word, 0, 0, 30 + random() * 10).map((stroke) => simplify(stroke.map(([x, y, p]) => [x, y, p] as [number, number, number])));
      const ink = { w: 140, h: 40, strokes: strokes.map(encodeStroke), text: word.toLowerCase(), createdAt: now };
      inkBytes += JSON.stringify(ink).length;
      inkCount++;
      item.ink = ink;
    }
    items.push(item);
  }
  return { items, inkBytes, inkCount, totalBytes: JSON.stringify(items).length };
}

async function afterPaint(page: Page) {
  return page.evaluate(() => new Promise<number>((resolve) => requestAnimationFrame(() => setTimeout(() => resolve(performance.now()), 0))));
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1];

test("Vault with ~2,000 entries: open, index, search, scroll, and reader open", async ({ page }, info) => {
  const throttle = info.project.name === "chromium" && process.env.VELLUM_PERF_THROTTLE ? Number(process.env.VELLUM_PERF_THROTTLE) : 0;
  await page.goto("/");
  await page.evaluate(() => indexedDB.deleteDatabase("vellum"));
  await page.reload();
  await page.setInputFiles("input[type=file]", ["e2e/fixtures/pg1342.epub", "e2e/fixtures/pride.epub", "e2e/fixtures/frank.epub", "e2e/fixtures/emma.epub"]);
  await expect(page.getByRole("button", { name: "Pride and Prejudice" }).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: /Frankenstein/ }).first()).toBeVisible();
  const books = await page.evaluate(() => new Promise<{ id: string; title: string; size: number }[]>((resolve) => {
    const open = indexedDB.open("vellum");
    open.onsuccess = () => {
      const req = open.result.transaction("books").objectStore("books").getAll();
      req.onsuccess = () => { resolve(req.result.map((b: { id: string; title: string; size?: number }) => ({ id: b.id, title: b.title, size: b.size || 0 }))); open.result.close(); };
    };
  }));
  // Most entries in the big book, like a real reader's main book.
  const big = books.reduce((a, b) => (b.size > a.size ? b : a), books[0]);
  const weighted = [big.id, big.id, big.id, ...books.map((b) => b.id)];
  const seeded = seedItems(weighted);
  await page.evaluate((items) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open("vellum");
    open.onsuccess = () => {
      const tx = open.result.transaction("highlights", "readwrite");
      const store = tx.objectStore("highlights");
      for (const item of items) store.put(item, (item as { id: string }).id);
      tx.oncomplete = () => { open.result.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }), seeded.items);
  await page.reload();
  if (throttle) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: throttle });
  }

  // 1. Vault open: click to first items painted (load from IndexedDB + index + render).
  const t0 = await page.evaluate(() => performance.now());
  await page.getByRole("button", { name: "Vault" }).click();
  await expect(page.getByTestId("vault-item").first()).toBeVisible();
  const openMs = (await afterPaint(page)) - t0;
  const perfOpen = await page.evaluate(() => ({ ...window.__vellumPerf }));
  await expect(page.getByText(`${N} passages`, { exact: false })).toBeVisible();
  const firstRender = await page.getByTestId("vault-item").count();

  // 2. Search: keystroke to painted results, for typical queries (each typed one character at a time too).
  const queries = ["hint", "fortune", "fortun", "marriag", "ambitous", "#irony", "money #marriage", "tide", "simpler"];
  const search = page.getByLabel("Search the Vault");
  const searchRows: { query: string; results: number; inputToPaintMs: number; searchMs: number }[] = [];
  for (const query of queries) {
    const runs: number[] = [];
    const inner: number[] = [];
    let results = 0;
    for (let run = 0; run < 3; run++) {
      await search.fill("");
      await expect(page.locator(".vault-body")).toHaveAttribute("data-query", "");
      await afterPaint(page);
      const ms = await page.evaluate(async (q) => {
        const input = document.querySelector<HTMLInputElement>("input[aria-label='Search the Vault']")!;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
        const start = performance.now();
        setter.call(input, q);
        input.dispatchEvent(new Event("input", { bubbles: true }));
        // Results are rendered for this query (the list carries the query it shows), then painted.
        const body = document.querySelector<HTMLElement>(".vault-body")!;
        while (body.dataset.query !== q) await new Promise((r) => setTimeout(r, 1));
        await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
        return performance.now() - start;
      }, query);
      runs.push(ms);
      const perf = await page.evaluate(() => window.__vellumPerf || {});
      inner.push(perf.searchMs || 0);
      results = perf.results || 0;
    }
    searchRows.push({ query, results, inputToPaintMs: Math.round(median(runs) * 10) / 10, searchMs: median(inner) });
  }
  // Typing a word letter by letter (each keystroke re-searches).
  await search.fill("");
  const typed = await page.evaluate(async (word) => {
    const input = document.querySelector<HTMLInputElement>("input[aria-label='Search the Vault']")!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    const times: number[] = [];
    for (let i = 1; i <= word.length; i++) {
      const start = performance.now();
      setter.call(input, word.slice(0, i));
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
      times.push(performance.now() - start);
    }
    return times;
  }, "neighbourhood");
  await search.fill("");
  await afterPaint(page);

  // 3. Scroll to the end: progressive rendering until all entries are in the list.
  const s0 = await page.evaluate(() => performance.now());
  for (let i = 0; i < 60; i++) {
    const count = await page.getByTestId("vault-item").count();
    if (count >= N) break;
    await page.evaluate(() => { const body = document.querySelector(".vault-body")!; body.scrollTop = body.scrollHeight; });
    await page.waitForTimeout(30);
  }
  const allRendered = await page.getByTestId("vault-item").count();
  const scrollAllMs = (await afterPaint(page)) - s0;
  // Scrolling smoothness with everything rendered: frame gaps while scrolling back up.
  const frames = await page.evaluate(async () => {
    const gaps: number[] = [];
    let last = performance.now();
    const end = last + 1500;
    const body = document.querySelector(".vault-body")!;
    const height = body.scrollHeight - body.clientHeight;
    await new Promise<void>((resolve) => {
      const step = () => {
        const now = performance.now();
        gaps.push(now - last);
        last = now;
        body.scrollTop = height * (1 - (now - (end - 1500)) / 1500);
        if (now < end) requestAnimationFrame(step); else resolve();
      };
      requestAnimationFrame(step);
    });
    gaps.sort((a, b) => a - b);
    return { frames: gaps.length, p50: gaps[gaps.length >> 1], p95: gaps[Math.floor(gaps.length * 0.95)], max: gaps[gaps.length - 1] };
  });
  if (info.project.name.startsWith("ipad")) {
    await page.evaluate(() => { document.querySelector(".vault-body")!.scrollTop = 0; });
    await search.fill("tide");
    await afterPaint(page);
    await page.screenshot({ path: `/workspace/ereaders/shots/${info.project.name.replace(/-/g, "_")}_perf_vault_search.png` });
  }

  // 4. Reader open of the book holding most entries (its highlights are painted on open).
  await page.getByRole("button", { name: /Library/ }).first().click();
  const r0 = await page.evaluate(() => performance.now());
  await page.getByRole("button", { name: big.title }).first().click();
  await expect(page.getByTestId("page-label")).toHaveText(/Page \d+/, { timeout: 30_000 });
  const readerOpenMs = (await afterPaint(page)) - r0;
  const readerPerf = await page.evaluate(() => window.__vellumPerf?.openMs);
  const t1 = await page.evaluate(() => performance.now());
  await page.keyboard.press("ArrowRight");
  await afterPaint(page);
  const turnMs = (await page.evaluate(() => performance.now())) - t1;

  const report = {
    project: info.project.name, cpuThrottle: throttle || 1, entries: N, withInk: seeded.inkCount,
    storedKB: Math.round(seeded.totalBytes / 1024), inkKB: Math.round(seeded.inkBytes / 1024), inkBytesEach: Math.round(seeded.inkBytes / seeded.inkCount),
    vault: { clickToFirstPaintMs: Math.round(openMs), loadMs: perfOpen.vaultMs, indexMs: perfOpen.indexMs, firstRendered: firstRender },
    search: searchRows,
    typing: { keystrokes: typed.length, medianMs: Math.round(median(typed) * 10) / 10, maxMs: Math.round(Math.max(...typed) * 10) / 10 },
    scroll: { renderAllMs: Math.round(scrollAllMs), rendered: allRendered, frameP50: Math.round(frames.p50 * 10) / 10, frameP95: Math.round(frames.p95 * 10) / 10, frameMax: Math.round(frames.max) },
    reader: { clickToPageMs: Math.round(readerOpenMs), openMs: readerPerf, pageTurnMs: Math.round(turnMs) },
  };
  console.log(`PERF ${JSON.stringify(report)}`);
  mkdirSync("/workspace/ereaders/perf-results", { recursive: true });
  writeFileSync(`/workspace/ereaders/perf-results/${info.project.name}${throttle ? `-x${throttle}` : ""}.json`, JSON.stringify(report, null, 2));
  expect(allRendered).toBe(N);
  expect(Math.max(...searchRows.map((row) => row.inputToPaintMs))).toBeLessThan(250);
});
