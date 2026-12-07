// Opt-in measurement (PEN_MEASURE=1): a long Pencil stroke in margin mode, one move per frame. For each move:
// the handler's cost (synchronous dispatch time) and input-to-next-frame (dispatch to the next animation frame,
// the earliest the stroke can be on screen). Prints a JSON line; asserts nothing.
import { test } from "playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { makeEpub } from "../tests/fixture";
import { mockAi, openBook } from "./helpers";

test.skip(!process.env.PEN_MEASURE, "measurement only");
mkdirSync("e2e/fixtures", { recursive: true });
writeFileSync("e2e/fixtures/pen-latency.epub", makeEpub({ title: "Pen Latency", author: "Test Author", chapters: 2, paragraphs: 12 }));
test.use({ serviceWorkers: "block", hasTouch: true });

test("pen latency", async ({ page }, info) => {
  if (process.env.PEN_NOBLEND) await page.addInitScript(() => { (window as unknown as { __vellumBlendLive: boolean }).__vellumBlendLive = false; });
  await mockAi(page);
  await page.goto("/");
  await page.evaluate(() => { indexedDB.deleteDatabase("vellum"); localStorage.clear(); localStorage.setItem("vellum:chrome-hold", "1"); localStorage.setItem("vellum:margin-text:seen", "1"); });
  await page.reload();
  await page.setInputFiles("input[type=file]", ["e2e/fixtures/pen-latency.epub"]);
  await openBook(page, "Pen Latency");
  await page.getByTestId("margin-mode").click();
  await page.getByTestId("margin-setup-close").click({ timeout: 2000 }).catch(() => undefined);
  await page.waitForTimeout(800);
  const runs = [] as unknown[];
  const idle = await page.evaluate(async () => { const t: number[] = []; let p = await new Promise<number>((r) => requestAnimationFrame(r)); for (let i = 0; i < 60; i++) { const n = await new Promise<number>((r) => requestAnimationFrame(r)); t.push(n - p); p = n; } return +(t.reduce((a, b) => a + b, 0) / t.length).toFixed(2); });
  console.log("IDLE " + idle);
  for (const where of ["side", "text", "long"] as const) {
    const r = await page.evaluate(async ({ where, count }) => {
      const frame = document.querySelector("iframe[data-testid=page]") as HTMLIFrameElement;
      const doc = frame.contentDocument!;
      const View = frame.contentWindow as unknown as typeof window;
      const w = doc.documentElement.clientWidth;
      const x0 = where === "side" ? 10 : w * 0.3;
      const y0 = 260;
      const raf = () => new Promise<number>((res) => requestAnimationFrame(res));
      const target = doc.elementFromPoint(x0, y0) || doc.body;
      const ev = (kind: string, x: number, y: number) => new View.PointerEvent(kind, { bubbles: true, cancelable: true, pointerId: 900, pointerType: "pen", isPrimary: true, button: kind === "pointermove" ? -1 : 0, buttons: kind === "pointerup" ? 0 : 1, clientX: x, clientY: y, pressure: 0.5 });
      target.dispatchEvent(ev("pointerdown", x0, y0));
      await raf();
      const cost: number[] = [];
      const lag: number[] = [];
      const n = count || (where === "long" ? 900 : 240);
      for (let i = 1; i <= n; i++) {
        const x = x0 + (where === "side" ? (i % 40) * 1.5 : where === "long" ? (i % 300) * 1.4 : i * 1.6);
        const y = y0 + Math.sin(i / 6) * 14 + (where === "side" ? Math.floor(i / 40) * 22 : where === "long" ? Math.floor(i / 300) * 30 : 0);
        const t0 = performance.now();
        (doc.elementFromPoint(x, y) || doc.body).dispatchEvent(ev("pointermove", x, y));
        const t1 = performance.now();
        const t2 = await raf();
        cost.push(t1 - t0);
        lag.push(Math.max(0, t2 - t0));
      }
      (window as unknown as { __penDbg?: unknown }).__penDbg = { n };
      const t0 = performance.now();
      doc.body.dispatchEvent(ev("pointerup", x0, y0));
      const up = performance.now() - t0;
      const stat = (a: number[]) => { const s = [...a].sort((p, q) => p - q); return { mean: +(a.reduce((p, q) => p + q, 0) / a.length).toFixed(3), p95: +s[Math.floor(s.length * 0.95)].toFixed(3), max: +s[s.length - 1].toFixed(3) }; };
      return { where, handler: stat(cost), inputToFrame: stat(lag), up: +up.toFixed(2) };
    }, { where, count: Number(process.env.PEN_N || 0) });
    console.log("RUN " + JSON.stringify(r));
    runs.push(r);
    await page.waitForTimeout(600);
  }
  console.log("PENLAT " + JSON.stringify({ project: info.project.name, label: process.env.PEN_LABEL || "", runs }));
});
