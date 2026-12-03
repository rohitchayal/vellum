import { expect, test, type Page } from "playwright/test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { openBook, mockAi, tapPoint } from "./helpers";
import { CALIBRE, ONEFILE, calibreStyle, oneFile } from "./messy";

test.use({ serviceWorkers: "block", acceptDownloads: true });

async function importFile(page: Page, file: string) {
  await mockAi(page);
  await page.goto("/");
  await page.evaluate(() => indexedDB.deleteDatabase("vellum"));
  await page.reload();
  await page.setInputFiles("input[type=file]", [file]);
}

async function importBytes(page: Page, name: string, bytes: Uint8Array) {
  mkdirSync("e2e/fixtures", { recursive: true });
  writeFileSync(`e2e/fixtures/_${name}.epub`, bytes);
  await importFile(page, `e2e/fixtures/_${name}.epub`);
}

/** Everything that must never happen when a link inside a book is used. */
function guard(page: Page) {
  const bad: string[] = [];
  page.on("download", (d) => bad.push(`download ${d.suggestedFilename()}`));
  page.on("framenavigated", (f) => {
    if (f === page.mainFrame()) { if (!/^http:\/\/127\.0\.0\.1:\d+\/?(#.*)?$/.test(f.url())) bad.push(`app navigated to ${f.url().slice(0, 80)}`); return; }
    const u = f.url();
    if (u && u !== "about:srcdoc" && u !== "about:blank") bad.push(`reader frame navigated to ${u.slice(0, 80)}`);
  });
  return bad;
}

const state = (page: Page) => page.evaluate(() => {
  const frame = document.querySelector("iframe")!;
  const doc = frame.contentDocument!;
  return {
    chapter: document.querySelector(".chapter")?.textContent || "",
    text: (doc.body?.textContent || "").replace(/\s+/g, " ").trim(),
    nested: !!doc.querySelector("[data-testid=reader], #root, .reader-bar, .app"),
    url: frame.contentWindow!.location.href,
    label: document.querySelector("[data-testid=page-label]")?.textContent || "",
  };
});

/** Links on the page being shown, with the point to tap in page coordinates. */
const linksOnPage = (page: Page) => page.evaluate(() => {
  const frame = document.querySelector("iframe")!;
  const box = frame.getBoundingClientRect();
  const doc = frame.contentDocument!;
  return [...doc.querySelectorAll("a[href]")].map((a) => {
    const r = a.getBoundingClientRect();
    return { text: (a.textContent || "").trim(), href: a.getAttribute("href") || "", x: box.left + r.left + Math.min(r.width / 2, 40), y: box.top + r.top + r.height / 2, shown: r.width > 0 && r.left >= 0 && r.right <= frame.clientWidth + 1 && r.top >= 0 && r.bottom <= frame.clientHeight };
  }).filter((l) => l.shown);
});

async function tapLink(page: Page, text: string) {
  await page.waitForFunction(() => document.querySelector("[data-testid=page-label]")?.textContent !== "Opening", undefined, { timeout: 10_000 });
  const link = (await linksOnPage(page)).find((l) => l.text === text);
  if (!link) throw new Error(`link "${text}" is not on this page`);
  if (test.info().project.use.hasTouch) await tapPoint(page, link.x, link.y);
  else await page.mouse.click(link.x, link.y);
  await page.waitForTimeout(700);
  await page.waitForFunction(() => document.querySelector("[data-testid=page-label]")?.textContent !== "Opening", undefined, { timeout: 10_000 });
}

const elementShown = (page: Page, text: string) => page.evaluate((want) => {
  const frame = document.querySelector("iframe")!;
  const doc = frame.contentDocument!;
  const el = [...doc.querySelectorAll("h1,h2,h3,p,span,div")].find((e) => !e.children.length && (e.textContent || "").trim() === want);
  if (!el) return false;
  const r = el.getBoundingClientRect();
  return r.left >= 0 && r.right <= frame.clientWidth + 1 && r.top >= 0 && r.bottom <= frame.clientHeight;
}, text);

async function openContents(page: Page, name: string) {
  await page.getByRole("button", { name: "Contents" }).click();
  await page.getByTestId("toc").getByRole("button", { name, exact: true }).click();
  await expect(page.locator(".chapter")).toHaveText(name);
  await expect(page.getByTestId("page-label")).toHaveText(/Page \d+/);
}

test("Calibre-style book: in-book links stay in the reader, web links open a tab, nothing downloads", async ({ page, context }) => {
  test.setTimeout(90_000);
  await importBytes(page, "calibre", calibreStyle());
  await openBook(page, CALIBRE.title);
  const bad = guard(page);

  // The cover is one page: the image is scaled to fit it.
  const cover = await page.evaluate(() => {
    const frame = document.querySelector("iframe")!;
    const img = frame.contentDocument!.querySelector("img")!;
    const r = img.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: frame.clientHeight, width: frame.clientWidth };
  });
  expect(cover.bottom).toBeLessThanOrEqual(cover.height);
  expect(cover.right).toBeLessThanOrEqual(cover.width + 1);
  expect(cover.left).toBeGreaterThanOrEqual(0);

  await openContents(page, "Contents");
  // A contents list: one flat indent, no drop cap.
  const flat = await page.evaluate(() => {
    const doc = document.querySelector("iframe")!.contentDocument!;
    const lefts = [...doc.querySelectorAll("a[href]")].slice(0, 3).map((a) => Math.round(a.getBoundingClientRect().left));
    const cap = getComputedStyle(doc.querySelector("p")!, "::first-letter").float;
    return { lefts, cap, dropcaps: doc.querySelectorAll(".dropcap").length };
  });
  expect(new Set(flat.lefts).size).toBe(1);
  expect(flat.cap).toBe("none");
  expect(flat.dropcaps).toBe(0);

  // 1. A link to a chapter (a file plus #anchor).
  await tapLink(page, CALIBRE.chapters[1]);
  expect((await state(page)).chapter).toBe(CALIBRE.chapters[1]);
  expect(await elementShown(page, CALIBRE.chapters[1])).toBe(true);
  expect((await state(page)).nested).toBe(false);

  // 2. A link into the middle of a chapter lands on that heading.
  await openContents(page, "Contents");
  await tapLink(page, "A Section Inside Chapter Two");
  expect((await state(page)).chapter).toBe(CALIBRE.chapters[1]);
  expect(await elementShown(page, "A Section Inside Chapter Two")).toBe(true);

  // 3. A link that goes nowhere ("#") does nothing; a link to a file the book lacks says so.
  await openContents(page, "Contents");
  const before = await state(page);
  await tapLink(page, "A link to nowhere");
  expect(await state(page)).toEqual(before);
  await tapLink(page, "A link to a file the book does not have");
  await expect(page.getByTestId("toast")).toContainText("outside this book");
  expect((await state(page)).nested).toBe(false);

  // 4. A "download" link is only a link: it opens the chapter inside the reader.
  await page.waitForTimeout(300);
  await tapLink(page, "Download chapter one");
  expect((await state(page)).chapter).toBe(CALIBRE.chapters[0]);

  // 5. A web link opens a new tab and leaves the book where it is.
  await openContents(page, "Contents");
  await context.route("https://example.org/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<title>web</title>web" }));
  const popup = context.waitForEvent("page");
  await tapLink(page, "The publisher's website");
  const tab = await popup;
  await tab.waitForLoadState();
  expect(tab.url()).toBe("https://example.org/more");
  await tab.close();
  expect((await state(page)).chapter).toBe("Contents");
  expect(bad).toEqual([]);
});

