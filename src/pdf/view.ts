/**
 * The PDF page view: an imperative engine (no React per scroll) that lays pages out, renders only the pages near
 * the viewport into canvases (sharp at the device's pixel ratio, released when far away), adds pdf.js's text layer
 * for selection, paints kept passages, and handles pinch, double-tap, wheel and keyboard zoom.
 *
 * Two layouts, chosen per device: "scroll" (pages stacked, fit to width, like Kindle's PDF view) and "pages"
 * (one page, or a two-page spread on a wide screen, per swipe, like Apple Books).
 */
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist";
import { mergeRects } from "./place";

export type PdfMode = "scroll" | "pages";
export type PdfPlace = { page: number; fraction: number };
export type PdfSelection = { page: number; start: number; end: number; text: string; rect: DOMRect };
export type PdfMark = { id: string; page: number; start: number; end: number; flash?: boolean };
type Size = { w: number; h: number };
type Box = { x: number; y: number; w: number; h: number; scale: number };
type Slot = { pages: number[]; x: number; y: number; w: number; h: number };

type PageState = {
  el: HTMLDivElement;
  canvas: HTMLCanvasElement | null;
  scale: number; // the render scale (CSS scale × pixel ratio) the canvas holds
  task: RenderTask | null;
  text: HTMLDivElement | null;
  textState: "none" | "loading" | "ready";
  marks: HTMLDivElement;
};

export type ViewOptions = {
  mode: PdfMode;
  start: PdfPlace;
  /** Dark themes: dim the paper a little. */
  dim?: boolean;
  onPlace: (place: PdfPlace) => void;
  onTap: (zone: "prev" | "next" | "middle", point: { x: number; y: number }) => void;
  onZoom?: (zoom: number) => void;
  onSelect: (selection: PdfSelection | null) => void;
  onMarkTap?: (id: string, rect: DOMRect) => void;
  onFirstPaint?: () => void;
};

export const ZOOM_MIN = 1;
export const ZOOM_MAX = 6;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function isTouchDevice() {
  return typeof navigator !== "undefined" && (navigator.maxTouchPoints || 0) > 0;
}

export class PdfView {
  readonly host: HTMLElement;
  readonly doc: PDFDocumentProxy;
  readonly content: HTMLDivElement;
  private opts: ViewOptions;
  private sizes: Size[];
  private known = new Set<number>();
  private boxes: Box[] = [];
  private slots: Slot[] = [];
  private slotOf: number[] = [];
  private states = new Map<number, PageState>();
  private proxies = new Map<number, Promise<PDFPageProxy>>();
  private queue = new Set<number>();
  private rendering = false;
  private raf = 0;
  private settleTimer = 0;
  private destroyed = false;
  private painted = false;
  private marks: PdfMark[] = [];
  private markRects = new Map<string, { page: number; rects: { l: number; t: number; w: number; h: number }[] }>();
  mode: PdfMode;
  zoom = 1;
  /** Pages mode: the slot shown (also while zoomed in). */
  private slot = 0;
  private spread = false;
  private vw = 0;
  private vh = 0;
  private place: PdfPlace;
  private resize: ResizeObserver;
  private cleanups: (() => void)[] = [];
  private readonly maxPixels = isTouchDevice() ? 8 * 1024 * 1024 : 16 * 1024 * 1024;

  constructor(host: HTMLElement, doc: PDFDocumentProxy, first: Size, opts: ViewOptions) {
    this.host = host;
    this.doc = doc;
    this.opts = opts;
    this.mode = opts.mode;
    this.place = { page: clamp(opts.start.page, 0, doc.numPages - 1), fraction: clamp(opts.start.fraction || 0, 0, 1) };
    this.sizes = Array.from({ length: doc.numPages }, () => ({ ...first }));
    this.known.add(0);
    this.content = document.createElement("div");
    this.content.className = "pdf-content";
    host.replaceChildren(this.content);
    host.dataset.mode = this.mode;
    this.resize = new ResizeObserver(() => {
      if (this.host.clientWidth === this.vw && this.host.clientHeight === this.vh) return;
      this.relayout(this.place);
    });
    this.resize.observe(host);
    this.bind();
    this.relayout(this.place);
  }

  // ---------- layout ----------

  private padding() {
    const phone = this.vw < 600;
    return { x: phone ? 6 : 20, y: phone ? 8 : 18, gap: phone ? 8 : 18 };
  }

