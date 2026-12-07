import { test, expect, type Page } from "playwright/test";
import { mockAi, openBook, select } from "./helpers";
import { draw, wordStrokes } from "./pen";
import { THEMES, THEME_ORDER, type ThemeName } from "../src/reader/prefs";

const shots = "/workspace/ereaders/shots";
const BOOK = "e2e/fixtures/pg1342.epub";
test.use({ serviceWorkers: "block" });

const pad = (name: string) => name === "ipad-mini";
const touch = (name: string) => name.startsWith("ipad") || name === "webkit-iphone";

async function fresh(page: Page) {
  await page.goto("/");
  await page.evaluate(() => { indexedDB.deleteDatabase("vellum"); localStorage.clear(); localStorage.setItem("vellum:chrome-hold", "1"); });
  await page.reload();
  await expect(page.getByText("No books yet")).toBeVisible();
}

async function openChapter(page: Page, chapter = /CHAPTER VII\./) {
  await page.setInputFiles("input[type=file]", [BOOK]);
  await openBook(page, "Pride and Prejudice");
  await page.getByRole("button", { name: "Contents" }).click();
  await page.getByTestId("toc").getByRole("button", { name: chapter }).click();
  await expect(page.frameLocator("iframe[data-testid=page]").locator("#flow")).toContainText("entailed");
  await expect(page.getByTestId("page-label")).toHaveText(/Page \d+/);
}

async function forward(page: Page, turns: number) {
  for (let i = 0; i < turns; i++) {
    const label = await page.getByTestId("page-label").textContent();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByTestId("page-label")).not.toHaveText(label!);
  }
  await page.waitForTimeout(250);
}

/** Wait until reflows stop (the reader's layout counter holds still). */
async function settled(page: Page) {
  let last = "";
  for (let i = 0; i < 40; i++) {
    const now = `${await page.getByTestId("reader").getAttribute("data-layout")}|${await page.getByTestId("page-label").textContent()}`;
    if (now === last) return;
    last = now;
    await page.waitForTimeout(160);
  }
}

/** First visible character on screen (offset in the frame's text) and the words from there. Independent of the app's own anchor code. */
function probe(page: Page) {
  return page.evaluate(() => {
    const doc = document.querySelector("iframe")!.contentDocument!;
    const width = doc.documentElement.clientWidth;
    const walker = doc.createTreeWalker(doc.getElementById("flow")!, NodeFilter.SHOW_TEXT);
    const range = doc.createRange();
    let seen = 0;
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      range.selectNodeContents(node);
      const rects = [...range.getClientRects()].filter((r) => r.width > 0.5);
      if (node.data.trim() && rects.some((r) => r.right > 0 && r.left < width)) {
        for (let i = 0; i < node.data.length; i++) {
          if (!node.data[i].trim()) continue;
          range.setStart(node, i);
          range.setEnd(node, i + 1);
          const r = range.getClientRects()[0];
          if (r && r.left + r.width / 2 >= 0 && r.left + r.width / 2 < width) return { offset: seen + i, words: node.data.slice(i, i + 48).replace(/\s+/g, " ") };
        }
      }
      seen += node.data.length;
    }
    return null;
  });
}

function onScreen(page: Page, offset: number) {
  return page.evaluate((target) => {
    const doc = document.querySelector("iframe")!.contentDocument!;
    const width = doc.documentElement.clientWidth;
    const walker = doc.createTreeWalker(doc.getElementById("flow")!, NodeFilter.SHOW_TEXT);
    let seen = 0;
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      if (target < seen + node.data.length) {
        const range = doc.createRange();
        range.setStart(node, target - seen);
        range.setEnd(node, target - seen + 1);
        const r = range.getClientRects()[0];
        return Boolean(r && r.left + r.width / 2 >= 0 && r.left + r.width / 2 < width);
      }
      seen += node.data.length;
    }
    return false;
  }, offset);
}

async function openSettings(page: Page) {
  await page.getByRole("button", { name: "Aa" }).click();
  await expect(page.getByTestId("settings")).toBeVisible();
}
async function closeSettings(page: Page) {
  await page.getByTestId("settings").getByRole("button", { name: "Done" }).click();
  await expect(page.getByTestId("settings")).toHaveCount(0);
}

