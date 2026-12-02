import { test, expect, type Page } from "playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";

// Live Gemini runs through the real UI. Opt-in: VELLUM_LIVE=1 and a key on the server.
// Results (answers, real token usage, latency) go to /workspace/ereaders/live-results.
test.skip(process.env.VELLUM_LIVE !== "1", "live AI run is opt-in (VELLUM_LIVE=1)");
test.use({ serviceWorkers: "block" });

const ROUND = process.env.VELLUM_LIVE_ROUND || "r1";
const OUT = "/workspace/ereaders/live-results";
const SHOTS = "/workspace/ereaders/shots";
mkdirSync(OUT, { recursive: true });
mkdirSync(SHOTS, { recursive: true });
const ARTICLE_URL = process.env.VELLUM_LIVE_ARTICLE || "https://paulgraham.com/read.html";

type Tap = { source: string; chip: string; selection: string; answer: string; inputTokens?: number; outputTokens?: number; thoughtTokens?: number; firstTokenMs?: number; totalMs?: number; cached?: boolean; uiFirstMs: number; uiTotalMs: number; local: boolean; storySoFar: boolean; model?: string; appVisibleMs?: number; appFirstAiMs?: number; appTotalMs?: number; request?: unknown };

/** Find a phrase in the reader across text nodes and whitespace, as a Range, from the page side. */
const FIND = `
window.__find = (pattern) => {
  const doc = document.querySelector("iframe").contentDocument;
  const walker = doc.createTreeWalker(doc.getElementById("flow"), NodeFilter.SHOW_TEXT);
  const nodes = []; let text = ""; let node;
  while ((node = walker.nextNode())) { nodes.push([node, text.length]); text += node.data; }
  const re = new RegExp(pattern, "i");
  const m = re.exec(text);
  if (!m) return null;
  const at = (pos) => { for (let i = nodes.length - 1; i >= 0; i--) if (nodes[i][1] <= pos) return [nodes[i][0], pos - nodes[i][1]]; return [nodes[0][0], 0]; };
  const [sn, so] = at(m.index); const [en, eo] = at(m.index + m[0].length);
  const r = doc.createRange(); r.setStart(sn, so); r.setEnd(en, Math.min(eo, en.data.length));
  return r;
};`;