  private relayout(anchor: PdfPlace, screen?: { x: number; y: number }) {
    this.vw = this.host.clientWidth;
    this.vh = this.host.clientHeight;
    if (!this.vw || !this.vh) return;
    const pad = this.padding();
    const n = this.sizes.length;
    this.boxes = new Array(n);
    this.slots = [];
    this.slotOf = new Array(n);
    let width = this.vw;
    let height = this.vh;
    if (this.mode === "scroll") {
      // Fit the page width (a reading measure on wide screens), then zoom.
      const measure = Math.min(this.vw - pad.x * 2, this.vw >= 1100 ? 980 : Infinity);
      let y = pad.y;
      let widest = 0;
      for (let i = 0; i < n; i++) {
        const scale = (measure / this.sizes[i].w) * this.zoom;
        const w = Math.floor(this.sizes[i].w * scale);
        const h = Math.floor(this.sizes[i].h * scale);
        this.boxes[i] = { x: 0, y, w, h, scale };
        this.slotOf[i] = i;
        this.slots.push({ pages: [i], x: 0, y, w, h });
        widest = Math.max(widest, w);
        y += h + pad.gap;
      }
      width = Math.max(this.vw, widest + pad.x * 2);
      height = y - pad.gap + pad.y;
      for (const box of this.boxes) box.x = Math.round((width - box.w) / 2);
    } else {
      this.spread = this.vw >= 900 && this.vw > this.vh * 1.15;
      const groups: number[][] = [];
      if (this.spread) {
        groups.push([0]);
        for (let i = 1; i < n; i += 2) groups.push(i + 1 < n ? [i, i + 1] : [i]);
      } else for (let i = 0; i < n; i++) groups.push([i]);
      const zoomed = this.zoom > 1.001;
      const availW = this.vw - pad.x * 2;
      // Tablets and laptops: keep the page clear of the bar and the page scrubber (as Books does), so nothing on it
      // ever sits under the chrome. Phones use the whole screen (the chrome hides while reading).
      const top = this.vw >= 600 ? 60 : pad.y;
      const bottom = this.vw >= 600 ? 50 : pad.y;
      const availH = this.vh - top - bottom;
      groups.forEach((pages, k) => {
        // Same height for both pages of a spread; the pair fits the screen.
        const ratio = pages.reduce((sum, p) => sum + this.sizes[p].w / this.sizes[p].h, 0);
        const gap = pages.length > 1 ? 0 : 0;
        const fitH = Math.min(availH, (availW - gap) / ratio);
        const h = Math.floor(fitH * (zoomed ? this.zoom : 1));
        const w = pages.reduce((sum, p) => sum + Math.floor((this.sizes[p].w / this.sizes[p].h) * h), 0) + gap;
        const slotW = zoomed ? Math.max(this.vw, w + pad.x * 2) : this.vw;
        const slotH = zoomed ? Math.max(this.vh, h + pad.y * 2) : this.vh;
        const slotX = zoomed ? 0 : k * this.vw;
        const slot: Slot = { pages, x: slotX, y: 0, w: slotW, h: slotH };
        this.slots.push(slot);
        let x = slotX + Math.round((slotW - w) / 2);
        const y = zoomed ? Math.round((slotH - h) / 2) : top + Math.max(0, Math.round((availH - h) / 2));
        for (const p of pages) {
          const pw = Math.floor((this.sizes[p].w / this.sizes[p].h) * h);
          this.boxes[p] = { x, y, w: pw, h, scale: h / this.sizes[p].h };
          this.slotOf[p] = k;
          x += pw + gap;
        }
      });
      this.slot = this.slotOf[clamp(anchor.page, 0, n - 1)] ?? 0;
      if (zoomed) {
        const s = this.slots[this.slot];
        width = s.w;
        height = s.h;
      } else {
        width = this.slots.length * this.vw;
        height = this.vh;
      }
    }
    this.host.dataset.mode = this.mode;
    this.host.dataset.zoomed = this.zoom > 1.001 ? "1" : "";
    this.content.style.width = `${width}px`;
    this.content.style.height = `${height}px`;
    this.buildSnaps();
    // Move existing page elements to their new boxes (canvases stretch until re-rendered at the new size).
    for (const [index, state] of this.states) {
      if (!this.visibleInLayout(index)) { this.drop(index); continue; }
      this.placeEl(index, state);
    }
    this.scrollToAnchor(anchor, screen);
    this.update();
  }

  /** In pages mode zoomed in, only the shown slot is laid out. */
  private visibleInLayout(index: number) {
    return !(this.mode === "pages" && this.zoom > 1.001 && this.slotOf[index] !== this.slot);
  }

  private snaps: HTMLDivElement | null = null;
  private heading: { slot: number; at: number } | null = null;
  private buildSnaps() {
    this.snaps?.remove();
    this.snaps = null;
    if (this.mode !== "pages" || this.zoom > 1.001) return;
    const holder = document.createElement("div");
    holder.className = "pdf-snaps";
    const frag = document.createDocumentFragment();
    for (const slot of this.slots) {
      const snap = document.createElement("div");
      snap.className = "pdf-snap";
      snap.style.left = `${slot.x}px`;
      snap.style.width = `${this.vw}px`;
      frag.appendChild(snap);
    }
    holder.appendChild(frag);
    this.content.prepend(holder);
    this.snaps = holder;
  }