test("One-file book: sections open on their own page and dead contents links find their heading", async ({ page }) => {
  test.setTimeout(90_000);
  await importBytes(page, "onefile", oneFile());
  await openBook(page, ONEFILE.title);
  const bad = guard(page);

  // Title page: centred lines, no drop cap, nothing from the contents page.
  const first = await state(page);
  expect(first.text).toContain(ONEFILE.title);
  expect(first.text).not.toContain("Contents");
  expect(await page.evaluate(() => document.querySelector("iframe")!.contentDocument!.querySelectorAll(".dropcap").length)).toBe(0);

  // Contents page: its own page, no drop cap, flat indents, and the first chapter's title is not at its foot.
  for (let i = 0; i < 4 && !(await state(page)).text.includes("Contents"); i++) await page.keyboard.press("ArrowRight");
  await expect.poll(async () => (await state(page)).text.includes("Contents")).toBe(true);
  const contents = await state(page);
  expect(contents.text).not.toContain("Paragraph 1.");
  expect(contents.text).not.toMatch(/\b1 The Craft\b(?!.*\b3\.)/);
  expect(await page.evaluate(() => document.querySelector("iframe")!.contentDocument!.querySelectorAll(".dropcap").length)).toBe(0);
  const lefts = await page.evaluate(() => [...document.querySelector("iframe")!.contentDocument!.querySelectorAll("a[href]")].map((a) => Math.round(a.getBoundingClientRect().left)));
  expect(new Set(lefts).size).toBe(1);

  // "#" links with a heading's words jump to that heading, which opens a fresh page.
  await tapLink(page, ONEFILE.chapters[1]);
  const second = await state(page);
  expect(second.nested).toBe(false);
  expect(second.label).toBe("Page 1");
  expect(second.text.startsWith(`2${ONEFILE.chapters[1]}`)).toBe(true);
  expect(await page.evaluate(() => document.querySelector("iframe")!.contentDocument!.querySelectorAll(".dropcap").length)).toBe(1);
  expect(bad).toEqual([]);
});

