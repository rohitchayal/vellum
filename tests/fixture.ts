import { strToU8, zipSync } from "fflate";

const PRIDE = `It is a truth universally acknowledged, that a single man in possession of a good fortune, must be in want of a wife. However little known the feelings or views of such a man may be on his first entering a neighbourhood, this truth is so well fixed in the minds of the surrounding families, that he is considered the rightful property of some one or other of their daughters.`;

export function makeEpub(options?: { title?: string; author?: string; chapters?: number; cover?: boolean; paragraphs?: number }): Uint8Array {
  const title = options?.title || "Pride and Prejudice";
  const author = options?.author || "Jane Austen";
  const chapters = options?.chapters || 3;
  const files: Record<string, Uint8Array> = {
    "mimetype": strToU8("application/epub+zip"),
    "META-INF/container.xml": strToU8(`<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`),
  };
  const manifest: string[] = [];
  const spine: string[] = [];
  const nav: string[] = [];
  for (let i = 1; i <= chapters; i++) {
    const name = `ch${i}.xhtml`;
    const body = Array.from({ length: options?.paragraphs || 8 }, (_, n) => `<p>${PRIDE} Chapter ${i}, passage ${n + 1}.</p>`).join("");
    files[`OEBPS/${name}`] = strToU8(`<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Chapter ${i}</title></head><body><h1>Chapter ${i}</h1>${body}</body></html>`);
    manifest.push(`<item id="c${i}" href="${name}" media-type="application/xhtml+xml"/>`);
    spine.push(`<itemref idref="c${i}"/>`);
    nav.push(`<li><a href="${name}">Chapter ${i}</a></li>`);
  }
  if (options?.cover !== false) {
    files["OEBPS/cover.png"] = png();
    manifest.push(`<item id="cover" href="cover.png" media-type="image/png" properties="cover-image"/>`);
  }
  files["OEBPS/nav.xhtml"] = strToU8(`<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol>${nav.join("")}</ol></nav></body></html>`);
  manifest.push(`<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`);
  const creator = author === "Jane Austen" ? "Austen, Jane" : author;
  files["OEBPS/content.opf"] = strToU8(`<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${title}</dc:title><dc:creator>${creator}</dc:creator><dc:language>en</dc:language><meta name="cover" content="cover"/></metadata><manifest>${manifest.join("")}</manifest><spine>${spine.join("")}</spine></package>`);
  return zipSync(files);
}

function png(): Uint8Array {
  const b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";
  return Uint8Array.from(atob(b64), (char) => char.charCodeAt(0));
}