  private placeEl(index: number, state: PageState) {
    const box = this.boxes[index];
    const slot = this.slots[this.slotOf[index]];
    const pair = this.mode === "pages" && slot && slot.pages.length === 2;
    state.el.classList.toggle("spread-left", Boolean(pair && slot.pages[0] === index));
    state.el.classList.toggle("spread-right", Boolean(pair && slot.pages[1] === index));
    const style = state.el.style;
    style.left = `${box.x}px`;
    style.top = `${box.y}px`;
    style.width = `${box.w}px`;
    style.height = `${box.h}px`;
    style.setProperty("--total-scale-factor", String(box.scale));
  }

  private scrollToAnchor(anchor: PdfPlace, screen?: { x: number; y: number }) {
    const page = clamp(anchor.page, 0, this.sizes.length - 1);
    const box = this.boxes[page];
    if (!box) return;
    if (this.mode === "scroll") {
      const pad = this.padding();
      if (screen && "fx" in anchor) {
        const a = anchor as PdfPlace & { fx: number };
        this.host.scrollLeft = box.x + a.fx * box.w - screen.x;
        this.host.scrollTop = box.y + anchor.fraction * box.h - screen.y;
      } else {
        this.host.scrollTop = Math.max(0, box.y - pad.y + anchor.fraction * box.h);
        this.host.scrollLeft = Math.max(0, (this.content.offsetWidth - this.vw) / 2);
      }
    } else if (this.zoom > 1.001) {
      const a = anchor as PdfPlace & { fx?: number };
      const fx = a.fx ?? 0.5;
      const sx = screen?.x ?? this.vw / 2;
      const sy = screen?.y ?? (a.fx === undefined ? 0 : this.vh / 2);
      this.host.scrollLeft = box.x + fx * box.w - sx;
      this.host.scrollTop = a.fx === undefined && !screen ? 0 : box.y + anchor.fraction * box.h - sy;
    } else {
      this.host.scrollLeft = this.slots[this.slotOf[page]].x;
      this.host.scrollTop = 0;
    }
  }

  // ---------- what is on screen ----------

  /** The page under the top third of the screen (scroll) or the slot shown (pages), with how far down it is. */
  private readPlace(): PdfPlace {
    if (this.mode === "pages") {
      if (this.zoom <= 1.001) this.slot = clamp(Math.round(this.host.scrollLeft / Math.max(1, this.vw)), 0, this.slots.length - 1);
      const page = this.slots[this.slot]?.pages[0] ?? 0;
      return { page, fraction: 0 };
    }
    const y = this.host.scrollTop + this.vh * 0.3;
    const i = this.pageAtY(y);
    const box = this.boxes[i];
    return { page: i, fraction: clamp((this.host.scrollTop + this.padding().y - box.y) / box.h, 0, 1) };
  }

  private pageAtY(y: number): number {
    let lo = 0;
    let hi = this.boxes.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.boxes[mid].y <= y) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  /** Pages to have rendered: on screen first, then neighbours (fewer when zoomed in, to save memory). */
  private wanted(): { now: number[]; soon: number[] } {
    const n = this.boxes.length;
    if (this.mode === "pages") {
      const current = this.zoom > 1.001 ? this.slot : clamp(Math.round(this.host.scrollLeft / Math.max(1, this.vw)), 0, this.slots.length - 1);
      const left = this.host.scrollLeft / Math.max(1, this.vw);
      const shown = new Set<number>([current, Math.floor(left), Math.ceil(left)].filter((k) => k >= 0 && k < this.slots.length));
      const now = [...shown].flatMap((k) => this.slots[k].pages);
      const soon = this.zoom > 1.001 ? [] : [current - 1, current + 1, current + 2].filter((k) => k >= 0 && k < this.slots.length && !shown.has(k)).flatMap((k) => this.slots[k].pages);
      return { now, soon };
    }
    const top = this.host.scrollTop;
    const bottom = top + this.vh;
    const first = this.pageAtY(top);
    const now: number[] = [];
    for (let i = first; i < n && this.boxes[i].y < bottom; i++) now.push(i);
    const extra = this.zoom > 1.5 ? 1 : 2;
    const soon: number[] = [];
    for (let k = 1; k <= extra; k++) {
      if (now[now.length - 1] + k < n) soon.push(now[now.length - 1] + k);
      if (first - k >= 0) soon.push(first - k);
    }
    return { now, soon };
  }

  private update = () => {
    this.raf = 0;
    if (this.destroyed || !this.boxes.length) return;
    const { now, soon } = this.wanted();
    const keep = new Set([...now, ...soon]);
    for (const index of [...this.states.keys()]) if (!keep.has(index)) this.drop(index);
    for (const index of [...now, ...soon]) this.ensureEl(index);
    this.queue = new Set([...now, ...soon]);
    void this.pump();
    const place = this.readPlace();
    if (place.page !== this.place.page || Math.abs(place.fraction - this.place.fraction) > 0.002) {
      this.place = place;
      this.opts.onPlace(place);
    }
  };

