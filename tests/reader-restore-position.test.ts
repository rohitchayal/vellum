import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { transformSync } from "esbuild";
import { firstOffsetOnPage, layoutFrame, pageOfRange, rangeFromOffsets, showPage } from "../src/reader/engine";
import { pageAtReadingText, textOffsetOfElement } from "../src/reader/position";

const source = readFileSync("src/reader/ReaderPage.tsx", "utf8");

/** Run the reader's own placement code against a simulated set of pages. */
function readerCode(start: string, end: string, result: string, args: string[]): (...values: unknown[]) => any {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  if (from < 0 || to < 0) throw new Error("Reader code not found: " + start);
  const body = source.slice(from, to);
  const js = transformSync("function run(" + args.join(",") + ") {\n" + body + "\nreturn " + result + ";\n}", { loader: "ts" }).code;
  return new Function("deps", "with (deps) { " + js + "\nreturn run; }");
}

const previous: Record<string, unknown> = {};
beforeEach(() => {
  for (const key of ["NodeFilter"]) previous[key] = (globalThis as any)[key];
});
afterEach(() => {
  for (const key of Object.keys(previous)) (globalThis as any)[key] = previous[key];
});

function setup(width: number, height: number, counts: number[], margin = false) {
  const pagesText = counts.map((count, p) => Array.from({ length: count }, (_, i) => "word" + p + "x" + i).join(" "));
  const dom = new JSDOM('<!doctype html><style>#flow{padding-left:4px;padding-right:4px;font-size:18px}</style><div id="scroller"><div id="flow" data-measure="680"></div></div>');
  const doc = dom.window.document;
  (globalThis as any).NodeFilter = dom.window.NodeFilter;
  const scroller = doc.getElementById("scroller")!;
  const flow = doc.getElementById("flow")!;
  if (margin) flow.dataset.margin = "1";
  const assigned = new Map<string, number>();
  pagesText.forEach((text, p) => {
    const el = doc.createElement("p");
    el.appendChild(doc.createTextNode(text + "\n  "));
    flow.appendChild(el);
    for (const word of text.split(" ")) assigned.set(word, p);
    flow.appendChild(doc.createTextNode("\n  "));
  });
  Object.defineProperty(scroller, "clientWidth", { value: width, configurable: true });
  Object.defineProperty(scroller, "clientHeight", { value: height, configurable: true });
  Object.defineProperty(flow, "scrollWidth", { get: () => width * counts.length / (Number(flow.style.scale) || 1), configurable: true });

  const frame = {
    contentDocument: doc,
    ownerDocument: { defaultView: { innerWidth: width, innerHeight: height } },
  } as unknown as HTMLIFrameElement;

  const rects = (start: Node, offset: number): DOMRect[] => {
    if (start.nodeType !== dom.window.Node.ELEMENT_NODE && start.nodeType !== dom.window.Node.TEXT_NODE) return [];
    let node: Text | null = null;
    let index = offset;
    if (start.nodeType === dom.window.Node.TEXT_NODE) node = start as Text;
    else {
      const el = start as Element;
      const child = el.childNodes[offset] || el.firstChild;
      if (child?.nodeType === dom.window.Node.TEXT_NODE) { node = child as Text; index = 0; }
    }
    if (!node || !/\S/.test(node.data[index] || "")) return [];
    let a = index, b = index + 1;
    while (a > 0 && /\S/.test(node.data[a - 1])) a--;
    while (b < node.data.length && /\S/.test(node.data[b])) b++;
    const page = assigned.get(node.data.slice(a, b));
    if (page === undefined) return [];
    const spread = flow.dataset.spread === "2" ? 2 : 1;
    const logical = Math.min(pagesText.length - 1, Math.floor(page * displayPages / pagesText.length));
    const k = Number(flow.style.scale) || 1;
    const step = (parseFloat(flow.style.columnWidth) + parseFloat(flow.style.columnGap)) * spread * k;
    const left = logical * step + (parseFloat(flow.style.paddingLeft) || 0) * k + 10 - scroller.scrollLeft;
    return [{ left, right: left + 8, width: 8, top: 20, bottom: 40, height: 20 } as DOMRect];
  };
  let displayPages = counts.length;
  Object.defineProperty(dom.window.Range.prototype, "getClientRects", {
    configurable: true,
    value(this: Range) {
      if (this.startContainer !== this.endContainer || this.startContainer.nodeType !== 3 || this.endOffset - this.startOffset <= 1) {
        return rects(this.startContainer, this.startOffset);
      }
      const out: DOMRect[] = [];
      for (let i = this.startOffset; i < this.endOffset; i++) out.push(...rects(this.startContainer, i));
      return out;
    },
  });
  Object.defineProperty(dom.window.Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value(this: Range) { return rects(this.startContainer, this.startOffset)[0] || { left: 0, width: 0, height: 0 }; },
  });

  const layout = (inMargin: boolean) => {
    if (inMargin) flow.dataset.margin = "1";
    else delete flow.dataset.margin;
    const measured = layoutFrame(frame);
    displayPages = inMargin ? counts.length : Math.max(1, Math.ceil(counts.length / 2));
    // Simulated pages follow the requested distribution, with a deliberately short last page.
    return { ...measured, pages: displayPages };
  };
  return { dom, doc, frame, flow, scroller, layout, pagesText };
}

const placement = readerCode(
  '          const localPages = measured.pages;\n          const within =',
  '          const nextPageFinal = at;',
  '{ at, readingAnchor }',
  ["frame", "measured", "part", "pos", "article", "lastPage", "textTarget", "pendingAnchor"],
);

