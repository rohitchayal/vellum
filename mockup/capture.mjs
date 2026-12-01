import { webkit } from "playwright";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(root, "screenshots");
fs.mkdirSync(out, { recursive: true });

const types = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".woff2": "font/woff2",
  ".png": "image/png",
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  let pathname = decodeURIComponent(url.pathname);
  if (pathname.endsWith("/")) pathname += "index.html";
  const file = path.normalize(path.join(root, pathname));
  if (!file.startsWith(root)) {
    res.writeHead(403);
    res.end();
    return;
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404);
      res.end("not found");
      return;
    }
    res.writeHead(200, { "content-type": types[path.extname(file)] || "application/octet-stream" });
    res.end(data);
  });
});

await new Promise((resolve) => server.listen(4731, "127.0.0.1", resolve));

const shots = [
  ["empty", "empty"],
  ["piles", "piles"],
  ["grid", "grid"],
  ["reader-light", "reader_light"],
  ["reader-sepia", "reader_sepia"],
  ["reader-dark", "reader_dark"],
  ["word", "companion_word"],
  ["passage", "companion_passage"],
  ["ask", "companion_ask"],
  ["highlights", "highlights"],
];

const browser = await webkit.launch();

async function shoot(size, width, height) {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  for (const [screen, name] of shots) {
    await page.goto(`http://127.0.0.1:4731/?screen=${screen}&size=${size}`, { waitUntil: "load" });
    await page.waitForSelector("body[data-ready='1']");
    const fontsOk = await page.evaluate(async () => {
      await document.fonts.ready;
      window.placePopover();
      return document.fonts.check("20px Newsreader") && document.fonts.check("16px Outfit");
    });
    if (!fontsOk) throw new Error(`Fonts did not load for ${size} ${screen}`);
    const file = path.join(out, `${size}_${name}.png`);
    await page.screenshot({ path: file, type: "png" });
    console.log(file);
  }
  await context.close();
}

await shoot("desktop", 1440, 900);
await shoot("phone", 390, 844);

const { execFileSync } = await import("node:child_process");
execFileSync("python3", ["-c", `
from pathlib import Path
from PIL import Image
root = Path(${JSON.stringify(out)})
for p in root.glob("*.png"):
    if p.name == "board_flow.png":
        continue
    im = Image.open(p).convert("RGB")
    im.save(p, "PNG", optimize=True)
`], { stdio: "inherit" });

const board = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 2 });
const page = await board.newPage();
await page.goto("http://127.0.0.1:4731/board.html", { waitUntil: "load" });
const broken = await page.evaluate(async () => {
  await document.fonts.ready;
  await Promise.all([...document.images].map((img) => img.decode().catch(() => null)));
  return [...document.images].filter((img) => !img.naturalWidth).map((img) => img.getAttribute("src"));
});
if (broken.length) throw new Error(`Board images failed: ${broken.join(", ")}`);
await page.screenshot({ path: path.join(out, "board_flow.png"), type: "png", fullPage: true });
console.log(path.join(out, "board_flow.png"));

await browser.close();
server.close();