  private schedule() {
    if (!this.raf) this.raf = requestAnimationFrame(this.update);
  }

  // ---------- pages ----------

  private ensureEl(index: number): PageState {
    let state = this.states.get(index);
    if (state) return state;
    const el = document.createElement("div");
    el.className = "pdf-page";
    el.dataset.page = String(index);
    el.dataset.testid = "pdf-page";
    el.setAttribute("data-testid", "pdf-page");
    el.setAttribute("aria-label", `Page ${index + 1}`);
    el.setAttribute("role", "img");
    const marks = document.createElement("div");
    marks.className = "pdf-marks";
    el.appendChild(marks);
    state = { el, canvas: null, scale: 0, task: null, text: null, textState: "none", marks };
    this.states.set(index, state);
    this.placeEl(index, state);
    this.content.appendChild(el);
    return state;
  }

  private drop(index: number) {
    const state = this.states.get(index);
    if (!state) return;
    state.task?.cancel();
    if (state.canvas) { state.canvas.width = 0; state.canvas.height = 0; }
    state.el.remove();
    this.states.delete(index);
    this.queue.delete(index);
    for (const [id, cached] of this.markRects) if (cached.page === index) this.markRects.delete(id);
    // Far away: let pdf.js free the page's resources too.
    const proxy = this.proxies.get(index);
    if (proxy && this.proxies.size > 12) {
      this.proxies.delete(index);
      void proxy.then((page) => page.cleanup()).catch(() => undefined);
    }
  }

  private page(index: number): Promise<PDFPageProxy> {
    let proxy = this.proxies.get(index);
    if (!proxy) {
      proxy = this.doc.getPage(index + 1);
      this.proxies.set(index, proxy);
      proxy.catch(() => this.proxies.delete(index));
    }
    return proxy;
  }

  private targetScale(index: number) {
    const box = this.boxes[index];
    const ratio = Math.min(window.devicePixelRatio || 1, 3);
    let scale = box.scale * ratio;
    const pixels = this.sizes[index].w * this.sizes[index].h * scale * scale;
    if (pixels > this.maxPixels) scale *= Math.sqrt(this.maxPixels / pixels);
    return scale;
  }

  /** One render at a time (the worker is single-threaded anyway), most wanted first. */
  private async pump() {
    if (this.rendering) return;
    this.rendering = true;
    try {
      while (!this.destroyed) {
        const next = [...this.queue].find((index) => {
          const state = this.states.get(index);
          if (!state) return false;
          const target = this.targetScale(index);
          return !state.canvas || Math.abs(state.scale - target) / target > 0.04 || state.textState === "none";
        });
        if (next === undefined) break;
        this.queue.delete(next);
        await this.renderPage(next);
      }
    } finally {
      this.rendering = false;
    }
  }

  private async renderPage(index: number) {
    const state = this.states.get(index);
    if (!state) return;
    let page: PDFPageProxy;
    try { page = await this.page(index); } catch { return; }
    if (this.destroyed || this.states.get(index) !== state) return;
    // The real size of this page (most PDFs have one size; some mix them).
    if (!this.known.has(index)) {
      this.known.add(index);
      const raw = page.getViewport({ scale: 1 });
      const size = { w: raw.width, h: raw.height };
      if (Math.abs(size.w - this.sizes[index].w) > 0.5 || Math.abs(size.h - this.sizes[index].h) > 0.5) {
        this.sizes[index] = size;
        this.relayout(this.readPlace());
        this.queue.add(index);
        return;
      }
    }
    const target = this.targetScale(index);
    if (!state.canvas || Math.abs(state.scale - target) / target > 0.04) {
      const viewport = page.getViewport({ scale: target });
      const canvas = document.createElement("canvas");
      canvas.className = "pdf-canvas";
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const context = canvas.getContext("2d", { alpha: false });
      if (!context) return;
      const task = page.render({ canvasContext: context, canvas, viewport });
      state.task = task;
      try {
        await task.promise;
      } catch {
        canvas.width = 0;
        canvas.height = 0;
        return;
      } finally {
        if (state.task === task) state.task = null;
      }
      if (this.destroyed || this.states.get(index) !== state) { canvas.width = 0; canvas.height = 0; return; }
      // Swap in the sharp canvas only once it is drawn: no blank flash while zooming.
      const old = state.canvas;
      if (old) { old.replaceWith(canvas); old.width = 0; old.height = 0; }
      else state.el.prepend(canvas);
      state.canvas = canvas;
      state.scale = target;
      state.el.classList.add("drawn");
      if (!this.painted) {
        this.painted = true;
        this.opts.onFirstPaint?.();
      }
    }
    if (state.textState === "none") await this.buildText(index, page, state);
  }

