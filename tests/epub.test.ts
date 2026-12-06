// @vitest-environment node
import { describe, expect, it } from "vitest";
import { strToU8, unzipSync, zipSync } from "fflate";
import { makeEpub } from "./fixture";
import { calibreStyle, oneFile } from "../e2e/messy";
import { EpubError, parseEpubBytes } from "../src/formats/epub/parse";
import { assetHrefs, dropStrayClosers, normalizeMarkup, rewriteHrefs, sanitize, sectionBreakInfo, splitHtml } from "../src/formats/epub/html";

const upload = (data: Uint8Array) => parseEpubBytes(data, { strict: true }).book;
const without = (data: Uint8Array, path: string) => {
  const files = unzipSync(data);
  delete files[path];
  return zipSync(files);
};
const reasonOf = (data: Uint8Array) => { try { upload(data); return ""; } catch (error) { expect(error).toBeInstanceOf(EpubError); return (error as Error).message; } };

describe("upload validation", () => {
  it("accepts sound books, including untidy ones", () => {
    expect(upload(makeEpub()).spine).toHaveLength(3);
    expect(upload(calibreStyle()).spine).toHaveLength(4);
    expect(upload(oneFile()).spine).toHaveLength(1);
    // No table of contents, no cover, no author: ugly, not broken.
    const files = unzipSync(makeEpub({ cover: false }));
    delete files["OEBPS/nav.xhtml"];
    files["OEBPS/content.opf"] = strToU8(new TextDecoder().decode(files["OEBPS/content.opf"]).replace(/<item id="nav"[^>]*>/, ""));
    expect(upload(zipSync(files)).toc.map((item) => item.title)).toEqual(["Chapter 1", "Chapter 2", "Chapter 3"]);
  });

  it("rejects a book whose chapter files are missing, naming how many", () => {
    const message = reasonOf(without(makeEpub(), "OEBPS/ch2.xhtml"));
    expect(message).toMatch(/1 of its 3 chapters is missing/);
    expect(message).toContain("ch2.xhtml");
    const two = reasonOf(without(without(makeEpub(), "OEBPS/ch2.xhtml"), "OEBPS/ch3.xhtml"));
    expect(two).toMatch(/2 of its 3 chapters are missing/);
  });

  it("rejects empty chapters, a damaged zip, and a zip that is not an EPUB", () => {
    const files = unzipSync(makeEpub({ chapters: 2 }));
    files["OEBPS/ch1.xhtml"] = strToU8("");
    files["OEBPS/ch2.xhtml"] = strToU8("");
    expect(reasonOf(zipSync(files))).toMatch(/missing from the file/);
    expect(reasonOf(strToU8("this is not a zip file at all"))).toMatch(/isn't a valid EPUB/);
    expect(reasonOf(zipSync({ "hello.txt": strToU8("hi") }))).toMatch(/no container/);
  });

  it("opening an already-stored book never applies the upload check", () => {
    expect(() => parseEpubBytes(without(makeEpub(), "OEBPS/ch2.xhtml"))).not.toThrow();
  });

  it("keeps the table of contents anchors and drops entries that match no chapter", () => {
    const book = upload(makeEpub());
    expect(book.toc.map((item) => item.spineIndex)).toEqual([0, 1, 2]);
    const files = unzipSync(makeEpub());
    files["OEBPS/nav.xhtml"] = strToU8('<html><body><nav><ol><li><a href="ch1.xhtml">One</a></li><li><a href="ch2.xhtml#part-two">Part Two</a></li><li><a href="ch3.xhtml">Three</a></li><li><a href="gone.xhtml">Elsewhere</a></li></ol></nav></body></html>');
    const toc = upload(zipSync(files)).toc;
    expect(toc.map((item) => item.title)).toEqual(["One", "Part Two", "Three"]);
    expect(toc[1]).toMatchObject({ title: "Part Two", spineIndex: 1, anchor: "part-two" });
  });
});

describe("links in a book", () => {
  const html = '<p><a href="ch2.xhtml#x">next</a> <a href="https://example.org/a">web</a> <a href="#">dead</a> <img src="../img/a%20b.png"/> <svg><image xlink:href="pic.svg"/></svg></p>';
  it("only pictures are assets, links are never rewritten into blob URLs", () => {
    expect(assetHrefs(html).sort()).toEqual(["../img/a%20b.png", "pic.svg"]);
    const rewritten = rewriteHrefs(html, new Map([["ch2.xhtml", "blob:evil"], ["../img/a%20b.png", "blob:img"], ["pic.svg", "blob:svg"]]));
    expect(rewritten).toContain('href="ch2.xhtml#x"');
    expect(rewritten).toContain('src="blob:img"');
    expect(rewritten).toContain('xlink:href="blob:svg"');
    expect(rewritten).not.toContain("blob:evil");
  });

  it("strips anything that can download, open a window or leave the page", () => {
    const clean = sanitize('<a href="f.zip" download="x.zip" target="_blank" ping="http://t">a</a><form action="http://x"><input formaction="http://y"></form><iframe src="http://z"></iframe><meta http-equiv="refresh" content="0;url=http://q"><base href="http://b/"><p onclick="x()">t</p><a href="javascript:alert(1)">j</a>');
    for (const bad of ["download", "target=", "ping=", "action=", "<iframe", "<meta", "<base", "onclick", "javascript:"]) expect(clean).not.toContain(bad);
    expect(clean).toContain('href="f.zip"');
  });
});

describe("smart layout", () => {
  it("drops the publisher's widths, margins, indents, fonts and colours, keeps emphasis and centring", () => {
    const html = normalizeMarkup('<p style="margin-left:5em;text-indent:2em;font-family:Zapf;color:red;width:300px;font-style:italic;text-align:center">x</p><font face="Arial" color="red" size="7">y</font><td width="40" bgcolor="red">z</td><img width="300" height="200" src="a.png"/>');
    expect(html).toContain('style="font-style:italic;text-align:center"');
    expect(html).not.toMatch(/margin|indent|font-family|color|width="40"|face|<font/);
    expect(html).toContain('width="300"');
  });

  it("opens every main heading, explicit page break and blank-spaced title on its own window", () => {
    const filler = "<p>" + "word ".repeat(40) + "</p>";
    const html = `<h1>One</h1>${filler}<h1>Two</h1>${filler}<p style="page-break-before:always">Three</p>${filler}`;
    expect(splitHtml(html).map((part) => part.html.replace(/<[^>]+>/g, "").slice(0, 5))).toEqual(["Onewo", "Twowo", "Three"]);
    const blanks = "<p> </p><p>&nbsp;</p><div><p> </p></div>";
    const spaced = `${filler}${blanks}<p>1</p><p>The Craft</p>${filler}`;
    const windows = splitHtml(spaced);
    expect(windows).toHaveLength(2);
    expect(windows[1].html).toContain("data-vsec");
    expect(sectionBreakInfo(spaced)).toHaveLength(1);
    // Two blanks are just spacing.
    expect(splitHtml(`${filler}<p> </p><p> </p><p>1</p><p>Title</p>${filler}`)).toHaveLength(1);
  });

  it("never cuts a window so that a stray closing tag escapes the page", () => {
    expect(dropStrayClosers('</div><p>a</p></div><div>b</div>')).toBe('<p>a</p><div>b</div>');
    const calibre = oneFile();
    const html = new TextDecoder().decode(unzipSync(calibre)["index_split_000.xhtml"]);
    for (const part of splitHtml(html.slice(html.indexOf("<body")))) expect(part.html.match(/<\/div>/g)?.length || 0).toBeLessThanOrEqual(part.html.match(/<div\b/g)?.length || 0);
  });
});
