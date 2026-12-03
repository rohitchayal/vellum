/**
 * Smart layout for messy books. Publisher CSS is never loaded, but markup still carries
 * its habits: blank paragraphs for spacing, a drop cap on whatever paragraph comes first,
 * contents pages built from nested quotes, covers as one huge image. This pass runs on
 * the window's DOM before the pages are measured and only adds classes; the reader's own
 * stylesheet (engine.ts) decides what each class looks like.
 */

const FRONT_MATTER = /^\s*(cover|title\s*page|half\s*title|copyright|dedication|epigraph|contents|table of contents|acknowledg|about\b|also by|praise|colophon|credits|permissions|index|bibliograph|notes?\b|foreword|preface|list of)/i;
const BLOCKS = "p,li,blockquote,div,dd,dt,h1,h2,h3,h4,h5,h6";
const EXCLUDED_FOR_DROP = "li,ul,ol,table,figure,nav,aside,header,blockquote,pre,.vtoc,.vblank";

const clean = (text: string) => text.replace(/[\s\u00a0]+/g, " ").trim();

function hasBlockChild(el: Element): boolean {
  return !!el.querySelector(BLOCKS);
}

export function tidyDocument(doc: Document, options: { first: boolean; title: string; article: boolean }): void {
  const flow = doc.getElementById("flow");
  if (!flow) return;
  if (options.article) return;

  // Blank paragraphs used for spacing collapse (the reader's paragraph spacing stays).
  for (const el of flow.querySelectorAll("p,div")) {
    if (clean(el.textContent || "") === "" && !el.querySelector("img,svg,image,video,hr,table,audio,canvas,object,[id],[name]")) el.classList.add("vblank");
  }

  // Link lists (contents pages, indexes, "also by"): flat, same indent, no drop cap.
  for (const el of flow.querySelectorAll(BLOCKS)) {
    if (hasBlockChild(el)) continue;
    const text = clean(el.textContent || "");
    if (!text) continue;
    const linked = [...el.querySelectorAll("a[href]")].reduce((sum, a) => sum + clean(a.textContent || "").length, 0);
    if (linked > 0 && linked >= text.replace(/^[\d.\s\u00a0]+/, "").length * 0.6 && text.length <= 140) el.classList.add("vtoc");
  }
  for (const el of flow.querySelectorAll("blockquote,ul,ol,div,nav")) {
    const kids = [...el.children].filter((child) => !child.classList.contains("vblank"));
    if (kids.length && kids.every((child) => child.classList.contains("vtoc") || /^(UL|OL|LI)$/.test(child.tagName))) el.classList.add("vtoc");
  }

  // Images and drawings that sit alone in their block are figures: centred, scaled to fit one page.
  for (const img of flow.querySelectorAll("img,svg")) {
    if (img.parentElement?.closest("svg")) continue;
    const host = img.parentElement;
    const alone = !host || host === flow || clean(host.textContent || "") === "";
    if (alone) img.classList.add("vfig");
  }
  const pageText = clean(flow.textContent || "");
  if (!pageText && flow.querySelectorAll("img,svg").length === 1) flow.classList.add("vsolo");

  // A drop cap belongs to the opening paragraph of a real chapter, not to a title page or a contents list.
  if ((options.first || flow.querySelector("[data-vsec]")) && !FRONT_MATTER.test(options.title)) {
    for (const p of flow.querySelectorAll("p")) {
      const text = clean(p.textContent || "");
      if (!text || p.closest(EXCLUDED_FOR_DROP) || text.length < 60) continue; // short lines before the text are titles
      if (text.length >= 140 && /^[\p{L}]/u.test(text) && !/^(copyright|©|isbn)/i.test(text) && !p.querySelector("a[href]")) p.classList.add("dropcap");
      break;
    }
  }

  // A page of nothing but short lines (a title page) is centred; after a section break the first short lines are a title.
  const blocks = [...flow.querySelectorAll("p,div")].filter((el) => !hasBlockChild(el) && !el.classList.contains("vblank") && clean(el.textContent || ""));
  const longAt = blocks.findIndex((el) => clean(el.textContent || "").length > 100);
  const section = !!flow.querySelector("[data-vsec]");
  if (blocks.length && !flow.querySelector(".vtoc")) {
    if (longAt < 0 && blocks.length <= 14 && blocks.every((el) => clean(el.textContent || "").length <= 80)) {
      for (const el of blocks) el.classList.add("vcenter");
    } else if (section && longAt > 0) {
      for (const el of blocks.slice(0, Math.min(longAt, 3))) el.classList.add("vtitle");
    }
  }
}
