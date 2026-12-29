import { JSDOM } from "jsdom";
import { afterAll, describe, expect, it } from "vitest";
import { MARGIN_COLUMN, marginGeometry, portraitMarginPage, fixedMarginGeometry } from "../shared/margins";
import { layoutFrame, marginLayout, setMarginOverflow, showPage } from "../src/reader/engine";
import { MarginInkController } from "../src/margins/controller";
import { decodeStroke, encodeStroke } from "../shared/ink";

function setup(width: number, height: number, notes: any[] = []) {
  const dom = new JSDOM('<!doctype html><style>#flow{padding-left:4px;padding-right:4px;font-size:18px}</style><div id="scroller"><div id="flow" data-margin="1"><p>Reading the same passage.</p></div></div>');
  const doc = dom.window.document;
  const scroller = doc.getElementById("scroller")!;
  const flow = doc.getElementById("flow")!;
  const size = { width, height };
  Object.defineProperty(scroller, "clientWidth", { get: () => size.width });
  Object.defineProperty(scroller, "clientHeight", { get: () => size.height });
  Object.defineProperty(flow, "scrollWidth", { get: () => size.width * 3 });
  scroller.getBoundingClientRect = () => ({ left: 0, top: 0, width: size.width, height: size.height, right: size.width, bottom: size.height } as DOMRect);
  const rect = () => {
    const g = marginLayout(frame);
    const left = (g?.side ?? 0) + (scroller.scrollLeft ? 0 : 0);
    const top = (g?.top ?? 0) + 100 * (g?.scale ?? 1);
    return { left, right: left + 100, top, bottom: top + 20, width: 100, height: 20 } as DOMRect;
  };
  Object.defineProperty(dom.window.Range.prototype, "getClientRects", { configurable: true, value: () => [rect()] });
  Object.defineProperty(dom.window.Range.prototype, "getBoundingClientRect", { configurable: true, value: () => rect() });
  const text = flow.querySelector("p")!.firstChild!;
  (doc as any).caretRangeFromPoint = () => {
    const r = doc.createRange();
    r.setStart(text, 0);
    r.collapse(true);
    return r;
  };
  const frame = {
    contentDocument: doc,
    ownerDocument: { defaultView: { innerWidth: width, innerHeight: height } },
  } as unknown as HTMLIFrameElement;
  Object.defineProperty(dom.window.HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value(this: HTMLCanvasElement) {
      const ctx: any = { canvas: this };
      for (const name of ["setTransform", "save", "restore", "clearRect", "beginPath", "moveTo", "lineTo", "stroke", "rect", "clip"]) ctx[name] = () => undefined;
      return ctx;
    },
  });
  layoutFrame(frame);
  const globals = globalThis as any;
  globals.NodeFilter = dom.window.NodeFilter;
  globals.Node = dom.window.Node;
  globals.cancelAnimationFrame = () => undefined;
  const controller = new MarginInkController({
    bookId: "book",
    frame: () => frame,
    chunk: () => ({ spineIndex: 0, textStart: 0, textLength: flow.textContent!.length }),
    page: () => Math.round(scroller.scrollLeft / size.width),
    on: () => flow.dataset.margin === "1",
    readColour: () => undefined,
    night: () => false,
    changed: () => undefined,
  });
  for (const n of notes) controller.notes.set(n.id, n);
  const pointer = (type: string, x: number, y: number) => {
    const e = new dom.window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
    Object.defineProperties(e, {
      pointerId: { value: 1 }, pointerType: { value: "pen" }, isPrimary: { value: true },
      pressure: { value: 0.5 }, buttons: { value: type === "pointerup" ? 0 : 1 },
    });
    flow.dispatchEvent(e);
  };
  return { dom, doc, scroller, flow, frame, size, controller, pointer };
}

const savedGlobals = {
  NodeFilter: (globalThis as any).NodeFilter,
  Node: (globalThis as any).Node,
  cancelAnimationFrame: (globalThis as any).cancelAnimationFrame,
};
afterAll(() => { Object.assign(globalThis, savedGlobals); });

const screens = [[1024, 1270], [1366, 928], [820, 1080], [1180, 724], [744, 1037], [1133, 648], [1032, 1280], [1376, 936]];

const ipads = [[744, 1133], [820, 1180], [834, 1194], [1024, 1366], [1032, 1376]];

