import { deflateSync } from "node:zlib";
import { strToU8, zipSync } from "fflate";

/** Synthetic EPUBs that copy the habits of two real-world messy files (a Calibre conversion split into files, and a one-file hand-made book). */

function crc32(bytes: Uint8Array): number {
  let c = ~0;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

export function png(width: number, height: number, rgb: [number, number, number]): Uint8Array {
  const row = new Uint8Array(1 + width * 3);
  for (let x = 0; x < width; x++) row.set(rgb, 1 + x * 3);
  const raw = new Uint8Array(row.length * height);
  for (let y = 0; y < height; y++) raw.set(row, y * row.length);
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    out.set(strToU8(type), 4);
    out.set(data, 8);
    view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
  };
  const head = new Uint8Array(13);
  const hv = new DataView(head.buffer);
  hv.setUint32(0, width);
  hv.setUint32(4, height);
  head[8] = 8;
  head[9] = 2;
  const parts = [Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw)), chunk("IEND", new Uint8Array())];
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.length; }
  return all;
}

const CONTAINER = '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>';
const page = (body: string) => `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>x</title><link rel="stylesheet" href="stylesheet.css" type="text/css"/><style>p{text-indent:3em}</style></head><body class="calibre">${body}</body></html>`;
const sentence = "The wind came off the desert at dusk and we talked about the engine, the maps, the weather and the long road home. ";
const prose = (n: number) => Array.from({ length: n }, (_, i) => `<p class="calibre2">${sentence.repeat(3)}Paragraph ${i + 1}.</p>`).join("\n");

export const CALIBRE = { title: "Calibre Style Book", chapters: ["Chapter One", "Chapter Two"] };

/** Calibre split: index_split_NNN.html, a full-page cover image, a blockquote contents page with filepos links, a web link, a dead "#" link and a download link. */
export function calibreStyle(): Uint8Array {
  const files: Record<string, Uint8Array> = {
    mimetype: strToU8("application/epub+zip"),
    "META-INF/container.xml": strToU8(CONTAINER),
    "content.opf": strToU8(`<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${CALIBRE.title}</dc:title><dc:creator>Test Author</dc:creator><dc:language>en</dc:language><dc:identifier id="id">calibre-style</dc:identifier></metadata><manifest><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/><item id="s0" href="index_split_000.html" media-type="application/xhtml+xml"/><item id="s1" href="index_split_001.html" media-type="application/xhtml+xml"/><item id="s2" href="index_split_002.html" media-type="application/xhtml+xml"/><item id="s3" href="index_split_003.html" media-type="application/xhtml+xml"/><item id="cov" href="cover.png" media-type="image/png"/></manifest><spine toc="ncx"><itemref idref="s0"/><itemref idref="s1"/><itemref idref="s2"/><itemref idref="s3"/></spine></package>`),
    "toc.ncx": strToU8(`<?xml version="1.0"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><navMap><navPoint id="a" playOrder="1"><navLabel><text>Cover</text></navLabel><content src="index_split_000.html"/></navPoint><navPoint id="b" playOrder="2"><navLabel><text>Contents</text></navLabel><content src="index_split_001.html"/></navPoint><navPoint id="c" playOrder="3"><navLabel><text>${CALIBRE.chapters[0]}</text></navLabel><content src="index_split_002.html"/></navPoint><navPoint id="d" playOrder="4"><navLabel><text>${CALIBRE.chapters[1]}</text></navLabel><content src="index_split_003.html"/></navPoint></navMap></ncx>`),
    "cover.png": png(600, 1000, [180, 90, 40]),
    "index_split_000.html": strToU8(page('<div style="text-align:center;margin:0;width:600px"><img src="cover.png" alt="Cover" width="600" height="1000" style="width:600px;height:1000px"/></div>')),
    "index_split_001.html": strToU8(page(`<p id="filepos1" class="calibre_"><span class="calibre1">Contents</span></p>
<blockquote id="filepos2" class="calibre_12"><a href="index_split_002.html#filepos100">${CALIBRE.chapters[0]}</a></blockquote>
<blockquote id="filepos3" class="calibre_13"><a href="index_split_003.html#filepos200">${CALIBRE.chapters[1]}</a></blockquote>
<blockquote id="filepos4" class="calibre_13"><a href="index_split_003.html#filepos300">A Section Inside Chapter Two</a></blockquote>
<p class="calibre3" style="margin:0pt; border:0pt; height:1em"> </p>
<p class="calibre_14"><a href="#">A link to nowhere</a></p>
<p class="calibre_14"><a href="missing/nothing.html#x">A link to a file the book does not have</a></p>
<p class="calibre_14"><a href="https://example.org/more" target="_blank" download="evil.zip">The publisher's website</a></p>
<p class="calibre_14"><a href="index_split_002.html" download>Download chapter one</a></p>`)),
    "index_split_002.html": strToU8(page(`<h1 id="filepos100">${CALIBRE.chapters[0]}</h1>\n${prose(14)}`)),
    "index_split_003.html": strToU8(page(`<h1 id="filepos200">${CALIBRE.chapters[1]}</h1>\n${prose(10)}\n<h2 id="filepos300">A Section Inside Chapter Two</h2>\n${prose(10)}`)),
  };
  return zipSync(files, { level: 0 });
}

export const ONEFILE = { title: "One File Book", chapters: ["The Craft", "The Men", "The Tool"] };

/** One big XHTML file: title page in spans, blank paragraphs as spacing, a contents list of dead "#" links, chapter titles as plain spans. */
export function oneFile(): Uint8Array {
  const blank = '<p class="calibre2"> </p>';
  const chapter = (n: number, name: string) => `<div class="s1">${blank}${blank}${blank}<p class="calibre2"><span class="none5">${n}</span></p><p class="calibre2"><span class="none5">${name}</span></p>${blank}</div><div class="s2">${prose(12)}</div>`;
  const body = `<div class="calibre1"><div class="s"><p class="calibre2"><span class="none">${ONEFILE.title}</span></p><p class="calibre2"><span class="none1">by</span></p><p class="calibre2"><span class="none1">Test Author</span></p>${blank}${blank}</div><div class="s1">${blank}</div>
<div class="s"><p class="calibre2"><span class="none1">Contents</span></p></div>
<div class="s1">${ONEFILE.chapters.map((c, i) => `<p class="calibre2">    <span class="none3"> ${i + 1}.     </span><a href="#" class="calibre3"><span class="none4">${c}</span></a></p>`).join("")}</div>
<div class="s1">${blank}${blank}${blank}</div><div class="s1">${blank}</div>
${ONEFILE.chapters.map((c, i) => chapter(i + 1, c)).join("")}</div>`;
  const files: Record<string, Uint8Array> = {
    mimetype: strToU8("application/epub+zip"),
    "META-INF/container.xml": strToU8(CONTAINER),
    "content.opf": strToU8(`<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${ONEFILE.title}</dc:title><dc:creator>Test Author</dc:creator><dc:language>en</dc:language><dc:identifier id="id">one-file</dc:identifier></metadata><manifest><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/><item id="s0" href="index_split_000.xhtml" media-type="application/xhtml+xml"/></manifest><spine toc="ncx"><itemref idref="s0"/></spine></package>`),
    "toc.ncx": strToU8(`<?xml version="1.0"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><navMap><navPoint id="a" playOrder="1"><navLabel><text>${ONEFILE.title}</text></navLabel><content src="index_split_000.xhtml"/></navPoint></navMap></ncx>`),
    "index_split_000.xhtml": strToU8(page(body)),
  };
  return zipSync(files, { level: 0 });
}