test("changing text size, font, spacing and margins keeps the same passage on screen, with no drift", async ({ page }, info) => {
  test.setTimeout(120_000);
  await mockAi(page);
  await fresh(page);
  await openChapter(page);
  await forward(page, 3);
  const start = (await probe(page))!;
  const startLabel = await page.getByTestId("page-label").textContent();
  await openSettings(page);
  if (info.project.name === "webkit-iphone") { await page.waitForTimeout(1200); await page.screenshot({ path: `${shots}/settings_iphone_sheet.png` }); }
  const size = page.getByLabel("Text size");
  const steps: [string, () => Promise<void>][] = [
    ["size 32", () => size.fill("32")],
    ["size 14", () => size.fill("14")],
    ["size 44", () => size.fill("44")],
    ["size 26", () => size.fill("26")],
    ["Literata", () => page.getByRole("radio", { name: /Literata/ }).click()],
    ["Atkinson", () => page.getByRole("radio", { name: /Atkinson/ }).click()],
    ["OpenDyslexic", () => page.getByRole("radio", { name: /OpenDyslexic/ }).click()],
    ["loose", () => page.getByRole("radio", { name: "Loose line spacing" }).click()],
    ["wide", () => page.getByRole("radio", { name: "Wide margins" }).click()],
    ["justify", () => page.getByLabel("Justify text").click()],
    ["hyphens off", () => page.getByLabel("Hyphenation").click()],
  ];
  const log: string[] = [];
  for (const [name, act] of steps) {
    await act();
    await settled(page);
    const kept = await onScreen(page, start.offset);
    log.push(`${name}:${kept ? "kept" : "LOST"}:${await page.getByTestId("page-label").textContent()}`);
    expect(kept, `"${start.words}" still on screen after ${name}`).toBe(true);
  }
  if (pad(info.project.name)) {
    await closeSettings(page);
    await page.screenshot({ path: `${shots}/settings_ipad_mini_big_text_dyslexic.png` });
    await openSettings(page);
  }
  // A dragged slider: many small steps in a row (each one a reflow request).
  await size.focus();
  for (let i = 0; i < 10; i++) await page.keyboard.press("ArrowLeft");
  await settled(page);
  expect(await onScreen(page, start.offset), "after dragging the size slider").toBe(true);
  // Back to the defaults: the very same page as before, not one earlier (no drift).
  await page.getByRole("button", { name: "Reset text" }).click();
  await settled(page);
  expect(await onScreen(page, start.offset)).toBe(true);
  await expect(page.getByTestId("page-label")).toHaveText(startLabel!);
  expect((await probe(page))!.offset).toBe(start.offset);
  console.log(`POSITION ${info.project.name} ${startLabel} "${start.words}" ${log.join(" ")}`);
});

