// @vitest-environment node
import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { parseEpubBytes } from "../src/formats/epub/parse";
import { findPattern, masked } from "../src/formats/epub/toc";

const LOREM = "The pilot looked down at the long road of sand and thought about the years. ".repeat(12);
const page = (body: string) => `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>x</title></head><body>${body}</body></html>`;

type Book = { docs: Record<string, string>; ncx?: string; nav?: string };
function build({ docs, ncx, nav }: Book): Uint8Array {
  const names = Object.keys(docs);
  const files: Record<string, Uint8Array> = {
    mimetype: strToU8("application/epub+zip"),
    "META-INF/container.xml": strToU8('<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
  };
  const manifest = names.map((n, i) => `<item id="d${i}" href="${n}" media-type="application/xhtml+xml"/>`);
  names.forEach((n) => { files[n] = strToU8(page(docs[n])); });
  if (ncx) { files["toc.ncx"] = strToU8(ncx); manifest.push('<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>'); }
  if (nav) { files["nav.xhtml"] = strToU8(nav); manifest.push('<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'); }
  files["content.opf"] = strToU8(`<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Wind</dc:title><dc:creator>Saint-Exupery</dc:creator><dc:language>en</dc:language></metadata><manifest>${manifest.join("")}</manifest><spine${ncx ? ' toc="ncx"' : ""}>${names.map((_, i) => `<itemref idref="d${i}"/>`).join("")}</spine></package>`);
  return zipSync(files);
}
const ncxOf = (points: string) => `<?xml version="1.0"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><docTitle><text>Wind</text></docTitle><navMap>${points}</navMap></ncx>`;
const point = (n: number, label: string, src: string, kids = "") => `<navPoint id="p${n}" playOrder="${n}"><navLabel><text>${label}</text></navLabel><content src="${src}"/>${kids}</navPoint>`;
const read = (data: Uint8Array) => parseEpubBytes(data, { strict: true }).book;

describe("contents: the best list the book has", () => {
  it("a publisher's one-line NCX with a printed contents page of dead links: chapters are found where the book sets them", () => {
    const contents = ["The Craft", "The Men", "The Tool", "The Elements", "Oasis"].map((t, i) => `<p>${i + 1}. <a href="#"><span>${t}</span></a></p>`).join("");
    const chapter = (n: number, title: string) => `<p><span>${n}</span></p><p><span>${title}</span></p><p>${LOREM}</p>`;
    const book = read(build({
      docs: {
        "title.xhtml": "<p>Wind, Sand and Stars</p>",
        "a.xhtml": `<p>Contents</p>${contents}${chapter(1, "The Craft")}${chapter(2, "The Men")}${chapter(3, "The Tool")}`,
        "b.xhtml": `<h1 id="x">The Elements</h1><p>${LOREM}</p>${chapter(5, "0asis")}`,
      },
      ncx: ncxOf(point(1, "The Craft", "a.xhtml")),
    }));
    expect(book.toc.map((t) => t.title)).toEqual(["The Craft", "The Men", "The Tool", "The Elements", "Oasis"]);
    expect(book.toc.map((t) => t.spineIndex)).toEqual([1, 1, 1, 2, 2]);
    // The typo in the book itself is what the reader looks for, under the clean name.
    expect(book.toc[4]).toMatchObject({ title: "Oasis", find: "0asis" });
  });

  it("finds the right place by occurrence: words that also stand alone earlier in the chapter", () => {
    const re = findPattern("The Men");
    const doc = `<p><a href="#">The Men</a></p><p>The Men</p><p>x</p><p><span>The Men</span></p>`;
    const hits = [...masked(doc).matchAll(re)];
    expect(hits).toHaveLength(2);
  });

  it("uses the links of a printed contents page when they really go somewhere", () => {
    const links = ["One", "Two", "Three"].map((t, i) => `<p><a href="c${i}.xhtml#s${i}">${t}</a></p>`).join("");
    const book = read(build({
      docs: { "front.xhtml": `<h2>Contents</h2>${links}`, "c0.xhtml": `<p id="s0">${LOREM}</p>`, "c1.xhtml": `<p id="s1">${LOREM}</p>`, "c2.xhtml": `<p id="s2">${LOREM}</p>` },
      ncx: ncxOf(point(1, "Start", "front.xhtml")),
    }));
    expect(book.toc.map((t) => [t.title, t.spineIndex, t.anchor])).toEqual([["One", 1, "s0"], ["Two", 2, "s1"], ["Three", 3, "s2"]]);
  });

  it("falls back to the chapters' headings when there is no printed contents", () => {
    const book = read(build({
      docs: { "a.xhtml": `<h1>Alpha</h1><p>${LOREM}</p><h2 id="b">Beta</h2><p>${LOREM}</p><h1>Gamma</h1><p>${LOREM}</p>`, "b.xhtml": `<h1>Delta</h1><p>${LOREM}</p>` },
      ncx: ncxOf(point(1, "Book", "a.xhtml")),
    }));
    expect(book.toc.map((t) => t.title)).toEqual(["Alpha", "Gamma", "Delta"]);
    expect(book.toc.map((t) => t.spineIndex)).toEqual([0, 0, 1]);
    expect(book.toc[1]).toMatchObject({ find: "Gamma", nth: 0 });
  });

  it("keeps nested NCX chapters, including the first child of every part", () => {
    const book = read(build({
      docs: { "p1.xhtml": `<p>${LOREM}</p>`, "c1.xhtml": `<p>${LOREM}</p>`, "c2.xhtml": `<p>${LOREM}</p>`, "p2.xhtml": `<p>${LOREM}</p>`, "c3.xhtml": `<p>${LOREM}</p>` },
      ncx: ncxOf(point(1, "Part One", "p1.xhtml", point(2, "First", "c1.xhtml") + point(3, "Second", "c2.xhtml")) + point(4, "Part Two", "p2.xhtml", point(5, "Third", "c3.xhtml"))),
    }));
    expect(book.toc.map((t) => t.title)).toEqual(["Part One", "First", "Second", "Part Two", "Third"]);
  });

  it("reads only the contents nav (not landmarks), and decodes entities in titles", () => {
    const nav = `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body>
      <nav epub:type="landmarks"><ol><li><a href="a.xhtml">Cover</a></li><li><a href="a.xhtml">Start of Content</a></li></ol></nav>
      <nav epub:type="toc"><ol><li><a href="a.xhtml">Fish &amp; Chips</a></li><li><a href="b.xhtml">Years 1949&#8211;1967</a></li><li><a href="c.xhtml">Three</a></li></ol></nav></body></html>`;
    const book = read(build({ docs: { "a.xhtml": `<p>${LOREM}</p>`, "b.xhtml": `<p>${LOREM}</p>`, "c.xhtml": `<p>${LOREM}</p>` }, nav }));
    expect(book.toc.map((t) => t.title)).toEqual(["Fish & Chips", "Years 1949–1967", "Three"]);
  });

  it("leaves a good contents alone, and a one-chapter book alone", () => {
    const good = read(build({ docs: { "a.xhtml": `<h1>A</h1><p>${LOREM}</p>`, "b.xhtml": `<h1>B</h1><p>${LOREM}</p>`, "c.xhtml": `<h1>C</h1><p>${LOREM}</p>` }, ncx: ncxOf(point(1, "Uno", "a.xhtml") + point(2, "Dos", "b.xhtml") + point(3, "Tres", "c.xhtml")) }));
    expect(good.toc.map((t) => t.title)).toEqual(["Uno", "Dos", "Tres"]);
    const one = read(build({ docs: { "a.xhtml": `<p>${LOREM}</p>` }, ncx: ncxOf(point(1, "Only", "a.xhtml")) }));
    expect(one.toc.map((t) => t.title)).toEqual(["Only"]);
  });
});
