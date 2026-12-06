// Makes the PDF fixtures used by e2e/pdf.spec.ts (run: node e2e/pdf/make-sample.mjs). Committed output, so tests
// never depend on generating them. Text is original (no copyrighted book text).
import { chromium } from "playwright";
import { writeFileSync } from "node:fs";

const chapters = ["The Quiet Harbour", "Lanterns at Dusk", "A Map of Small Things", "The Long Tide", "Salt and Paper", "Home Again"];
const para = (c, i) => `Paragraph ${i + 1} of ${chapters[c]}. The harbour master counted the boats twice each evening, once for the ledger and once for himself, because a number written down is a promise and a number spoken aloud is a hope. Gulls argued over the nets while the light went amber, then grey, then a blue so deep it seemed to hum.`;
let body = `<section class="cover"><h1>The Harbour Ledger</h1><p>A test book for Vellum</p><p class="by">Ada Testwright</p></section>`;
chapters.forEach((name, c) => {
  body += `<section class="chap"><h2>Chapter ${c + 1}. ${name}</h2>`;
  for (let i = 0; i < 9; i++) body += `<p>${para(c, i)}</p>`;
  body += `</section>`;
});
const html = `<!doctype html><html><head><meta charset="utf-8"><title>The Harbour Ledger</title><style>
@page { size: A5; margin: 18mm 16mm; }
body { font: 11.5pt/1.5 Georgia, serif; color: #1b1b1b; }
.cover { height: 170mm; display: flex; flex-direction: column; justify-content: center; text-align: center; background: #23415e; color: #f4ead2; margin: -18mm -16mm; padding: 18mm 16mm; page-break-after: always; }
.cover h1 { font-size: 30pt; margin: 0 0 8mm; } .cover .by { margin-top: 20mm; letter-spacing: .2em; text-transform: uppercase; font-size: 10pt; }
.chap { page-break-before: always; } h2 { font-size: 16pt; margin: 0 0 6mm; }
</style></head><body>${body}</body></html>`;

const browser = await chromium.launch();
const page = await browser.newPage();
await page.setContent(html);
writeFileSync(new URL("./harbour.pdf", import.meta.url), await page.pdf({ format: "A5", printBackground: true, outline: true, tagged: true, displayHeaderFooter: false }));
// Mixed sizes, written by hand: a portrait page, a landscape one, then portrait again (Helvetica, no fonts embedded).
writeFileSync(new URL("./mixed.pdf", import.meta.url), handPdf([
  { w: 298, h: 420, text: "First page, portrait." },
  { w: 420, h: 298, text: "Second page, landscape and wide." },
  { w: 298, h: 420, text: "Third page, portrait again." },
], "Mixed Sizes", "Vellum Tests"));
await browser.close();
console.log("ok");

function handPdf(pages, title, author) {
  const objects = [];
  const add = (body) => { objects.push(body); return objects.length; };
  const catalog = add(null);
  const tree = add(null);
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const kids = pages.map((p) => {
    const content = `BT /F1 16 Tf 24 ${p.h - 48} Td (${p.text}) Tj ET`;
    const stream = add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    return add(`<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 ${p.w} ${p.h}] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${stream} 0 R >>`);
  });
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${tree} 0 R >>`;
  objects[tree - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;
  const info = add(`<< /Title (${title}) /Author (${author}) >>`);
  let out = "%PDF-1.4\n";
  const offsets = [];
  objects.forEach((body, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