test("highlights and jump links still land after a size change; settings persist", async ({ page }) => {
  test.setTimeout(90_000);
  await mockAi(page);
  await fresh(page);
  await openChapter(page);
  await forward(page, 2);
  // Keep the first sentence on this page.
  const kept = await page.evaluate(() => {
    const doc = document.querySelector("iframe")!.contentDocument!;
    const width = doc.documentElement.clientWidth;
    for (const p of doc.querySelectorAll("#flow p")) {
      const r = p.getClientRects()[0];
      if (r && r.left >= 0 && r.left < width && (p.textContent || "").length > 80) {
        const node = p.firstChild as Text;
        const range = doc.createRange();
        range.setStart(node, 0);
        range.setEnd(node, Math.min(node.data.length, 40));
        doc.getSelection()!.removeAllRanges();
        doc.getSelection()!.addRange(range);
        doc.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
        return range.toString();
      }
    }
    return "";
  });
  expect(kept.length).toBeGreaterThan(20);
  await page.getByTestId("chips").getByRole("button", { name: "Save to Vault" }).click();
  await expect(page.getByTestId("saved")).toBeVisible();
  await page.keyboard.press("Escape");
  await openSettings(page);
  await page.getByLabel("Text size").fill("30");
  await page.getByRole("radio", { name: /Literata/ }).click();
  await page.getByRole("radio", { name: "Dark" }).click();
  await settled(page);
  await closeSettings(page);
  // The kept passage is still painted, with the same text.
  const painted = await page.evaluate(() => {
    const doc = document.querySelector("iframe")!.contentDocument!;
    const view = doc.defaultView as unknown as { CSS: { highlights: Map<string, Set<Range>> } };
    const set = view.CSS.highlights.get("vellum");
    return set ? [...set].map((range) => range.toString()) : [];
  });
  expect(painted).toContain(kept);
  // Jump back from the Vault at the new size.
  await page.getByRole("button", { name: /Library/ }).first().click();
  await page.getByRole("button", { name: "Vault" }).click();
  await page.getByTestId("vault-item").first().locator(".quote").click();
  await expect.poll(() => page.evaluate(() => window.__vellumFlash?.text)).toBe(kept);
  expect(await page.evaluate(() => window.__vellumFlash?.inView)).toBe(true);
  // Reload: size, font and theme come back.
  await page.reload();
  await expect(page.getByTestId("page-label")).toHaveText(/Page \d+/, { timeout: 15_000 });
  await expect(page.getByTestId("reader")).toHaveAttribute("data-theme", "dark");
  const style = await page.evaluate(() => { const flow = document.querySelector("iframe")!.contentDocument!.getElementById("flow")!; const s = getComputedStyle(flow); return { size: s.fontSize, family: s.fontFamily }; });
  expect(style.family).toContain("Literata");
  expect(parseFloat(style.size)).toBeCloseTo(30 * 0.94, 0);
});

test("Dusk, Ink and Moon are in Text and display; Paper grain is off until turned on, and both persist", async ({ page }) => {
  await mockAi(page);
  await fresh(page);
  await openChapter(page);
  await openSettings(page);
  for (const name of ["Dusk", "Ink", "Moon"]) await expect(page.getByRole("radio", { name, exact: true })).toBeVisible();
  await page.getByRole("radio", { name: "Dusk", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dusk");
  await expect(page.getByTestId("reader")).toHaveAttribute("data-theme", "dusk");
  const grain = page.getByTestId("grain-toggle");
  await expect(grain).not.toBeChecked();
  await expect(page.locator("html")).not.toHaveAttribute("data-grain", "1");
  await grain.check();
  await expect(page.locator("html")).toHaveAttribute("data-grain", "1");
  await closeSettings(page);
  // Settings writes are debounced 250ms; wait so a reload keeps Dusk and grain.
  await page.waitForTimeout(400);
  await page.reload();
  await expect(page.getByTestId("page-label")).toHaveText(/Page \d+/, { timeout: 15_000 });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dusk");
  await expect(page.locator("html")).toHaveAttribute("data-grain", "1");
  const paper = await page.evaluate(() => getComputedStyle(document.querySelector("iframe")!.contentDocument!.documentElement).backgroundColor);
  expect(paper).toMatch(/rgb\(\s*178,\s*175,\s*167\s*\)/);
});

function luminance(rgb: number[]) {
  const [r, g, b] = rgb.map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: number[], b: number[]) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
function parse(color: string): number[] {
  const hex = /^#([0-9a-f]{6})$/i.exec(color);
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)).concat(1);
  const m = /rgba?\(([^)]+)\)/.exec(color)!;
  const parts = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
  return [parts[0], parts[1], parts[2], parts[3] ?? 1];
}
const over = (top: number[], under: number[]) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3]));