function reopen(t: ReturnType<typeof setup>, margin: boolean, pos: number, options: { lastPage?: boolean; textStart?: number } = {}) {
  const measured = t.layout(margin);
  const textStart = options.textStart || 0;
  const deps = { pageAtReadingText, textOffsetOfElement, pageOfRange, rangeFromOffsets };
  // The extracted code refers to the requested target only for the beginning of a window.
  const run = placement(deps as any);
  const result = run(t.frame, measured, { textStart, textLength: t.flow.textContent!.length }, pos + textStart, false, !!options.lastPage, pos + textStart, { current: null });
  showPage(t.frame, result.at, measured.column, measured.gap);
  return { ...result, measured } as { at: number; readingAnchor: number | null; measured: ReturnType<typeof t.layout> };
}

describe("restoring the reading passage across reload and Margin Mode", () => {
  for (const [name, width, height] of [["portrait", 1024, 1366], ["landscape", 1366, 1024]] as const) {
    it("restores the saved character in " + name + " when pages hold different amounts of text", () => {
      const t = setup(width, height, [8, 40, 35, 30, 4, 2]);
      const text = t.flow.textContent!;
      for (const word of ["word1x0", "word2x10", "word3x0", "word4x3", "word5x0"]) {
        const offset = text.indexOf(word);
        const inMargin = reopen(t, true, offset);
        const physical = pageAtReadingText(t.frame, t.flow, offset, inMargin.measured.column, inMargin.measured.gap, inMargin.measured.pages)!;
        expect(inMargin.at).toBe(physical.page);
        expect(inMargin.readingAnchor).toBe(offset);

        const reloaded = reopen(t, true, inMargin.readingAnchor!);
        expect(reloaded.at).toBe(inMargin.at);
        expect(reloaded.readingAnchor).toBe(offset);

        const normal = reopen(t, false, reloaded.readingAnchor!);
        expect(normal.at).toBe(pageAtReadingText(t.frame, t.flow, offset, normal.measured.column, normal.measured.gap, normal.measured.pages)!.page);
        expect(normal.readingAnchor).toBe(offset);
        expect(reopen(t, true, normal.readingAnchor!).at).toBe(inMargin.at);
      }
    });
  }

  it("does not use a proportional page estimate when the last pages are short", () => {
    const t = setup(1366, 1024, [10, 10, 10, 10, 10, 60, 1], true);
    const text = t.flow.textContent!;
    const offset = text.indexOf("word5x10");
    const restored = reopen(t, true, offset);
    expect(restored.at).toBe(5);
    expect(Math.floor(offset / text.length * 7)).not.toBe(5);
  });

  it("skips whitespace between paragraphs and handles the beginning and end of a window", () => {
    const t = setup(1024, 1366, [5, 5, 5], true);
    const text = t.flow.textContent!;
    const second = text.indexOf("word1x0");
    const between = reopen(t, true, second - 2);
    expect(between.at).toBe(1);
    expect(between.readingAnchor).toBe(second);
    expect(reopen(t, true, 0).at).toBe(0);
    expect(reopen(t, true, 0, { lastPage: true }).at).toBe(2);
    expect(reopen(t, true, 0, { textStart: 16000 }).at).toBe(0);
    expect(pageAtReadingText(t.frame, t.flow, text.length, 550, 474, 3)).toEqual({ page: 2, offset: text.lastIndexOf("word2x4") + "word2x4".length - 1 });
  });

  it("falls back when a window contains only a picture", () => {
    const t = setup(1024, 1366, [1], true);
    t.flow.innerHTML = '<img alt="">';
    expect(pageAtReadingText(t.frame, t.flow, 0, 550, 474, 1)).toBeNull();
  });
  for (const [name, width, height] of [["portrait", 1024, 1366], ["landscape", 1366, 1024]] as const) {
    it("saves the actual beginning of every page and restores it in " + name, () => {
      const t = setup(width, height, [8, 40, 35, 30, 4, 2], true);
      const textStart = 16693;
      const c = { spineIndex: 18, index: 1, textStart, textLength: t.flow.textContent!.length, fullLength: textStart + t.flow.textContent!.length, plainLength: textStart + t.flow.textContent!.length - 120 };
      const measured = t.layout(true);
      const anchorRef = { current: null as null | { spine: number; chunk: number; offset: number; page: number } };
      const layout = { current: measured };
      const deps = { frameRef: { current: t.frame }, chunk: { current: c }, anchorRef, layout, article: false, firstOffsetOnPage, pageAtReadingText };
      const save = readerCode(
        "  function readingPosition",
        "  /** The saved plain-text locator for a page of the current window. */",
        "readingPosition",
        [],
      )(deps as any)() as (target: number, total: number) => { offset: number; textOffset?: number };
      const begin = readerCode(
        "  function startTurnAnchor",
        "  /** Remember the first character on screen",
        "startTurnAnchor",
        [],
      )(deps as any)() as (target: number) => typeof anchorRef.current;

      for (let p = 0; p < measured.pages; p++) {
        showPage(t.frame, p, measured.column, measured.gap);
        anchorRef.current = begin(p);
        const saved = JSON.parse(JSON.stringify(save(p, measured.pages)));
        expect(saved.textOffset).toBeTypeOf("number");
        const restored = reopen(t, true, saved.textOffset - textStart, { textStart });
        expect(restored.at).toBe(p);
      }
    });
  }

});