function words(phrase: string) {
  return phrase.trim().split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/["“”]/g, "[\"“”]").replace(/['’]/g, "['’]")).join("\\s+");
}

async function visible(page: Page, pattern: string) {
  return page.evaluate(([f, p]) => {
    eval(f);
    const r = (window as unknown as { __find: (p: string) => Range | null }).__find(p);
    if (!r) return "missing";
    const rect = [...r.getClientRects()].find((x) => x.width > 1);
    if (!rect) return "missing";
    const w = (document.querySelector("iframe") as HTMLIFrameElement).contentDocument!.documentElement.clientWidth;
    const mid = rect.left + rect.width / 2;
    return mid >= 0 && mid <= w ? "yes" : "no";
  }, [FIND, pattern] as const);
}

async function bringIntoView(page: Page, pattern: string) {
  // Forward first; if the passage is behind us, come back.
  for (const key of ["ArrowRight", "ArrowLeft"]) {
    let still = 0;
    let last = "";
    for (let i = 0; i < 160 && still < 3; i++) {
      if ((await visible(page, pattern)) === "yes") return;
      const where = `${await page.locator(".chapter").textContent()}|${await page.getByTestId("page-label").textContent()}`;
      still = where === last ? still + 1 : 0;
      last = where;
      await page.keyboard.press(key);
      await page.waitForTimeout(40);
    }
  }
  throw new Error(`could not reach /${pattern}/`);
}

async function select(page: Page, pattern: string): Promise<string> {
  return page.evaluate(([f, p]) => {
    eval(f);
    const r = (window as unknown as { __find: (p: string) => Range | null }).__find(p)!;
    const doc = (document.querySelector("iframe") as HTMLIFrameElement).contentDocument!;
    doc.getSelection()!.removeAllRanges();
    doc.getSelection()!.addRange(r);
    doc.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    return r.toString().replace(/\s+/g, " ").trim();
  }, [FIND, pattern] as const);
}

async function tap(page: Page, source: string, chip: string, selection: string, shot: string | null, info: { project: { name: string } }): Promise<Tap> {
  const before = await page.evaluate(() => (window.__vellumTokens || []).length);
  const started = Date.now();
  await page.getByTestId("chips").getByRole("button", { name: chip, exact: true }).click();
  const answer = page.getByTestId("inline-answer");
  await expect(answer).toBeVisible();
  await expect(answer).not.toHaveText(/^\s*$/, { timeout: 45_000 });
  const uiFirstMs = Date.now() - started;
  await expect(answer.getByTestId("typing")).toHaveCount(0, { timeout: 60_000 });
  await expect(answer.locator(".caret")).toHaveCount(0, { timeout: 60_000 });
  const uiTotalMs = Date.now() - started;
  const text = (await answer.innerText()).replace(/\s+/g, " ").trim();
  const entries = await page.evaluate(() => window.__vellumTokens || []);
  const metric = entries.slice(before).find((entry) => entry.kind.startsWith("tap:"));
  const request = (page as unknown as { __lastStory?: boolean }).__lastStory ?? false;
  const body = (page as unknown as { __lastBody?: unknown }).__lastBody;
  if (shot && info.project.name === "webkit-iphone") await page.screenshot({ path: `${SHOTS}/live_phone_${shot}.png` });
  return {
    source, chip, selection, answer: text, local: !metric, storySoFar: request,
    inputTokens: metric?.tokens, outputTokens: metric?.outputTokens, thoughtTokens: metric?.thoughtTokens,
    firstTokenMs: metric?.firstTokenMs, totalMs: metric?.totalMs, cached: metric?.cached, uiFirstMs, uiTotalMs, model: metric?.model, appVisibleMs: metric?.uiVisibleMs, appFirstAiMs: metric?.uiFirstAiMs, appTotalMs: metric?.uiTotalMs, request: body,
  };
}

async function watchRequests(page: Page) {
  page.on("request", (request) => {
    if (!request.url().endsWith("/api/companion")) return;
    const body = request.postDataJSON() as { storySoFar?: string };
    (page as unknown as { __lastStory?: boolean }).__lastStory = Boolean(body?.storySoFar);
    (page as unknown as { __lastBody?: unknown }).__lastBody = body;
  });
}

async function fresh(page: Page) {
  await page.goto("/");
  await page.evaluate(() => indexedDB.deleteDatabase("vellum"));
  await page.reload();
  await expect(page.getByText("No books yet")).toBeVisible();
}

async function notInDictionary(page: Page, candidates: string[], wantKnown = false): Promise<string> {
  for (const word of candidates) {
    if ((await visible(page, `\\b${word}\\b`)) === "missing") continue;
    const known = await page.evaluate(async (w) => {
      const table = await (await fetch(`/dict/${w[0]}.json`)).json();
      return Boolean(table[w] || table[w.replace(/(ed|d|s)$/, "")]);
    }, word);
    if (known === wantKnown) return word;
  }
  return candidates[0];
}

test("live: Pride and Prejudice, every chip", async ({ page }, info) => {
  test.setTimeout(300_000);
  const health = await (await page.request.get("/api/health")).json();
  test.skip(!health.companion, "no key on the server");
  await watchRequests(page);
  await fresh(page);
  await page.setInputFiles("input[type=file]", ["e2e/fixtures/pg1342.epub"]);
  await page.getByRole("button", { name: "Pride and Prejudice" }).first().click();
  await expect(page.getByTestId("page-label")).toHaveText(/Page/, { timeout: 20_000 });
  await page.getByRole("button", { name: "Contents" }).click();
  await page.getByTestId("toc").getByRole("button", { name: /CHAPTER VII\./ }).click();
  await expect(page.frameLocator("iframe").locator("#flow")).toContainText("entailed");

  const taps: Tap[] = [];
  const entail = words("was entailed, in default of heirs male, on a distant relation");
  const entailSentence = `Mr\\.?\\s+Bennet[’']s\\s+property[^.;]*;?[^.;]*${entail}[^.]*\\.`;
  await bringIntoView(page, entailSentence);

  // Passage chips.
  let sel = await select(page, entailSentence);
  taps.push(await tap(page, "Pride and Prejudice", "What is the author saying?", sel, "pp_author", info));
  // Earlier chapters are summarised in the background after the first tap; wait so later taps carry them.
  await expect.poll(() => page.evaluate(() => (window.__vellumTokens || []).filter((t) => t.kind.startsWith("summary")).length), { timeout: 90_000 }).toBeGreaterThanOrEqual(2);
  sel = await select(page, entailSentence);
  taps.push(await tap(page, "Pride and Prejudice", "Explain simply", sel, "pp_explain", info));
  sel = await select(page, entailSentence);
  taps.push(await tap(page, "Pride and Prejudice", "Learn more", sel, "pp_learn", info));

  const vacant = `[^.]*${words("their minds were more vacant than their sisters")}[^.]*\\.`;
  await bringIntoView(page, vacant);
  sel = await select(page, vacant);
  taps.push(await tap(page, "Pride and Prejudice", "Example", sel, "pp_example", info));
  sel = await select(page, vacant);
  taps.push(await tap(page, "Pride and Prejudice", "What is the author saying?", sel, null, info));

  const word = await notInDictionary(page, ["vacant", "assemblies", "cordially", "officers", "chaise", "amiable", "civility", "countenance"]);
  await bringIntoView(page, `\\b${word}\\b`);
  sel = await select(page, `\\b${word}\\b`);
  taps.push(await tap(page, "Pride and Prejudice", "Meaning", sel, "pp_meaning", info));

  // A word the offline dictionary knows: the definition shows at once, then the nuance streams.
  const known = await notInDictionary(page, ["scheme", "horses", "weather", "breakfast", "idle"], true);
  await bringIntoView(page, `\\b${known}\\b`);
  sel = await select(page, `\\b${known}\\b`);
  taps.push(await tap(page, "Pride and Prejudice", "Meaning", sel, "pp_meaning_dict", info));

  const summaries = await page.evaluate(() => (window.__vellumTokens || []).filter((t) => t.kind.startsWith("summary")));
  writeFileSync(`${OUT}/${ROUND}-${info.project.name}-pride.json`, JSON.stringify({ model: health.model, taps, summaries }, null, 2));
  for (const t of taps) expect(t.answer.length, `${t.chip} answered`).toBeGreaterThan(15);
  for (const t of taps) expect(t.answer).not.toMatch(/companion could not answer|AI key was rejected|AI not configured/i);
});

test("live: an imported web article, every chip", async ({ page }, info) => {
  test.setTimeout(300_000);
  const health = await (await page.request.get("/api/health")).json();
  test.skip(!health.companion, "no key on the server");
  await watchRequests(page);
  await fresh(page);
  await page.getByRole("button", { name: "Add link" }).click();
  await page.getByLabel("Article link").fill(ARTICLE_URL);
  await page.getByTestId("link-form").getByRole("button", { name: "Open" }).click();
  await expect(page.getByTestId("reader")).toHaveAttribute("data-kind", "article", { timeout: 30_000 });
  await expect(page.getByTestId("page-label")).toHaveText(/Page/);
  const title = (await page.locator(".chapter").textContent()) || "article";

  const taps: Tap[] = [];
  const have = `${words("writing is not just a way to")}\\s+${words("convey ideas, but also a way to have them")}\\.?`;
  await bringIntoView(page, have);
  let sel = await select(page, have);
  taps.push(await tap(page, title, "What is the author saying?", sel, "article_author", info));
  const kind = `${words("There is a kind of thinking that can only be done by")}\\s+writing\\s*\\.`;
  await bringIntoView(page, kind);
  sel = await select(page, kind);
  taps.push(await tap(page, title, "Explain simply", sel, "article_explain", info));
  const tapes = `${words("Mysterious")}[^.]*${words("being loaded into a computer.")}`;
  await bringIntoView(page, tapes);
  sel = await select(page, tapes);
  taps.push(await tap(page, title, "Learn more", sel, "article_learn", info));
  const well = `${words("You can't think well without writing well, and you can't write well")}\\s+${words("without reading well.")}`;
  await bringIntoView(page, well);
  sel = await select(page, well);
  taps.push(await tap(page, title, "Example", sel, "article_example", info));
  const word = await notInDictionary(page, ["insufficient", "transcript", "mechanics", "formally", "ill-defined", "disadvantage"]);
  await bringIntoView(page, `\\b${word}\\b`);
  sel = await select(page, `\\b${word}\\b`);
  taps.push(await tap(page, title, "Meaning", sel, "article_meaning", info));

  const known = await notInDictionary(page, ["convey", "ideas", "mysterious", "thinking", "reading", "writing"], true);
  await bringIntoView(page, `\\b${known}\\b`);
  sel = await select(page, `\\b${known}\\b`);
  taps.push(await tap(page, title, "Meaning", sel, "article_meaning_dict", info));

  writeFileSync(`${OUT}/${ROUND}-${info.project.name}-article.json`, JSON.stringify({ model: health.model, url: ARTICLE_URL, taps }, null, 2));
  for (const t of taps) expect(t.answer.length, `${t.chip} answered`).toBeGreaterThan(15);
  for (const t of taps) expect(t.answer).not.toMatch(/companion could not answer|AI key was rejected|AI not configured/i);
});