test("each theme: page, highlight, popover, panel, Vault and chrome meet WCAG AA contrast", async ({ page }, info) => {
  test.skip(!["chromium", "ipad-mini"].includes(info.project.name), "colours checked on two engines");
  test.setTimeout(240_000);
  await mockAi(page);
  await fresh(page);
  await openChapter(page);
  const report: string[] = [];
  for (const theme of THEME_ORDER) {
    const t = THEMES[theme];
    // Highlighted text: the text on the highlight blended over the page.
    const hl = over(parse(t.hl), parse(t.paper));
    const pairs: [string, number][] = [["text/paper", contrast(parse(t.read), parse(t.paper))], ["muted/paper", contrast(parse(t.muted), parse(t.paper))], ["text/highlight", contrast(parse(t.read), hl)], ["muted/panel", contrast(parse(t.muted), parse(t.panel))], ["text/panel", contrast(parse(t.read), parse(t.panel))], ["muted/bg", contrast(parse(t.muted), parse(t.bg))]];
    // And what the browser actually painted.
    await openSettings(page);
    await page.getByRole("radio", { name: t.label, exact: true }).click();
    await expect(page.getByTestId("reader")).toHaveAttribute("data-theme", theme);
    if (pad(info.project.name) && theme === "light") await page.screenshot({ path: `${shots}/settings_ipad_mini_panel.png` });
    const painted = await page.evaluate(() => {
      const bgOf = (el: Element | null): string => {
        for (let node = el; node; node = node.parentElement) {
          const bg = getComputedStyle(node).backgroundColor;
          if (bg && !/rgba\(0, 0, 0, 0\)|transparent/.test(bg)) return bg;
        }
        return "rgb(255, 255, 255)";
      };
      const pick = (selector: string, root: Document = document) => { const el = root.querySelector(selector); return el ? { fg: getComputedStyle(el).color, bg: bgOf(el) } : null; };
      const doc = document.querySelector("iframe")!.contentDocument!;
      return {
        frame: pick("#flow p", doc), label: pick(".page-label"), chapter: pick(".chapter"), panelValue: pick(".settings .set-value"), panelNote: pick(".settings .font small"),
      };
    });
    for (const [name, pair] of Object.entries(painted)) if (pair) pairs.push([`painted ${name}`, contrast(parse(pair.fg), parse(pair.bg))]);
    await closeSettings(page);
    // Popover.
    await page.evaluate(() => {
      const doc = document.querySelector("iframe")!.contentDocument!;
      const p = [...doc.querySelectorAll("#flow p")].find((el) => (el.textContent || "").length > 60)!;
      const range = doc.createRange();
      range.setStart(p.firstChild!, 0);
      range.setEnd(p.firstChild!, 20);
      doc.getSelection()!.removeAllRanges();
      doc.getSelection()!.addRange(range);
      doc.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
    await expect(page.getByTestId("chips")).toBeVisible();
    await expect(page.locator(".pop")).toHaveCSS("opacity", "1");
    const pop = await page.evaluate(() => { const el = document.querySelector(".pop .chip")!; const box = document.querySelector(".pop")!; return { fg: getComputedStyle(el).color, bg: getComputedStyle(box).backgroundColor }; });
    pairs.push(["painted popover", contrast(parse(pop.fg), parse(pop.bg))]);
    if (pad(info.project.name)) await page.screenshot({ path: `${shots}/settings_ipad_mini_theme_${theme}.png` });
    if (theme === "light") await page.getByTestId("chips").getByRole("button", { name: "Save to Vault" }).click();
    else await page.keyboard.press("Escape");
    const failing = pairs.filter(([, ratio]) => ratio < 4.5);
    report.push(`${theme}: ${pairs.map(([name, ratio]) => `${name}=${ratio.toFixed(1)}`).join(" ")}`);
    expect(failing.map(([name, ratio]) => `${theme} ${name} ${ratio.toFixed(2)}`)).toEqual([]);
  }
  // The Vault in each night theme too.
  await page.getByRole("button", { name: /Library/ }).first().click();
  await page.getByRole("button", { name: "Vault" }).click();
  const vault = await page.evaluate(() => { const el = document.querySelector(".vault .lede, .vault .count, .vault .note, .vault p") || document.body; const bg = getComputedStyle(document.querySelector(".vault")!).backgroundColor; return { fg: getComputedStyle(el).color, bg }; });
  expect(contrast(parse(vault.fg), parse(vault.bg))).toBeGreaterThanOrEqual(4.5);
  if (pad(info.project.name)) await page.screenshot({ path: `${shots}/settings_ipad_mini_vault_black.png` });
  await page.getByRole("button", { name: /Library/ }).first().click();
  await expect(page.getByRole("button", { name: "Vault" })).toBeVisible();
  const lib = await page.evaluate(() => ({ fg: getComputedStyle(document.body).color, bg: getComputedStyle(document.body).backgroundColor }));
  expect(contrast(parse(lib.fg), parse(lib.bg))).toBeGreaterThanOrEqual(4.5);
  if (pad(info.project.name)) await page.screenshot({ path: `${shots}/settings_ipad_mini_library_black.png` });
  console.log(`CONTRAST ${info.project.name}\n${report.join("\n")}`);
});

test("brightness dims below the screen's minimum, over everything, without blocking taps, selection or the Pencil", async ({ page }, info) => {
  test.setTimeout(120_000);
  await mockAi(page);
  await fresh(page);
  await openChapter(page);
  await openSettings(page);
  const brightness = page.getByRole("slider", { name: "Brightness" });
  await brightness.fill("10");
  await page.getByLabel("Warmth").fill("60");
  const dim = page.getByTestId("dimmer");
  await expect(dim).toHaveCSS("opacity", "0.81");
  await expect(page.getByTestId("brightness-value")).toHaveText("10%");
  // Covers the panel too, and takes no pointer events.
  const layer = await page.evaluate(() => {
    const dimmer = document.querySelector("[data-testid=dimmer]")!;
    const style = getComputedStyle(dimmer);
    const panel = document.querySelector("[data-testid=settings]")!;
    const box = panel.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + 40);
    return { z: Number(style.zIndex), pe: style.pointerEvents, panelZ: Number(getComputedStyle(panel).zIndex), hitInPanel: panel.contains(hit), fixed: style.position, w: dimmer.getBoundingClientRect().width >= innerWidth, h: dimmer.getBoundingClientRect().height >= innerHeight };
  });
  expect(layer).toMatchObject({ pe: "none", hitInPanel: true, fixed: "fixed", w: true, h: true });
  expect(layer.z).toBeGreaterThan(layer.panelZ);
  if (pad(info.project.name)) await page.screenshot({ path: `${shots}/settings_ipad_mini_dimming_panel.png` });
  // Swipe the panel down to dismiss (or tap outside).
  const grab = (await page.getByTestId("settings-grab").boundingBox())!;
  await page.mouse.move(grab.x + grab.width / 2, grab.y + grab.height / 2);
  await page.mouse.down();
  await page.mouse.move(grab.x + grab.width / 2, grab.y + 60, { steps: 4 });
  await page.mouse.move(grab.x + grab.width / 2, grab.y + 140, { steps: 4 });
  await page.mouse.up();
  await expect(page.getByTestId("settings")).toHaveCount(0);

  // A real tap on the right edge of the page still turns it.
  const frame = (await page.locator("iframe[data-testid=page]").boundingBox())!;
  const before = await page.getByTestId("page-label").textContent();
  const x = frame.x + frame.width * 0.9;
  const y = frame.y + frame.height * 0.5;
  expect(await page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.tagName, [x, y])).toBe("IFRAME");
  if (touch(info.project.name)) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
  // On touch screens only a swipe turns: the tap reaches the page and shows the bar instead.
  const swipeOnce = () => page.evaluate(() => {
      const doc = document.querySelector("iframe")!.contentDocument!;
      const w = doc.documentElement.clientWidth;
      const init = { pointerType: "touch", isPrimary: true, pointerId: 7, bubbles: true, clientY: 300 };
      doc.body.dispatchEvent(new PointerEvent("pointerdown", { ...init, clientX: w * 0.7 }));
      for (let i = 1; i <= 8; i++) doc.body.dispatchEvent(new PointerEvent("pointermove", { ...init, cancelable: true, clientX: w * (0.7 - 0.05 * i) }));
      doc.body.dispatchEvent(new PointerEvent("pointerup", { ...init, clientX: w * 0.3 }));
    });
  if (touch(info.project.name)) {
    await page.waitForTimeout(400);
    await expect(page.getByTestId("page-label")).toHaveText(before!);
    await swipeOnce(); // where a tap used to turn, a swipe does
  }
  await expect(page.getByTestId("page-label")).not.toHaveText(before!);
  if (touch(info.project.name)) {
    // A horizontal swipe turns too (synthetic touch pointers; Playwright has no swipe gesture).
    const afterTap = await page.getByTestId("page-label").textContent();
    await page.waitForTimeout(500);
    await swipeOnce();
    await expect(page.getByTestId("page-label")).not.toHaveText(afterTap!);
  }

  // Selecting with a real mouse drag works through the layer (desktop engines).
  if (!touch(info.project.name)) {
    const line = await page.evaluate(() => {
      const doc = document.querySelector("iframe")!.contentDocument!;
      const width = doc.documentElement.clientWidth;
      const p = [...doc.querySelectorAll("#flow p")].find((el) => { const r = el.getClientRects()[0]; return r && r.left >= 0 && r.left < width && (el.textContent || "").length > 120; })!;
      const r = p.getClientRects()[0];
      const box = document.querySelector("iframe")!.getBoundingClientRect();
      return { x: box.left + r.left + 4, y: box.top + r.top + 8 };
    });
    await page.mouse.move(line.x, line.y);
    await page.mouse.down();
    await page.mouse.move(line.x + 160, line.y, { steps: 6 });
    await page.mouse.up();
    await expect(page.getByTestId("chips")).toBeVisible();
    // And a chip takes a real click under the dimming.
    await page.getByTestId("chips").getByRole("button", { name: "Save to Vault" }).click();
    await expect(page.getByTestId("saved")).toBeVisible();
    await page.keyboard.press("Escape");
  } else {
    // Touch: a programmatic selection plus mouseup, as a finger-up would; then the Save chip takes a real tap.
    const phrase = await page.evaluate(() => {
      const doc = document.querySelector("iframe")!.contentDocument!;
      const width = doc.documentElement.clientWidth;
      const p = [...doc.querySelectorAll("#flow p")].find((el) => { const r = el.getClientRects()[0]; return r && r.left >= 0 && r.left < width && (el.textContent || "").length > 120; })!;
      return (p.textContent || "").trim().slice(0, 40);
    });
    await select(page, phrase);
    await expect(page.getByTestId("chips")).toBeVisible({ timeout: 15_000 });
    const chip = (await page.getByTestId("chips").getByRole("button", { name: "Save to Vault" }).boundingBox())!;
    await page.touchscreen.tap(chip.x + chip.width / 2, chip.y + chip.height / 2);
    await expect(page.getByTestId("saved")).toBeVisible();
    await page.keyboard.press("Escape");
  }
  // Apple Pencil writes under the dimming layer (the writing surface is what the pen hits).
  const line = await page.evaluate(() => {
    const doc = document.querySelector("iframe")!.contentDocument!;
    const view = doc.defaultView as unknown as { CSS: { highlights: Map<string, Set<Range>> } };
    const range = [...view.CSS.highlights.get("vellum")!][0];
    const rects = [...range.getClientRects()];
    const box = document.querySelector("iframe")!.getBoundingClientRect();
    return { left: box.left + rects[0].left, bottom: box.top + rects[rects.length - 1].bottom };
  });
  const strokes = wordStrokes("IDEA", line.left + 8, line.bottom + 8, 30);
  await draw(page, strokes.slice(0, 1), { type: "pen", firstInFrame: true });
  await expect(page.getByTestId("ink-session")).toBeVisible();
  const hitCanvas = await page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.getAttribute("data-testid"), [line.left + 60, line.bottom + 20]);
  expect(hitCanvas).toBe("ink-canvas");
  await page.getByRole("button", { name: "Cancel" }).click();

  // Page turns stay smooth under the layer: frame gaps while turning, dimmed vs not.
  const turns = async () => page.evaluate(async () => {
    const gaps: number[] = [];
    let last = performance.now();
    let run = true;
    const tick = () => { const now = performance.now(); gaps.push(now - last); last = now; if (run) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    const times: number[] = [];
    let turned = 0;
    const label = () => document.querySelector("[data-testid=page-label]")?.textContent;
    for (let i = 0; i < 12; i++) {
      const before = label();
      window.dispatchEvent(new KeyboardEvent("keydown", { key: i % 2 ? "ArrowLeft" : "ArrowRight", bubbles: true }));
      await new Promise((r) => setTimeout(r, 120));
      if (label() !== before) turned++;
      times.push(window.__vellumPerf?.turnMs ?? 0);
    }
    run = false;
    gaps.sort((a, b) => a - b);
    return { turned, p95: Math.round(gaps[Math.floor(gaps.length * 0.95)] * 10) / 10, max: Math.round(gaps[gaps.length - 1]), turnMax: Math.max(...times) };
  });
  const dimmed = await turns();
  await openSettings(page);
  await brightness.fill("100");
  await page.getByLabel("Warmth").fill("0");
  await closeSettings(page);
  await expect(dim).toBeHidden();
  const plain = await turns();
  console.log(`DIM ${info.project.name} dimmed=${JSON.stringify(dimmed)} plain=${JSON.stringify(plain)}`);
  expect(dimmed.turned).toBeGreaterThanOrEqual(10);
  expect(dimmed.p95).toBeLessThan(40);

  // Per device: survives a reload in the reader, and does not dim the library or Vault.
  await openSettings(page);
  await brightness.fill("35");
  await closeSettings(page);
  await page.waitForTimeout(300);
  await page.goto("/");
  await expect(page.getByTestId("library")).toBeVisible();
  await expect(page.getByTestId("dimmer")).toHaveCount(0);
  if (pad(info.project.name)) await page.screenshot({ path: `${shots}/settings_ipad_mini_library_undimmed.png` });
  await page.getByRole("button", { name: "Pride and Prejudice" }).first().click();
  await expect(page.getByTestId("page-label")).toHaveText(/Page \d+/);
  await expect(page.getByTestId("dimmer")).toHaveCSS("opacity", String(Math.round(0.65 * 0.9 * 1000) / 1000));
  if (pad(info.project.name)) await page.screenshot({ path: `${shots}/settings_ipad_mini_dimmed_35.png` });
});