function onDevice(screenW: number, screenH: number, landscape = false, notes: any[] = []) {
  const chrome = (w: number) => (w <= 800 ? 50 : 52) + 44;
  const startW = landscape ? screenH : screenW;
  const startH = landscape ? screenW : screenH;
  const t = setup(startW, startH - chrome(startW), notes);
  const store = new Map<string, string>();
  const win = {
    innerWidth: startW, innerHeight: startH,
    screen: { width: screenW, height: screenH },
    navigator: { standalone: true },
    matchMedia: () => ({ matches: win.navigator.standalone }),
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); },
    },
    getComputedStyle: () => ({ getPropertyValue: (name: string) => name === "--bar-h" ? (win.innerWidth <= 800 ? "50px" : "52px") : "" }),
  };
  (t.frame as any).ownerDocument.defaultView = win;
  const resize = (w: number, h: number) => {
    win.innerWidth = w; win.innerHeight = h;
    t.size.width = w; t.size.height = h - chrome(w);
    return layoutFrame(t.frame);
  };
  return { ...t, win, store, resize };
}

describe("per-device Margin Mode page", () => {
  it.each(ipads)("preserves the deployed portrait layout on %i × %i and scales that same page in landscape", (w, h) => {
    // Open in landscape first: the portrait page must come from the screen size.
    const t = onDevice(w, h, true);
    t.resize(h, w);
    const landscape = marginLayout(t.frame)!;
    const canonical = {
      height: t.flow.style.height, width: t.flow.style.columnWidth,
      font: t.flow.style.getPropertyValue("--mu"), figure: t.flow.style.getPropertyValue("--margin-figure-h"),
    };
    const old = marginGeometry(w);
    const portraitHeight = h - ((w <= 800 ? 50 : 52) + 44);

    const l = t.resize(w, h);
    const portrait = marginLayout(t.frame)!;
    expect(portrait.scale).toBeCloseTo(old.scale);
    expect(portrait.side).toBeCloseTo(old.side);
    expect(portrait.column).toBeCloseTo(w - old.side * 2);
    expect(portrait.pageHeight).toBeCloseTo(portraitHeight);
    expect(portrait.left).toBeCloseTo(0);
    expect(portrait.right).toBeCloseTo(w);
    expect(portrait.top).toBeCloseTo(0);
    expect(t.flow.style.marginTop).toBe("");
    expect(t.flow.style.scale).toBe("");
    expect(t.flow.style.paddingTop).toBe("");
    expect(t.flow.style.paddingBottom).toBe("");
    expect(l.gap).toBeCloseTo(old.side * 2);
    expect(t.flow.style.height).toBe(canonical.height);
    expect(t.flow.style.columnWidth).toBe(canonical.width);
    expect(t.flow.style.getPropertyValue("--mu")).toBe(canonical.font);
    expect(t.flow.style.getPropertyValue("--margin-figure-h")).toBe(canonical.figure);

    expect(landscape.sheet).toEqual(portrait.sheet);
    expect(landscape.left).toBeCloseTo(h - landscape.right);
    expect(landscape.pageHeight).toBeCloseTo(w - 96);
    const turned = t.resize(h, w);
    expect(turned.column + turned.gap).toBeCloseTo(h);
    showPage(t.frame, 2, turned.column, turned.gap);
    expect(t.scroller.scrollLeft).toBeCloseTo(h * 2);
  });

  it("scales the device page into Split View and resized windows without changing its text layout", () => {
    const t = onDevice(1024, 1366);
    t.resize(1024, 1366);
    const original = marginLayout(t.frame)!;
    for (const [w, h] of [[500, 1024], [678, 1024], [700, 900], [1024, 1366]]) {
      const l = t.resize(w, h);
      const g = marginLayout(t.frame)!;
      expect(g.sheet).toEqual(original.sheet);
      expect(t.flow.style.height).toBe("1270px");
      expect(t.flow.style.columnWidth).toBe("550px");
      expect(g.left).toBeGreaterThanOrEqual(-0.001);
      expect(g.right).toBeLessThanOrEqual(w + 0.001);
      expect(g.top + g.pageHeight).toBeLessThanOrEqual(t.size.height + 0.001);
      expect(l.column + l.gap).toBeCloseTo(w);
    }
    expect(marginLayout(t.frame)!.scale).toBeCloseTo(1.25);
  });

  it("remembers the actual portrait height when browser toolbars reduce the screen", () => {
    const t = onDevice(900, 1200, true);
    t.win.navigator.standalone = false;
    (t.frame as any).closest = () => ({});
    t.win.innerHeight = 800;
    t.size.height = 800 - 96;
    layoutFrame(t.frame);
    expect(marginLayout(t.frame)!.sheet.pxHeight).toBe(1200 - 100 - 96);

    t.win.innerWidth = 900; t.win.innerHeight = 1080; t.size.width = 900; t.size.height = 1080 - 96;
    layoutFrame(t.frame);
    expect(marginLayout(t.frame)!.sheet.pxHeight).toBe(984);

    t.win.innerWidth = 1200; t.win.innerHeight = 800; t.size.width = 1200; t.size.height = 800 - 96;
    layoutFrame(t.frame);
    expect(marginLayout(t.frame)!.sheet.pxHeight).toBe(984);
  });

  it("keeps the device sheet proportions and centres it", () => {
    const sheet = portraitMarginPage(744, 1039);
    const g = fixedMarginGeometry(1400, 1800, undefined, sheet);
    expect((g.right - g.left) / g.pageHeight).toBeCloseTo(744 / 1039);
    expect(g.right).toBeLessThanOrEqual(1400.001);
    expect(g.left).toBeCloseTo(1400 - g.right);
  });

  it("restores the normal layout after leaving Margin Mode", () => {
    const t = setup(1366, 928);
    delete t.flow.dataset.margin;
    const l = layoutFrame(t.frame);
    expect(l.spread).toBe(true);
    expect(l.gap).toBe(64);
    expect(t.flow.style.height).toBe("928px");
    expect(t.flow.style.marginTop).toBe("");
    expect(t.flow.style.getPropertyValue("--mu")).toBe("");
    expect(marginLayout(t.frame)).toBeNull();
    expect(t.flow.style.scale).toBe("");
    expect(t.flow.style.width).toBe("");
    expect(t.flow.style.maxWidth).toBe("");
    expect(t.flow.style.transformOrigin).toBe("");
  });

  it("fits older ink outside the fixed sheet into view without changing that ink or the sheet", () => {
    const note = {
      id: "old", bookId: "book", spineIndex: 0, anchor: { start: 0, prefix: "Reading" },
      strokes: [{ p: encodeStroke([[450, 10, 0.5], [740, 10, 0.5]]), t: "pen", c: "ink" }],
      layout: "m1", createdAt: 1, updatedAt: 1,
    };
    const original = JSON.stringify(note);
    const t = setup(1024, 1270, [note]);
    t.controller.render();
    const g = marginLayout(t.frame)!;
    expect(g.scale).toBeLessThan(1.25);
    expect((g.right - g.left) / g.scale).toBeCloseTo(g.sheet.width);
    expect(g.side + 740 * g.scale).toBeLessThanOrEqual(1024);
    expect(JSON.stringify(t.controller.notes.get("old"))).toBe(original);
    expect(t.controller.placedNotes()[0].at.x).toBeCloseTo(g.side);
    expect(t.controller.placedNotes()[0].at.y).toBeCloseTo(g.top + 100 * g.scale);
    t.controller.attach(t.doc);
    t.controller.tools = { ...t.controller.tools, tool: "eraser" };
    const legacyX = g.side + 730 * g.scale, legacyY = g.top + 110 * g.scale;
    t.pointer("pointerdown", legacyX, legacyY);
    t.pointer("pointerup", legacyX, legacyY);
    expect(t.controller.notes.get("old")?.deleted).toBe(true);
    t.controller.undo();
    expect(t.controller.notes.get("old")?.strokes.length).toBe(1);
    t.controller.tools = { ...t.controller.tools, tool: "pen" };
    t.controller.notes.delete("old");
    t.controller.render();
    expect(marginLayout(t.frame)!.scale).toBeCloseTo(1.25);
    setMarginOverflow(t.frame, { x: 0, y: 0 });
  });

  it("only fits a page with older overflow and restores full size on neighbouring pages", () => {
    const note = {
      id: "top", bookId: "book", spineIndex: 0, anchor: { start: 0, prefix: "Reading" },
      strokes: [{ p: encodeStroke([[460, -130, 0.5], [500, -120, 0.5]]), t: "pen", c: "ink" }],
      layout: "m1", createdAt: 1, updatedAt: 1,
    };
    const original = JSON.stringify(note);
    const t = setup(1024, 1270, [note]);
    const initial = t.doc.createRange().getBoundingClientRect();
    const fixedRect = () => {
      const g = marginLayout(t.frame)!;
      const left = g.side - t.scroller.scrollLeft;
      const top = g.top + 100 * g.scale;
      return { left, right: left + 100, top, bottom: top + 20, width: 100, height: 20 } as DOMRect;
    };
    Object.defineProperty(t.dom.window.Range.prototype, "getClientRects", { configurable: true, value: () => [fixedRect()] });
    Object.defineProperty(t.dom.window.Range.prototype, "getBoundingClientRect", { configurable: true, value: fixedRect });
    t.controller.render();
    const first = marginLayout(t.frame)!;
    expect(first.scale).toBeLessThan(1.25);
    expect(first.scale).toBeGreaterThan(1270 / (1016 + 2 * 40));
    expect(first.top).toBeGreaterThan(0);
    expect(first.top + first.pageHeight).toBeCloseTo(1270);

    showPage(t.frame, 1, 550, 474);
    const next = marginLayout(t.frame)!;
    expect(next.scale).toBeCloseTo(1.25);
    expect(next.top).toBeCloseTo(0);
    expect(t.scroller.scrollLeft).toBeCloseTo(1024);

    showPage(t.frame, 0, 550, 474);
    expect(marginLayout(t.frame)!.scale).toBeCloseTo(first.scale);
    expect(JSON.stringify(t.controller.notes.get("top"))).toBe(original);
  });

  it("ignores Pencil strokes outside the sheet and keeps a crossing stroke inside it", () => {
    const t = setup(1366, 928);
    t.controller.attach(t.doc);
    const g = marginLayout(t.frame)!;
    t.pointer("pointerdown", 20, 300);
    t.pointer("pointermove", 100, 320);
    t.pointer("pointerup", 100, 320);
    expect(t.controller.notes.size).toBe(0);

    const y = g.top + 150;
    t.pointer("pointerdown", g.right - 40, y);
    t.pointer("pointermove", g.right - 10, y + 5);
    t.pointer("pointermove", g.right + 100, y + 10);
    t.pointer("pointerup", g.right + 100, y + 10);
    const notes = [...t.controller.notes.values()];
    expect(notes).toHaveLength(1);
    const points = decodeStroke(notes[0].strokes[0].p);
    expect(points[0][0]).toBeCloseTo((g.right - 40 - g.side) / g.scale, 0);
    for (const [x] of points) expect(x).toBeLessThanOrEqual(g.sheet.right + 0.5);
  });

  it("fits ink from a wider iPad only as much as needed", () => {
    const large = portraitMarginPage(1024, 1270);
    const note = {
      id: "other-ipad", bookId: "book", spineIndex: 0, anchor: { start: 0, prefix: "Reading" },
      strokes: [{ p: encodeStroke([[460, 10, 0.5], [large.right - 5, 10, 0.5]]), t: "pen", c: "ink" }],
      layout: "m1", createdAt: 1, updatedAt: 1,
    };
    const original = JSON.stringify(note);

    const big = onDevice(1024, 1366, false, [note]);
    big.resize(1024, 1366);
    big.controller.render();
    expect(marginLayout(big.frame)!.scale).toBeCloseTo(1.25);

    const mini = onDevice(744, 1133, false, [note]);
    mini.resize(744, 1133);
    mini.controller.render();
    const g = marginLayout(mini.frame)!;
    const native = marginGeometry(744).scale;
    expect(g.scale).toBeLessThan(native);
    // The ink extends only to the right, so the page moves left without using the opposite margin.
    expect(g.left).toBeCloseTo(0);
    expect(g.side + (large.right - 5) * g.scale).toBeLessThanOrEqual(744);
    expect(JSON.stringify(mini.controller.notes.get("other-ipad"))).toBe(original);

    // Landscape already has spare room beside the portrait sheet.
    mini.resize(1133, 744);
    mini.controller.render();
    const landscape = marginLayout(mini.frame)!;
    expect(landscape.scale).toBeCloseTo(native * (744 - 96) / 1039);
  });

});
