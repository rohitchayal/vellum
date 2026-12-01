import { webkit } from "playwright";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const root = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(root, "screenshots");
fs.mkdirSync(out, { recursive: true });

const types = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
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

await new Promise((resolve) => server.listen(4737, "127.0.0.1", resolve));

const shots = [
  ["a", "desktop", 1440, 900, "piles_A_desktop.png"],
  ["a", "phone", 390, 844, "piles_A_phone.png"],
  ["b", "desktop", 1440, 900, "piles_B_desktop.png"],
  ["b", "phone", 390, 844, "piles_B_phone.png"],
  ["c", "desktop", 1440, 900, "piles_C_desktop.png"],
  ["c", "phone", 390, 844, "piles_C_phone.png"],
];

const browser = await webkit.launch();
for (const [dir, size, width, height, name] of shots) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:4737/directions.html?dir=${dir}&size=${size}`, { waitUntil: "load" });
  await page.waitForSelector("body[data-ready='1']");
  const ok = await page.evaluate(async () => {
    await document.fonts.ready;
    return document.fonts.check("20px Newsreader") && document.fonts.check("14px Outfit");
  });
  if (!ok) throw new Error(`fonts failed ${name}`);
  await page.screenshot({ path: path.join(out, name), type: "png" });
  console.log(name);
  await context.close();
}
await browser.close();
server.close();

execFileSync("python3", ["-c", `
from pathlib import Path
from PIL import Image
root = Path(${JSON.stringify(out)})
for name in ${JSON.stringify(shots.map((s) => s[4]))}:
    p = root / name
    im = Image.open(p).convert("RGB")
    im.save(p, "PNG", optimize=True)
    print(name, im.size)
`]);
