import { expect, test } from "playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
mkdirSync("e2e/fixtures", { recursive: true });
import { zipSync, strToU8 } from "fflate";
import { openBook, mockAi } from "./helpers";

test.use({ serviceWorkers: "block" });

// Synthetic EPUB that uses every common way of embedding a figure; the app must show all of them.
function figures() {
  const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC"), (c) => c.charCodeAt(0));
  const svg = strToU8('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect width="120" height="60" fill="orange"/></svg>');
  const ch = (body: string) => `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:xlink="http://www.w3.org/1999/xlink"><head><title>c</title></head><body>${body}</body></html>`;
  const files: Record<string, Uint8Array> = {
    mimetype: strToU8("application/epub+zip"),
    "META-INF/container.xml": strToU8('<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
    "OEBPS/content.opf": strToU8(`<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Figures Test</dc:title><dc:creator>T</dc:creator><dc:language>en</dc:language></metadata><manifest><item id="c1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/><item id="a" href="Images/fig%20one.png" media-type="image/png"/><item id="b" href="Images/FigTwo.png" media-type="image/png"/><item id="c" href="Images/diagram.svg" media-type="image/svg+xml"/></manifest><spine><itemref idref="c1"/></spine></package>`),
    "OEBPS/text/ch1.xhtml": strToU8(ch(`<p>Intro paragraph.</p>
<p><img id="rel-space" src="../Images/fig%20one.png" alt="a"/></p>
<p><img id="case" src="../images/figtwo.png" alt="b"/></p>
<p><img id="svgfile" src="../Images/diagram.svg" alt="c"/></p>
<svg id="svgwrap" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="100" height="100"><image id="svgimage" xlink:href="../Images/fig%20one.png" width="100" height="100"/></svg>
<div style="background:url(../Images/FigTwo.png)" id="cssbg">css bg</div>
<p>End paragraph.</p>`)),
    "OEBPS/Images/fig one.png": png, "OEBPS/Images/FigTwo.png": png, "OEBPS/Images/diagram.svg": svg,
  };
  return zipSync(files, { level: 0 });
}

test("EPUB figures: PNG (spaces, odd case), SVG file and SVG <image> all draw", async ({ page }) => {
  await mockAi(page);
  await page.goto("/");
  await page.evaluate(() => indexedDB.deleteDatabase("vellum"));
  await page.reload();
  writeFileSync("e2e/fixtures/_figures.epub", figures());
  await page.setInputFiles("input[type=file]", ["e2e/fixtures/_figures.epub"]);
  await openBook(page, "Figures Test");
  await expect.poll(() => page.evaluate(() => {
    const doc = document.querySelector("iframe")!.contentDocument!;
    return [...doc.querySelectorAll("img")].map((i) => i.naturalWidth > 0);
  })).toEqual([true, true, true]);
});