  private async buildText(index: number, page: PDFPageProxy, state: PageState) {
    state.textState = "loading";
    try {
      const { TextLayer } = await import("pdfjs-dist");
      const div = document.createElement("div");
      div.className = "textLayer";
      const layer = new TextLayer({ textContentSource: page.streamTextContent({ includeMarkedContent: true }), container: div, viewport: page.getViewport({ scale: this.boxes[index].scale }) });
      await layer.render();
      if (this.destroyed || this.states.get(index) !== state) return;
      const end = document.createElement("div");
      end.className = "endOfContent";
      div.appendChild(end);
      state.marks.after(div);
      state.text = div;
      state.textState = "ready";
      this.paintMarks(index);
    } catch {
      state.textState = "ready"; // a page without text (a scan): nothing to select
    }
  }

  // ---------- kept passages ----------

  setMarks(marks: PdfMark[]) {
    this.marks = marks;
    this.markRects.clear();
    for (const index of this.states.keys()) this.paintMarks(index);
  }

  /** Text nodes of a page's text layer, in order, with where each starts. */
  private textNodes(layer: HTMLElement): { node: Text; start: number }[] {
    const out: { node: Text; start: number }[] = [];
    const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
    let at = 0;
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      out.push({ node, start: at });
      at += node.data.length;
    }
    return out;
  }

  private rangeFor(layer: HTMLElement, start: number, end: number): Range | null {
    const nodes = this.textNodes(layer);
    if (!nodes.length) return null;
    const find = (offset: number) => {
      for (let i = nodes.length - 1; i >= 0; i--) if (nodes[i].start <= offset) return { node: nodes[i].node, offset: clamp(offset - nodes[i].start, 0, nodes[i].node.data.length) };
      return { node: nodes[0].node, offset: 0 };
    };
    const a = find(start);
    const b = find(end);
    const range = document.createRange();
    try {
      range.setStart(a.node, a.offset);
      range.setEnd(b.node, b.offset);
    } catch { return null; }
    return range;
  }

  private paintMarks(index: number) {
    const state = this.states.get(index);
    if (!state) return;
    state.marks.replaceChildren();
    if (!state.text) return;
    const here = this.marks.filter((mark) => mark.page === index);
    if (!here.length) return;
    const pageRect = state.el.getBoundingClientRect();
    if (!pageRect.width || !pageRect.height) return;
    for (const mark of here) {
      let cached = this.markRects.get(mark.id);
      if (!cached) {
        const range = this.rangeFor(state.text, mark.start, mark.end);
        if (!range) continue;
        // Rects as fractions of the page, so they stay put through zoom without being measured again.
        const rects = mergeRects([...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5)).map((r) => ({
          l: (r.left - pageRect.left) / pageRect.width,
          t: (r.top - pageRect.top) / pageRect.height,
          w: r.width / pageRect.width,
          h: r.height / pageRect.height,
        }));
        cached = { page: index, rects };
        this.markRects.set(mark.id, cached);
      }
      for (const r of cached.rects) {
        const el = document.createElement("i");
        el.className = mark.flash ? "pdf-mark flash" : "pdf-mark";
        el.dataset.id = mark.id;
        el.setAttribute("data-testid", "pdf-mark");
        el.style.left = `${r.l * 100}%`;
        el.style.top = `${r.t * 100}%`;
        el.style.width = `${r.w * 100}%`;
        el.style.height = `${r.h * 100}%`;
        state.marks.appendChild(el);
      }
    }
  }

  private markAt(clientX: number, clientY: number): { id: string; rect: DOMRect } | null {
    for (const state of this.states.values()) {
      for (const el of state.marks.children) {
        const rect = el.getBoundingClientRect();
        if (clientX >= rect.left - 2 && clientX <= rect.right + 2 && clientY >= rect.top - 2 && clientY <= rect.bottom + 2) return { id: (el as HTMLElement).dataset.id || "", rect };
      }
    }
    return null;
  }

  /** The current selection, if it is inside one page's text: offsets into that page's text, and readable text. */
  readSelection(): PdfSelection | null {
    const selection = document.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
    const range = selection.getRangeAt(0);
    const startEl = (range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement) as Element | null;
    const layer = startEl?.closest?.(".textLayer") as HTMLElement | null;
    if (!layer || !this.host.contains(layer)) return null;
    const pageEl = layer.closest(".pdf-page") as HTMLElement | null;
    const page = Number(pageEl?.dataset.page ?? -1);
    if (page < 0) return null;
    const nodes = this.textNodes(layer);
    if (!nodes.length) return null;
    const offsetOf = (container: Node, offset: number, atEnd: boolean): number => {
      if (container.nodeType === 3) {
        const hit = nodes.find((entry) => entry.node === container);
        if (hit) return hit.start + offset;
      }
      // An element boundary (or outside the layer): the nearest text node edge.
      const probe = document.createRange();
      let best = atEnd ? nodes[nodes.length - 1].start + nodes[nodes.length - 1].node.data.length : 0;
      for (const entry of nodes) {
        probe.selectNodeContents(entry.node);
        try {
          if (atEnd ? probe.compareBoundaryPoints(Range.START_TO_END, rangeAt(container, offset)) > 0 : probe.compareBoundaryPoints(Range.END_TO_START, rangeAt(container, offset)) >= 0) {
            best = entry.start;
            break;
          }
        } catch { /* different trees */ }
      }
      return best;
    };
    const start = offsetOf(range.startContainer, range.startOffset, false);
    const endInside = layer.contains(range.endContainer);
    const total = nodes[nodes.length - 1].start + nodes[nodes.length - 1].node.data.length;
    const end = endInside ? offsetOf(range.endContainer, range.endOffset, true) : total;
    if (end <= start) return null;
    const text = this.pageText(layer, start, end);
    if (!text.trim()) return null;
    const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
    const rect = rects.length ? unionRect(rects) : layer.getBoundingClientRect();
    return { page, start, end, text, rect };
  }

  /** Readable text between two offsets: line breaks become spaces, words split by a hyphen at a line end are joined. */
  pageText(layer: HTMLElement, start: number, end: number): string {
    let out = "";
    for (const { node, start: at } of this.textNodes(layer)) {
      const len = node.data.length;
      if (at + len <= start) continue;
      if (at >= end) break;
      out += node.data.slice(Math.max(0, start - at), Math.min(len, end - at));
      const span = node.parentElement;
      const next = span?.nextSibling as Element | null;
      if (next && next.nodeName === "BR") out += "\n";
    }
    return out.replace(/(\w)-\n(\w)/g, "$1$2").replace(/[ \t\r]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{2,}/g, "\n\n").trim();
  }

  /** The whole text of a page (for the context around a kept passage). */
  textOf(index: number): string | null {
    const layer = this.states.get(index)?.text;
    if (!layer) return null;
    return this.textNodes(layer).map((entry) => entry.node.data).join("");
  }

  // ---------- navigation ----------

  get current(): PdfPlace { return this.place; }
  get pageCount(): number { return this.sizes.length; }

  goTo(page: number, fraction = 0) {
    const target = clamp(page, 0, this.sizes.length - 1);
    if (this.mode === "pages" && this.zoom > 1.001) {
      this.zoom = 1;
      this.opts.onZoom?.(1);
      this.relayout({ page: target, fraction: 0 });
    } else this.scrollToAnchor({ page: target, fraction });
    this.update();
  }

  /** Pages mode: one slot on; scroll mode: about a screen on. */
  turn(dir: 1 | -1) {
    if (this.mode === "pages") {
      // A second press while the first turn is still sliding goes on from where that one is heading.
      const from = this.heading && Date.now() - this.heading.at < 600 ? this.heading.slot : this.slot;
      const next = clamp(from + dir, 0, this.slots.length - 1);
      if (next === from && this.zoom <= 1.001) return;
      if (this.zoom > 1.001) { this.goTo(this.slots[next].pages[0]); return; }
      this.heading = { slot: next, at: Date.now() };
      this.host.scrollTo({ left: this.slots[next].x, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      return;
    }
    this.host.scrollBy({ top: dir * (this.vh - 60), behavior: "smooth" });
  }

  setMode(mode: PdfMode) {
    if (mode === this.mode) return;
    const place = this.readPlace();
    this.mode = mode;
    this.zoom = 1;
    this.opts.onZoom?.(1);
    for (const index of [...this.states.keys()]) this.drop(index);
    this.relayout(place);
  }

  setDim(dim: boolean) {
    this.host.classList.toggle("dim", dim);
  }

  // ---------- zoom ----------

  /** Where a screen point falls: the page under it (or nearest) and the point as fractions of that page. */
  private anchorAt(clientX: number, clientY: number): PdfPlace & { fx: number } {
    const host = this.host.getBoundingClientRect();
    const x = clientX - host.left + this.host.scrollLeft;
    const y = clientY - host.top + this.host.scrollTop;
    let best = this.place.page;
    let bestDist = Infinity;
    const candidates = this.mode === "scroll" ? [this.pageAtY(y), this.pageAtY(y) + 1] : (this.slots[this.slot]?.pages || []);
    for (const i of candidates) {
      const box = this.boxes[i];
      if (!box) continue;
      const dx = x < box.x ? box.x - x : x > box.x + box.w ? x - box.x - box.w : 0;
      const dy = y < box.y ? box.y - y : y > box.y + box.h ? y - box.y - box.h : 0;
      const dist = dx + dy;
      if (dist < bestDist) { bestDist = dist; best = i; }
    }
    const box = this.boxes[best];
    return { page: best, fraction: (y - box.y) / box.h, fx: (x - box.x) / box.w };
  }

  setZoom(zoom: number, around?: { x: number; y: number }) {
    const next = clamp(zoom, ZOOM_MIN, ZOOM_MAX);
    if (Math.abs(next - this.zoom) < 0.005) return;
    const host = this.host.getBoundingClientRect();
    const point = around || { x: host.left + this.vw / 2, y: host.top + this.vh / 2 };
    const anchor = this.mode === "pages" && this.zoom <= 1.001 && next <= 1.001 ? this.readPlace() : this.anchorAt(point.x, point.y);
    this.zoom = next;
    this.opts.onZoom?.(next);
    this.relayout(anchor, next > 1.001 || this.mode === "scroll" ? { x: point.x - host.left, y: point.y - host.top } : undefined);
  }

  zoomBy(factor: number, around?: { x: number; y: number }) {
    this.setZoom(this.zoom * factor, around);
  }

  /** A live pinch: scale the drawn pages with a transform; the real re-layout (and sharp re-render) happens on release. */
  private preview: { origin: { x: number; y: number }; client: { x: number; y: number }; scale: number } | null = null;
  private beginPreview(clientX: number, clientY: number) {
    const host = this.host.getBoundingClientRect();
    this.preview = { origin: { x: clientX - host.left + this.host.scrollLeft, y: clientY - host.top + this.host.scrollTop }, client: { x: clientX, y: clientY }, scale: 1 };
    this.content.style.transformOrigin = `${this.preview.origin.x}px ${this.preview.origin.y}px`;
    this.host.classList.add("pinching");
  }
  private movePreview(scale: number, dx = 0, dy = 0) {
    if (!this.preview) return;
    const bounded = clamp(this.zoom * scale, ZOOM_MIN * 0.75, ZOOM_MAX * 1.15) / this.zoom;
    this.preview.scale = bounded;
    this.content.style.transform = `translate(${dx}px, ${dy}px) scale(${bounded})`;
  }
  private endPreview(at?: { x: number; y: number }) {
    if (!this.preview) return;
    const { scale, client } = this.preview;
    this.preview = null;
    this.content.style.transform = "";
    this.content.style.transformOrigin = "";
    this.host.classList.remove("pinching");
    this.setZoom(this.zoom * scale, at || client);
  }

  // ---------- input ----------

  private bind() {
    const host = this.host;
    const on = <K extends keyof HTMLElementEventMap>(target: HTMLElement | Document | Window, type: K | string, fn: (event: never) => void, options?: AddEventListenerOptions) => {
      target.addEventListener(type, fn as EventListener, options);
      this.cleanups.push(() => target.removeEventListener(type, fn as EventListener, options));
    };
    on(host, "scroll", () => {
      this.schedule();
      window.clearTimeout(this.settleTimer);
      this.settleTimer = window.setTimeout(() => this.schedule(), 120);
    }, { passive: true });

    // Pinch on touch screens (the browser's own page zoom is off for this area: touch-action pan-x pan-y).
    let pinch: { d0: number; mx: number; my: number } | null = null;
    const dist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const mid = (t: TouchList) => ({ x: (t[0].clientX + t[1].clientX) / 2, y: (t[0].clientY + t[1].clientY) / 2 });
    on(host, "touchstart", (event: TouchEvent) => {
      if (event.touches.length === 2) {
        const m = mid(event.touches);
        pinch = { d0: dist(event.touches) || 1, mx: m.x, my: m.y };
        this.beginPreview(m.x, m.y);
        event.preventDefault();
      }
    }, { passive: false });
    on(host, "touchmove", (event: TouchEvent) => {
      if (!pinch || event.touches.length < 2) return;
      event.preventDefault();
      const m = mid(event.touches);
      this.movePreview(dist(event.touches) / pinch.d0, m.x - pinch.mx, m.y - pinch.my);
    }, { passive: false });
    const endPinch = (event: TouchEvent) => {
      if (!pinch || event.touches.length >= 2) return;
      const p = pinch;
      pinch = null;
      this.endPreview({ x: p.mx, y: p.my });
      suppressTap = Date.now() + 400;
    };
    on(host, "touchend", endPinch);
    on(host, "touchcancel", endPinch);
    // Safari (iOS and Mac trackpads) sends gesture events too; keep the page itself from zooming.
    let gesture = false;
    on(host, "gesturestart", (event: Event & { clientX?: number; clientY?: number }) => {
      event.preventDefault();
      if (pinch || isTouchDevice()) return;
      gesture = true;
      const host = this.host.getBoundingClientRect();
      this.beginPreview(event.clientX ?? host.left + this.vw / 2, event.clientY ?? host.top + this.vh / 2);
    }, { passive: false });
    on(host, "gesturechange", (event: Event & { scale?: number }) => {
      event.preventDefault();
      if (gesture) this.movePreview(event.scale || 1);
    }, { passive: false });
    on(host, "gestureend", (event: Event) => {
      event.preventDefault();
      if (gesture) { gesture = false; this.endPreview(); }
    }, { passive: false });

    // Trackpad pinch in Chrome/Edge/Firefox arrives as ctrl+wheel; a plain wheel in pages mode turns the page.
    let wheelTimer = 0;
    let wheelAcc = 0;
    let wheelLock = 0;
    on(host, "wheel", (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        if (!this.preview) this.beginPreview(event.clientX, event.clientY);
        const scale = (this.preview?.scale || 1) * Math.exp(-event.deltaY * 0.01);
        this.movePreview(scale);
        window.clearTimeout(wheelTimer);
        wheelTimer = window.setTimeout(() => this.endPreview({ x: event.clientX, y: event.clientY }), 140);
        return;
      }
      if (this.mode === "pages" && this.zoom <= 1.001 && Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
        event.preventDefault();
        if (Date.now() < wheelLock) return;
        wheelAcc += event.deltaY;
        if (Math.abs(wheelAcc) > 40) {
          this.turn(wheelAcc > 0 ? 1 : -1);
          wheelAcc = 0;
          wheelLock = Date.now() + 380;
        }
      }
    }, { passive: false });

    // Taps: edge zones turn pages (pages mode), the middle shows the chrome; a double tap zooms in or back out.
    let down: { x: number; y: number; t: number; id: number } | null = null;
    let lastTap = 0;
    let tapTimer = 0;
    let suppressTap = 0;
    on(host, "pointerdown", (event: PointerEvent) => {
      if (!event.isPrimary) { down = null; return; }
      down = { x: event.clientX, y: event.clientY, t: Date.now(), id: event.pointerId };
    });
    on(host, "pointerup", (event: PointerEvent) => {
      const start = down;
      down = null;
      if (!start || start.id !== event.pointerId || Date.now() < suppressTap) return;
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10 || Date.now() - start.t > 450) return;
      const selection = document.getSelection();
      if (selection && !selection.isCollapsed) return;
      const mark = this.markAt(event.clientX, event.clientY);
      if (mark && this.opts.onMarkTap) { this.opts.onMarkTap(mark.id, mark.rect); return; }
      const point = { x: event.clientX, y: event.clientY };
      const now = Date.now();
      if (event.pointerType === "touch" && now - lastTap < 300) {
        window.clearTimeout(tapTimer);
        lastTap = 0;
        this.setZoom(this.zoom > 1.2 ? 1 : 2.2, point);
        return;
      }
      lastTap = now;
      const host = this.host.getBoundingClientRect();
      const rel = (event.clientX - host.left) / Math.max(1, host.width);
      const zone: "prev" | "next" | "middle" = this.mode === "pages" && this.zoom <= 1.001 ? (rel < 0.28 ? "prev" : rel > 0.72 ? "next" : "middle") : "middle";
      const fire = () => {
        if (zone === "prev") this.turn(-1);
        else if (zone === "next") this.turn(1);
        this.opts.onTap(zone, point);
      };
      // Touch waits a moment for a possible second tap; edge zones turn at once (a double tap there is two turns).
      if (event.pointerType === "touch" && zone === "middle") tapTimer = window.setTimeout(fire, 260);
      else fire();
    });
    on(host, "dblclick", (event: MouseEvent) => {
      if ((event as PointerEvent).pointerType === "touch") return;
      const selection = document.getSelection();
      if (selection && !selection.isCollapsed && (event.target as Element)?.closest?.(".textLayer")) return;
      this.setZoom(this.zoom > 1.2 ? 1 : 2, { x: event.clientX, y: event.clientY });
    });

    // Selection inside a page's text.
    let selTimer = 0;
    on(document, "selectionchange", () => {
      window.clearTimeout(selTimer);
      selTimer = window.setTimeout(() => {
        if (this.destroyed) return;
        this.opts.onSelect(this.readSelection());
      }, 180);
    });
    // While dragging a selection, keep it from jumping to the end of the page (pdf.js's endOfContent trick).
    on(host, "pointerdown", (event: PointerEvent) => {
      const layer = (event.target as Element)?.closest?.(".textLayer");
      layer?.classList.add("selecting");
    });
    on(document, "pointerup", () => {
      for (const layer of this.host.querySelectorAll(".textLayer.selecting")) layer.classList.remove("selecting");
    });
  }

  destroy() {
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
    window.clearTimeout(this.settleTimer);
    this.resize.disconnect();
    for (const cleanup of this.cleanups) cleanup();
    for (const index of [...this.states.keys()]) this.drop(index);
    this.content.remove();
  }
}

function rangeAt(container: Node, offset: number): Range {
  const range = document.createRange();
  range.setStart(container, offset);
  range.collapse(true);
  return range;
}

function unionRect(rects: DOMRect[]): DOMRect {
  const left = Math.min(...rects.map((r) => r.left));
  const top = Math.min(...rects.map((r) => r.top));
  const right = Math.max(...rects.map((r) => r.right));
  const bottom = Math.max(...rects.map((r) => r.bottom));
  return new DOMRect(left, top, right - left, bottom - top);
}