// The real books, when this box has them (never committed): the exact files that broke on a MacBook and an iPhone.
for (const live of [
  { title: "Thinking in Systems", file: "e2e/fixtures/_live-tis.epub", slug: "tis" },
  { title: "Wind, Sand and Stars", file: "e2e/fixtures/_live-wss.epub", slug: "wss" },
]) {
  test(`live copy of ${live.title}: every link on the contents pages stays inside the reader`, async ({ page }, info) => {
    test.skip(!existsSync(live.file), "live copy not on this box");
    test.setTimeout(180_000);
    await importFile(page, live.file);
    await openBook(page, live.title);
    const bad = guard(page);
    const out: unknown[] = [];
    let tapped = 0;
    for (let turn = 0; turn < 60 && tapped < 4; turn++) {
      const links = (await linksOnPage(page)).filter((l) => !/^https?:/i.test(l.href));
      if (links.length >= 3 || (live.slug === "wss" && links.length)) {
        const homeText = (await state(page)).text;
        for (const link of links.slice(0, 3)) {
          await tapLink(page, link.text);
          const after = await state(page);
          out.push({ link: link.text, href: link.href.slice(0, 40), chapter: after.chapter, label: after.label, nested: after.nested });
          expect(after.nested, `${link.text} loaded the whole app inside the book`).toBe(false);
          expect(after.url).toBe("about:srcdoc");
          tapped++;
          // Come back to the page with the links by walking the drawer.
          await page.getByRole("button", { name: "Contents" }).click();
          const names = (await page.getByTestId("toc").getByRole("button").allTextContents()).map((n) => n.trim());
          const home = names.findIndex((n) => /^contents$/i.test(n));
          if (home < 0) break;
          await page.getByTestId("toc").getByRole("button").nth(home).click();
          await page.waitForTimeout(500);
          if ((await state(page)).text !== homeText) break;
        }
        break;
      }
      await page.keyboard.press("ArrowRight");
      await page.waitForTimeout(120);
    }
    console.log("LIVE", live.slug, JSON.stringify(out));
    expect(tapped).toBeGreaterThan(0);
    expect(bad).toEqual([]);
  });
}