test("reflow speed: a long chapter at a size change (iPad mini emulation)", async ({ page }, info) => {
  test.skip(!info.project.name.startsWith("ipad") && info.project.name !== "chromium", "timed on iPad mini and desktop");
  test.setTimeout(120_000);
  await fresh(page);
  await page.setInputFiles("input[type=file]", [BOOK]);
  await openBook(page, "Pride and Prejudice");
  await page.getByRole("button", { name: "Contents" }).click();
  // The longest chapter in the book's opening third.
  await page.getByTestId("toc").getByRole("button", { name: /CHAPTER XVIII\./ }).click();
  await expect(page.getByTestId("page-label")).toHaveText(/Page \d+/);
  await forward(page, 2);
  await openSettings(page);
  const rows: { change: string; ms: number; pages: number; chars: number }[] = [];
  const chars = await page.evaluate(() => document.querySelector("iframe")!.contentDocument!.getElementById("flow")!.textContent!.length);
  for (const [change, act] of [
    ["20→28", () => page.getByLabel("Text size").fill("28")],
    ["28→14", () => page.getByLabel("Text size").fill("14")],
    ["14→20", () => page.getByLabel("Text size").fill("20")],
    ["Literata", () => page.getByRole("radio", { name: /Literata/ }).click()],
    ["loose", () => page.getByRole("radio", { name: "Loose line spacing" }).click()],
    ["justify", () => page.getByLabel("Justify text").click()],
  ] as [string, () => Promise<void>][]) {
    const before = await page.getByTestId("reader").getAttribute("data-layout");
    await act();
    await expect(page.getByTestId("reader")).not.toHaveAttribute("data-layout", before!);
    await settled(page);
    const perf = await page.evaluate(() => window.__vellumPerf || {});
    rows.push({ change, ms: perf.reflowMs || 0, pages: perf.reflowPages || 0, chars });
  }
  // Theme only repaints (no reflow).
  const before = await page.getByTestId("reader").getAttribute("data-layout");
  const t0 = Date.now();
  await page.getByRole("radio", { name: "Dark" }).click();
  await expect(page.getByTestId("reader")).toHaveAttribute("data-theme", "dark");
  const themeMs = Date.now() - t0;
  expect(await page.getByTestId("reader").getAttribute("data-layout")).toBe(before);
  console.log(`REFLOW ${info.project.name} window=${chars} chars ${rows.map((row) => `${row.change}=${row.ms}ms/${row.pages}p`).join(" ")} theme=${themeMs}ms(no reflow)`);
  for (const row of rows) expect(row.ms, row.change).toBeLessThan(400);
});
