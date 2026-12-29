/**
 * Margin mode's ink on the page: catches the Pencil (and, in Draw mode, a finger or the mouse) inside the reading
 * frame, keeps the book's margin notes, and draws them into two SVG layers inside the frame's scroller so they page
 * with the text: one clipped to the margins (full strength) and one clipped to the text column (translucent and
 * blended, so the words read through). Fingers keep turning pages and selecting text unless Draw is on.
 */
import { encodeStroke, simplify, strokePath, type InkPoint } from "../../shared/ink";
import { MARGIN_COLUMN, MARGIN_LAYOUT, OVER_TEXT_OPACITY, findAnchor, marginId, marginMarkup, marginWidth, marginColour, strokesNear, type MarginColour, type MarginInk, type MarginTool } from "../../shared/margins";
import { decodeStroke } from "../../shared/ink";
import { flowSwipeTransform, getMarginOverflow, layoutFrame, setMarginOverflow, marginLayout, offsetsOf, rangeFromOffsets, firstOffsetOnPage } from "../reader/engine";
import type { MarginOverflow } from "../../shared/margins";
import { notePen, penSeen } from "../ink/Ink";
import { onPalmCancel } from "../ink/palm";
import { isIPhone } from "../device";
import { putMarginInk, stamp } from "../storage/db";
import { findScratchOutTargets, type ExistingStroke } from "./scratch";

export type MarginTools = { tool: MarginTool | "eraser"; colour: MarginColour; draw: boolean };

export type MarginHost = {
  bookId: string;
  frame: () => HTMLIFrameElement | null;
  chunk: () => { spineIndex: number; textStart: number; textLength: number };
  page: () => number;
  /** Margin mode is on (a book, not an article). */
  on: () => boolean;
  /** The page's text colour when plain ink should follow it (dark themes). */
  readColour: () => string | undefined;
  night: () => boolean;
  /** Something the toolbar shows changed (undo, redo, notes). */
  changed: () => void;
  /** The layout id new notes carry (the book's margin text). */
  layout?: () => string;
  /** Legacy ink outside the fixed sheet changed the display scale. */
  relaid?: (frame: HTMLIFrameElement) => void;
};

type Placed = { x: number; y: number; page: number };
type Change = Map<string, MarginInk | undefined>;
type Step = { before: Change; after: Change };

const JOIN_MS = 2600;

type Ctx = { frame: HTMLIFrameElement; doc: Document; root: HTMLElement; scroller: HTMLElement; geo: NonNullable<ReturnType<typeof marginLayout>>; box: DOMRect };

/**
 * The stroke being written, drawn on two canvases over the page (a low-latency 2D context where the browser offers
 * one): full strength in the margins, translucent and blended over the text column, matching how a kept note looks.
 * Segments are added as the pen moves (never a full redraw); the predicted tail is drawn on its own canvas.
 */
type LivePen = {
  start: (x: number, y: number, pressure: number, width: number) => void;
  to: (x: number, y: number, width: number) => void;
  predict: (points: [number, number][]) => void;
  clear: () => void;
};
const livePens = new WeakMap<Document, LivePen>();
/** Blend the live stroke over the text like a kept note (costly to composite on some devices). */
const BLEND_LIVE = (globalThis as { __vellumBlendLive?: boolean }).__vellumBlendLive ?? true;

function livePen(c: Ctx, look: { colour: string; marker: boolean; night: boolean }): LivePen | null {
  const { doc } = c;
  const view = doc.defaultView;
  if (!view) return null;
  const w = doc.documentElement.clientWidth;
  const h = doc.documentElement.clientHeight;
  const dpr = view.devicePixelRatio || 1;
  // The text column on screen (the page is aligned to the frame, so its columns sit at side .. side + column).
  const colLeft = c.geo.side;
  const colRight = c.geo.side + c.geo.column;
  // Each canvas covers only where it draws and is hidden between strokes, so it costs the compositor nothing
  // while reading (and as little as possible while writing).
  const make = (id: string, style: string, left = 0, width = w) => {
    let canvas = doc.getElementById(id) as HTMLCanvasElement | null;
    if (!canvas) {
      canvas = doc.createElement("canvas");
      canvas.id = id;
      canvas.setAttribute("aria-hidden", "true");
      doc.body.appendChild(canvas);
    }
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(h * dpr);
    }
    canvas.setAttribute("style", `position:fixed;left:${left}px;top:0;width:${width}px;height:${h}px;pointer-events:none;z-index:6;touch-action:none;display:none;${style}`);
    const g = (canvas.getContext("2d", { desynchronized: true } as CanvasRenderingContext2DSettings) || canvas.getContext("2d"))!;
    g.setTransform(dpr, 0, 0, dpr, -left * dpr, 0);
    g.lineCap = "round";
    g.lineJoin = "round";
    g.strokeStyle = look.colour;
    return g;
  };
  const alpha = look.marker ? "opacity:.5;" : "";
  // The margins: one small canvas each side of the text column.
  const clip = () => `clip-path:inset(${c.geo.top}px 0 ${Math.max(0, h - c.geo.top - c.geo.pageHeight)}px 0);`;
  const sideL = make("vm-c-side", alpha + clip(), c.geo.left, Math.max(1, colLeft - c.geo.left));
  const sideR = make("vm-c-side-r", alpha + clip(), colRight, Math.max(1, c.geo.right - colRight));
  const text = make("vm-c-text", `opacity:${(look.marker ? 0.5 : 1) * OVER_TEXT_OPACITY};${BLEND_LIVE ? `mix-blend-mode:${look.night ? "screen" : "multiply"};` : ""}`, colLeft, Math.max(1, colRight - colLeft));
  const pred = make("vm-c-pred", `opacity:${look.marker ? 0.25 : 0.6};clip-path:inset(${c.geo.top}px ${Math.max(0, w - c.geo.right)}px ${Math.max(0, h - c.geo.top - c.geo.pageHeight)}px ${c.geo.left}px);`);
  text.canvas.style.clipPath = `inset(${c.geo.top}px 0 ${Math.max(0, h - c.geo.top - c.geo.pageHeight)}px 0)`;
  const show = (on: boolean) => { for (const g of [sideL, sideR, text, pred]) g.canvas.style.display = on ? "block" : "none"; };
  let last: [number, number] = [0, 0];
  // A segment is drawn on each canvas it crosses (each canvas clips to itself, so a stroke stays continuous).
  const seg = (g: CanvasRenderingContext2D, a: [number, number], b: [number, number], width: number, from: number, to: number) => {
    const pad = width + 1;
    if (Math.max(a[0], b[0]) + pad < from || Math.min(a[0], b[0]) - pad > to) return;
    g.lineWidth = width;
    g.beginPath();
    g.moveTo(a[0], a[1]);
    g.lineTo(b[0], b[1]);
    g.stroke();
  };
  const segs = (a: [number, number], b: [number, number], width: number) => {
    seg(sideL, a, b, width, 0, colLeft);
    seg(text, a, b, width, colLeft, colRight);
    seg(sideR, a, b, width, colRight, w);
  };
  const wipe = (g: CanvasRenderingContext2D) => { g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, g.canvas.width, g.canvas.height); g.restore(); };
  let width = 2;
  let guess: [number, number, number, number] | null = null;
  const pen: LivePen = {
    start(x, y, _pressure, w0) { show(true); width = w0; last = [x, y]; segs(last, last, width); },
    to(x, y, w1) {
      width = w1;
      const next: [number, number] = [x, y];
      segs(last, next, width);
      last = next;
    },
    predict(points) {
      // Only the box the last guess covered is wiped (never the whole screen per move).
      if (guess) { pred.clearRect(guess[0], guess[1], guess[2] - guess[0], guess[3] - guess[1]); guess = null; }
      if (!points.length) return;
      pred.lineWidth = width;
      pred.beginPath();
      pred.moveTo(last[0], last[1]);
      let box: [number, number, number, number] = [last[0], last[1], last[0], last[1]];
      for (const [x, y] of points) { pred.lineTo(x, y); box = [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)]; }
      pred.stroke();
      const pad = width + 2;
      guess = [box[0] - pad, box[1] - pad, box[2] + pad, box[3] + pad];
    },
    clear() { wipe(sideL); wipe(sideR); wipe(text); wipe(pred); guess = null; show(false); },
  };
  livePens.set(doc, pen);
  return pen;
}
const ERASE_PX = 12;

const clone = (note: MarginInk | undefined) => (note ? { ...note, anchor: { ...note.anchor }, strokes: note.strokes.slice() } : undefined);

export class MarginInkController {
  notes = new Map<string, MarginInk>();
  tools: MarginTools = { tool: "pen", colour: "ink", draw: false };
  private placed = new Map<string, Placed>();
  private undos: Step[] = [];
  private redos: Step[] = [];
  /** The note the last strokes went into (strokes written close together in time join it). */
  private open: { id: string; page: number; spine: number; at: number } | null = null;
  private live: { id: number; points: InkPoint[]; eraser: boolean; before: Change; frame: number; c: Ctx; pen: LivePen | null } | null = null;
  private lastStrokeAt = -1e9;
  private attached = new WeakSet<Document>();

  constructor(private host: MarginHost) {}

  get canUndo() { return this.undos.length > 0; }
  get canRedo() { return this.redos.length > 0; }

  /** Demo Mode: put (or replace) a prepared note, kept and drawn exactly like handwriting. */
  putNote(note: MarginInk) {
    this.notes.set(note.id, { ...note, strokes: note.strokes.slice(), deleted: undefined });
    void putMarginInk(this.notes.get(note.id)!).catch(() => undefined);
    this.render();
    this.host.changed();
  }

  hasNote(id: string): boolean {
    const note = this.notes.get(id);
    return Boolean(note && !note.deleted && note.strokes.length);
  }

  /** Notes in a chapter (for the toolbar's count and the hint when margin mode is off). */
  countIn(spineIndex: number): number {
    let n = 0;
    for (const note of this.notes.values()) if (note.spineIndex === spineIndex && !note.deleted && note.strokes.length) n++;
    return n;
  }

  /** Notes laid out on the page on screen now. */
  /** Current margin-mode frame context (null when not in margin mode). */
  context(): Ctx | null { return this.ctx(); }

  /** Placed notes currently in this chunk with their content-space origin and page. */
  placedNotes(): { note: MarginInk; at: Placed }[] {
    const out: { note: MarginInk; at: Placed }[] = [];
    for (const [id, at] of this.placed) {
      const note = this.notes.get(id);
      if (note && !note.deleted && note.strokes.length) out.push({ note, at });
    }
    return out;
  }

  onPage(): MarginInk[] {
    const page = this.host.page();
    return [...this.placed.entries()].filter(([, at]) => at.page === page).map(([id]) => this.notes.get(id)!).filter((note) => note && !note.deleted && note.strokes.length);
  }

  load(rows: MarginInk[]) {
    // Keep a note being written right now (its save may not have reached the store yet).
    const keep = this.live ? this.notes.get(this.open?.id || "") : undefined;
    this.notes = new Map(rows.map((row) => [row.id, row]));
    if (keep) this.notes.set(keep.id, keep);
    this.render();
    this.host.changed();
  }

  // ---- drawing on the page ----

  private ctx(target?: HTMLIFrameElement | null): Ctx | null {
    const frame = target === undefined ? this.host.frame() : target;
    const doc = frame?.contentDocument;
    const root = doc?.getElementById("flow");
    const scroller = doc?.getElementById("scroller");
    const geo = frame ? marginLayout(frame) : null;
    if (!frame || !doc || !root || !scroller || !geo) return null;
    const box = scroller.getBoundingClientRect();
    return { frame, doc, root, scroller, geo, box };
  }

  /** Frame (viewport) point to scroller content point. */
  private content(c: Ctx, x: number, y: number): [number, number] {
    return [x - c.box.left + c.scroller.scrollLeft, y - c.box.top + c.scroller.scrollTop];
  }

  /** A character's box, trying its neighbours when it has none (a space at a line end). */
  private charRect(root: HTMLElement, local: number): DOMRect | null {
    for (const at of [local, local + 1, local - 1, local + 2, local - 2]) {
      if (at < 0) continue;
      const range = rangeFromOffsets(root, at, at + 1);
      const rect = range ? [...range.getClientRects()].find((r) => r.width > 0.5 && r.height > 0) : null;
      if (rect) return rect;
    }
    return null;
  }

  /** The line beside a point on this page: the chunk offset of a character on it, or null. */
  private lineAt(c: Ctx, x: number, y: number): number | null {
    const { doc, root, geo } = c;
    const cx = Math.min(Math.max(x, geo.side + 6), geo.side + geo.column - 6);
    const width = doc.documentElement.clientWidth;
    for (let k = 0; k < 24; k++) {
      const dy = k === 0 ? 0 : (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 6;
      const py = y + dy;
      if (py < geo.top || py > geo.top + geo.pageHeight) continue;
      const caret = caretAt(doc, cx, py);
      if (!caret || caret.node.nodeType !== Node.TEXT_NODE || !root.contains(caret.node)) continue;
      const range = doc.createRange();
      range.setStart(caret.node, caret.offset);
      range.collapse(true);
      const local = offsetsOf(root, range).start;
      const rect = this.charRect(root, local);
      if (rect && rect.left + rect.width / 2 >= 0 && rect.left + rect.width / 2 < width) return local;
    }
    return null;
  }

  /** Content-space origin (column left, line top) and page of a note, or null when its line is not in this chunk. */
  private place(note: MarginInk, c: Ctx, text: string, chunk = this.host.chunk()): Placed | null {
    if (note.spineIndex !== chunk.spineIndex) return null;
    const local = note.anchor.start - chunk.textStart;
    if (local < 0 || local >= chunk.textLength + 1) return null;
    const at = findAnchor(text, local, note.anchor.prefix);
    const rect = this.charRect(c.root, at);
    if (!rect) return null;
    const [x, y] = this.content(c, rect.left + rect.width / 2, rect.top);
    const page = Math.max(0, Math.floor(x / c.geo.step));
    return { x: page * c.geo.step + c.geo.side, y, page };
  }

  /** Context and placement of another frame laid out as Margin Mode, without drawing or changing this page. */
  placementIn(frame: HTMLIFrameElement): { context: Ctx; placed: { note: MarginInk; at: Placed }[] } | null {
    const c = this.ctx(frame);
    if (!c) return null;
    const text = c.root.textContent || "";
    const placed: { note: MarginInk; at: Placed }[] = [];
    for (const note of this.notes.values()) {
      if (note.deleted || !note.strokes.length) continue;
      const at = this.place(note, c, text);
      if (at) placed.push({ note, at });
    }
    return { context: c, placed };
  }

  /** Draw every note of this chunk into the frame (call after a layout change, a load or an edit). */
  render() {
    this.paint(this.host.frame(), this.host.chunk(), true);
  }

  /** Remove margin ink layers from the main frame and every peek/twin frame. */
  stripAll(frames: Array<HTMLIFrameElement | null | undefined>) {
    const seen = new Set<Document>();
    for (const frame of [this.host.frame(), ...frames]) {
      const doc = frame?.contentDocument;
      if (!doc || seen.has(doc)) continue;
      seen.add(doc);
      doc.getElementById("vm-side")?.remove();
      doc.getElementById("vm-text")?.remove();
      for (const id of ["vm-c-side", "vm-c-side-r", "vm-c-text", "vm-c-pred"]) {
        const canvas = doc.getElementById(id) as HTMLCanvasElement | null;
        if (canvas) canvas.style.display = "none";
      }
    }
    this.placed.clear();
  }

  /**
   * Draw this book's notes into another frame laid out for margin mode (the page beside this one, or a copy of this
   * window used for a page curl), so a turning page brings its own ink with it.
   */
  renderInto(frame: HTMLIFrameElement | null, chunk: { spineIndex: number; textStart: number; textLength: number }) {
    this.paint(frame, chunk, false);
  }

  private paint(frame: HTMLIFrameElement | null, chunk: { spineIndex: number; textStart: number; textLength: number }, main: boolean) {
    let c = this.ctx(frame);
    const doc = frame?.contentDocument;
    if (!c || !this.host.on()) {
      doc?.getElementById("vm-side")?.remove();
      doc?.getElementById("vm-text")?.remove();
      if (main) this.placed.clear();
      return;
    }
    const text = c.root.textContent || "";
    if (main) this.placed.clear();
    // Older notes may extend beyond the fixed sheet. Fit only the page containing those notes into view,
    // without changing stored strokes, their alignment, or the writable sheet. Other pages keep their normal size.
    const positions = new Map<string, Placed | null>();
    const pageOverflow = new Map<string, MarginOverflow>();
    for (const note of this.notes.values()) {
      if (note.deleted || !note.strokes.length || note.spineIndex !== chunk.spineIndex) continue;
      const at = this.place(note, c, text, chunk);
      positions.set(note.id, at);
      if (!at) continue;
      let top = 0, bottom = 0, before = 0, after = 0;
      const sheet = c.geo.sheet;
      const originY = (at.y - c.geo.top) / c.geo.scale;
      for (const stroke of note.strokes) {
        const points = decodeStroke(stroke.p);
        const radius = marginWidth(points, stroke.t) / 2;
        for (const [x, y] of points) {
          const l = sheet.left - (x - radius), r = x + radius - sheet.right;
          const above = -(originY + y - radius), below = originY + y + radius - sheet.height;
          if (l > 0.5) before = Math.max(before, Math.ceil(l + 4));
          if (r > 0.5) after = Math.max(after, Math.ceil(r + 4));
          if (above > 0.5) top = Math.max(top, Math.ceil(above + 4));
          if (below > 0.5) bottom = Math.max(bottom, Math.ceil(below + 4));
        }
      }
      if (before || after || top || bottom) {
        const key = String(at.page);
        const old = pageOverflow.get(key) || { x: 0, y: 0, top: 0, bottom: 0, left: 0, right: 0 };
        const t = Math.max(old.top || 0, top), b = Math.max(old.bottom || 0, bottom);
        const l = Math.max(old.left || 0, before), r = Math.max(old.right || 0, after);
        pageOverflow.set(key, { x: Math.max(l, r), y: Math.max(t, b), top: t, bottom: b, left: l, right: r });
      }
    }
    const visiblePage = Math.max(0, Math.round(c.scroller.scrollLeft / Math.max(1, c.geo.step)));
    const none: MarginOverflow = { x: 0, y: 0 };
    const overflow = pageOverflow.get(String(visiblePage)) || none;
    c.root.dataset.marginPageOverflow = JSON.stringify(Object.fromEntries(pageOverflow));
    const scroller = c.scroller as HTMLElement & { marginPageChanged?: () => void };
    if (scroller.marginPageChanged) scroller.removeEventListener("vellum-margin-page", scroller.marginPageChanged);
    scroller.marginPageChanged = () => {
      const current = frame ? this.ctx(frame) : null;
      if (!current || !frame || !this.host.on()) return;
      const map = JSON.parse(current.root.dataset.marginPageOverflow || "{}") as Record<string, MarginOverflow>;
      const p = Math.max(0, Math.round(current.scroller.scrollLeft / Math.max(1, current.geo.step)));
      const wanted = map[String(p)] || none;
      const now = getMarginOverflow(frame);
      if (wanted.x !== now.x || wanted.y !== now.y || (wanted.top || 0) !== (now.top || 0) || (wanted.bottom || 0) !== (now.bottom || 0) || (wanted.left || 0) !== (now.left || 0) || (wanted.right || 0) !== (now.right || 0)) {
        this.paint(frame, chunk, main);
      }
    };
    if (pageOverflow.size) {
      scroller.addEventListener("vellum-margin-page", scroller.marginPageChanged);
    }
    const beforeOverflow = frame ? getMarginOverflow(frame) : overflow;
    if (frame && (beforeOverflow.x !== overflow.x || beforeOverflow.y !== overflow.y || (beforeOverflow.top || 0) !== (overflow.top || 0) || (beforeOverflow.bottom || 0) !== (overflow.bottom || 0) || (beforeOverflow.left || 0) !== (overflow.left || 0) || (beforeOverflow.right || 0) !== (overflow.right || 0))) {
      const scroll = c.scroller.scrollLeft;
      setMarginOverflow(frame, overflow);
      layoutFrame(frame);
      c.scroller.scrollLeft = scroll;
      this.host.relaid?.(frame);
      const next = this.ctx(frame);
      if (!next) return;
      c = next;
      // The sheet moved and changed scale: locate every note again against the new text layout.
      for (const note of this.notes.values()) {
        if (positions.has(note.id)) positions.set(note.id, this.place(note, c, text, chunk));
      }
    }
    const expanded = overflow.x > 0 || overflow.y > 0;

    const spacer = c.doc.getElementById("vellum-spacer");
    const width = Math.max(spacer ? parseFloat(spacer.style.width) || 0 : c.scroller.scrollWidth, c.geo.step);
    const height = c.geo.height;
    const pages = Math.ceil(width / c.geo.step);
    const read = this.host.night() ? this.host.readColour() : undefined;
    let notes = "";
    for (const note of this.notes.values()) {
      if (note.deleted || !note.strokes.length) continue;
      const at = positions.get(note.id) ?? null;
      if (!at) continue;
      if (main) this.placed.set(note.id, at);
      const left = at.page * c.geo.step;
      notes += `<svg x="${expanded ? left : left + c.geo.left}" y="${expanded ? 0 : c.geo.top}" width="${expanded ? c.geo.step : c.geo.right - c.geo.left}" height="${expanded ? height : c.geo.pageHeight}" overflow="hidden" data-note="${note.id}"><g transform="translate(${(at.x - left - (expanded ? 0 : c.geo.left)).toFixed(1)} ${(at.y - (expanded ? 0 : c.geo.top)).toFixed(1)}) scale(${c.geo.scale.toFixed(4)})">${marginMarkup(note.strokes, read)}</g></svg>`;
    }
    let sideRects = "";
    let textRects = "";
    for (let k = 0; k < pages; k++) {
      const left = k * c.geo.step;
      const clipLeft = expanded ? 0 : c.geo.left;
      const clipRight = expanded ? c.geo.step : c.geo.right;
      const clipTop = expanded ? 0 : c.geo.top;
      const clipHeight = expanded ? height : c.geo.pageHeight;
      sideRects += `<rect x="${left + clipLeft}" y="${clipTop}" width="${c.geo.side - clipLeft}" height="${clipHeight}"/><rect x="${left + c.geo.side + c.geo.column}" y="${clipTop}" width="${clipRight - c.geo.side - c.geo.column}" height="${clipHeight}"/>`;
      textRects += `<rect x="${left + c.geo.side}" y="${clipTop}" width="${c.geo.column}" height="${clipHeight}"/>`;
    }
    const layer = (id: string, rects: string, style: string) => {
      let svg = c.doc.getElementById(id) as SVGSVGElement | null;
      if (!svg) {
        svg = c.doc.createElementNS("http://www.w3.org/2000/svg", "svg");
        svg.id = id;
        svg.setAttribute("class", "vm-layer");
        svg.setAttribute("aria-hidden", "true");
        c.scroller.appendChild(svg);
      }
      svg.setAttribute("width", String(width));
      svg.setAttribute("height", String(height));
      // The layer moves with the text: a page being dragged or turned carries its ink (see the reader's setOffset).
      const moved = flowSwipeTransform(c.root);
      svg.setAttribute("style", `position:absolute;left:0;top:0;width:${width}px;height:${height}px;pointer-events:none;overflow:hidden;z-index:4;${moved ? `transform:${moved};` : ""}${style}`);
      svg.innerHTML = `<defs><clipPath id="${id}-clip" clipPathUnits="userSpaceOnUse">${rects}</clipPath></defs><g clip-path="url(#${id}-clip)">${notes}<path class="vm-live" fill="none" stroke-linecap="round" stroke-linejoin="round"/></g>`;
    };
    layer("vm-side", sideRects, "");
    if (c.geo.left > 1 || c.geo.top > 1) {
      const sideLayer = c.doc.getElementById("vm-side");
      const ns = "http://www.w3.org/2000/svg";
      const outline = c.doc.createElementNS(ns, "g");
      outline.setAttribute("class", "vm-page-outline");
      outline.setAttribute("fill", "none");
      outline.setAttribute("stroke", "currentColor");
      outline.setAttribute("stroke-opacity", "0.16");
      for (let k = 0; k < pages; k++) {
        const rect = c.doc.createElementNS(ns, "rect");
        rect.setAttribute("x", String(k * c.geo.step + c.geo.left));
        rect.setAttribute("y", String(c.geo.top));
        rect.setAttribute("width", String(c.geo.right - c.geo.left));
        rect.setAttribute("height", String(c.geo.pageHeight));
        rect.setAttribute("rx", "3");
        rect.setAttribute("vector-effect", "non-scaling-stroke");
        outline.appendChild(rect);
      }
      sideLayer?.appendChild(outline);
    }
    // Over the words: translucent and blended (multiply on paper, screen on a dark page) so the text reads through.
    layer("vm-text", textRects, `opacity:${OVER_TEXT_OPACITY};mix-blend-mode:${this.host.night() ? "screen" : "multiply"};`);
    if (main) c.doc.documentElement.dataset.marginNotes = String(this.placed.size);
  }

  /** The live stroke: drawn straight onto a low-latency canvas as the pen moves (see LivePen). */
  private drawLive() {
    const live = this.live;
    if (!live || live.eraser) return;
    if (live.pen) return;
    const c = live.c;
    const points = live.points;
    const tool = this.tools.tool === "eraser" ? "pen" : this.tools.tool;
    const d = strokePath(points);
    const width = (marginWidth(points.map(([x, y, p]) => [x / c.geo.scale, y / c.geo.scale, p]), tool) * c.geo.scale).toFixed(2);
    const colour = marginColour({ t: tool, c: this.tools.colour }, this.host.night() ? this.host.readColour() : undefined);
    for (const path of c.doc.querySelectorAll<SVGPathElement>(".vm-live")) {
      path.setAttribute("d", d);
      path.setAttribute("stroke", colour);
      path.setAttribute("stroke-width", width);
      path.setAttribute("opacity", tool === "marker" ? "0.5" : "1");
    }
  }

  private clearLive(doc: Document) {
    for (const path of doc.querySelectorAll<SVGPathElement>(".vm-live")) path.removeAttribute("d");
    this.live?.pen?.clear();
    livePens.get(doc)?.clear();
  }

  /** Should this pointer draw? The Pencil always does in margin mode; a finger or mouse only in Draw mode (never a finger once a Pencil has been used). */
  private draws(event: PointerEvent): boolean {
    if (isIPhone() || !this.host.on()) return false;
    if (event.pointerType === "pen") return true;
    if (!this.tools.draw) return false;
    if (event.pointerType === "touch") return !penSeen();
    return event.pointerType === "mouse" && event.button === 0;
  }

  /** Listen on a freshly loaded chapter's document. Runs before the reader's own handlers (capture phase). */
  attach(doc: Document) {
    if (isIPhone() || this.attached.has(doc)) return;
    this.attached.add(doc);
    let outsidePen: number | null = null;
    onPalmCancel(doc, (ids) => {
      if (this.live && ids.includes(this.live.id)) {
        cancelAnimationFrame(this.live.frame);
        const live = this.live;
        this.clearLive(doc);
        this.live = null;
        live.pen?.clear();
      }
    });
    const stop = (event: Event) => { event.stopImmediatePropagation(); if (event.cancelable) event.preventDefault(); };
    doc.addEventListener("pointerdown", (event) => {
      if (event.isPrimary) outsidePen = null;
      if (event.pointerType === "pen") notePen();
      if (this.live || !this.draws(event) || !event.isPrimary) return;
      stop(event);
      doc.getSelection()?.removeAllRanges();
      // Everything the stroke needs is measured once, here: a pen move does no layout reads.
      const c = this.ctx();
      if (!c) return;
      const vx = event.clientX - c.box.left, vy = event.clientY - c.box.top;
      const erasing = this.tools.tool === "eraser" || (event.pointerType === "pen" && (event.button === 5 || (event.buttons & 32) === 32));
      const previous = getMarginOverflow(c.frame);
      // Legacy ink remains visible and erasable even where it lies outside the fixed sheet.
      const legacyErase = erasing && (previous.x > 0 || previous.y > 0);
      if (!legacyErase && (vx < c.geo.left || vx > c.geo.right || vy < c.geo.top || vy > c.geo.top + c.geo.pageHeight)) {
        // Outside the fixed sheet: consume the drawing gesture and create no ink.
        outsidePen = event.pointerId;
        this.lastStrokeAt = performance.now();
        return;
      }
      const eraser = this.tools.tool === "eraser" || (event.pointerType === "pen" && (event.button === 5 || (event.buttons & 32) === 32));
      const [x, y] = this.content(c, event.clientX, event.clientY);
      const tool = this.tools.tool === "eraser" ? "pen" : this.tools.tool;
      const pen = eraser ? null : livePen(c, { colour: marginColour({ t: tool, c: this.tools.colour }, this.host.night() ? this.host.readColour() : undefined), marker: tool === "marker", night: this.host.night() });
      this.live = { id: event.pointerId, points: [[x, y, event.pressure || 0.5]], eraser, before: new Map(), frame: 0, c, pen };
      try { (event.target as Element).setPointerCapture?.(event.pointerId); } catch { /* synthetic events */ }
      if (eraser) this.erase(x, y);
      else if (pen) pen.start(event.clientX, event.clientY, event.pressure || 0.5, this.liveWidth(this.live.points, tool, c.geo.scale));
      else this.drawLive();
    }, true);
    doc.addEventListener("pointermove", (event) => {
      if (outsidePen === event.pointerId) { stop(event); return; }
      const live = this.live;
      if (!live || event.pointerId !== live.id) return;
      stop(event);
      const c = live.c;
      const events = typeof event.getCoalescedEvents === "function" ? event.getCoalescedEvents() : [];
      const tool = this.tools.tool === "eraser" ? "pen" : this.tools.tool;
      for (const e of events.length ? events : [event]) {
        const cx = Math.min(c.box.left + c.geo.right, Math.max(c.box.left + c.geo.left, e.clientX));
        const cy = Math.min(c.box.top + c.geo.top + c.geo.pageHeight, Math.max(c.box.top + c.geo.top, e.clientY));
        const currentOverflow = getMarginOverflow(c.frame);
        const legacyErase = live.eraser && (currentOverflow.x > 0 || currentOverflow.y > 0 || live.before.size > 0);
        const [x, y] = legacyErase ? this.content(c, e.clientX, e.clientY) : this.content(c, cx, cy);
        const outside = cx !== e.clientX || cy !== e.clientY;
        if (live.eraser && outside && !legacyErase) return;
        live.points.push([x, y, e.pressure || 0.5]);
        if (live.eraser) this.erase(x, y);
        // Straight onto the canvas, in this event: no state, no waiting for a frame.
        else live.pen?.to(cx, cy, this.liveWidth(live.points, tool, c.geo.scale));
      }
      if (live.pen) {
        // Where the pen is about to be (iPadOS predicts a few ms ahead): drawn faintly ahead, replaced on the next move.
        const predicted = typeof event.getPredictedEvents === "function" ? event.getPredictedEvents() : [];
        live.pen.predict(predicted.map((e) => [e.clientX, e.clientY] as [number, number]));
      } else if (!live.eraser && !live.frame) live.frame = requestAnimationFrame(() => { live.frame = 0; this.drawLive(); });
    }, true);
    const up = (event: PointerEvent) => {
      if (outsidePen === event.pointerId) {
        outsidePen = null;
        this.lastStrokeAt = performance.now();
        stop(event);
        return;
      }
      const live = this.live;
      if (!live || event.pointerId !== live.id) return;
      stop(event);
      this.live = null;
      cancelAnimationFrame(live.frame);
      this.lastStrokeAt = performance.now();
      // The kept stroke is drawn into the page (render) and the live one cleared in the same task: no gap, no double.
      if (live.eraser) this.finishErase(live.before);
      else if (event.type === "pointerup") this.addStroke(live.points);
      this.clearLive(doc);
      live.pen?.clear();
    };
    doc.addEventListener("pointerup", up, true);
    doc.addEventListener("pointercancel", up, true);
    // The Pencil (and a drawing finger) must not scroll, select or turn the page.
    const touchy = (event: TouchEvent) => {
      if (!this.host.on()) return;
      const stylus = Array.from(event.changedTouches).some((touch) => (touch as Touch & { touchType?: string }).touchType === "stylus");
      if (stylus || this.live || (this.tools.draw && !penSeen() && event.type === "touchstart")) stop(event);
    };
    for (const type of ["touchstart", "touchmove", "touchend"] as const) doc.addEventListener(type, touchy, { capture: true, passive: false });
    // The click a mouse stroke ends with is not a tap.
    doc.addEventListener("click", (event) => { if (this.host.on() && performance.now() - this.lastStrokeAt < 450) stop(event); }, true);
    for (const type of ["selectstart", "dragstart", "contextmenu"] as const) doc.addEventListener(type, (event) => { if (this.live) stop(event); }, true);
  }

  /** The live stroke's width in px, the same rule the kept stroke uses (so nothing changes when it is kept). */
  private liveWidth(points: InkPoint[], tool: MarginTool, scale: number): number {
    const sample = points.length > 40 ? points.slice(-40) : points;
    return marginWidth(sample.map(([x, y, p]) => [x / scale, y / scale, p] as InkPoint), tool) * scale;
  }

  // ---- edits ----

  private addStroke(px: InkPoint[]) {
    const c = this.ctx();
    if (!c || !px.length) return;
    const chunk = this.host.chunk();
    const page = this.host.page();

    // Scratch-to-erase: a deliberate back-and-forth pen scribble over existing strokes removes them (with Undo).
    const activeTool = this.tools.tool === "eraser" ? "pen" : this.tools.tool;
    if (activeTool === "pen" && px.length >= 6) {
      const scale = c.geo.scale;
      const cand: [number, number][] = px.map(([x, y]) => [x / scale, y / scale]);
      const existing: ExistingStroke[] = [];
      for (const [id, at] of this.placed) {
        if (at.page !== page) continue;
        const n = this.notes.get(id);
        if (!n || n.deleted || !n.strokes.length) continue;
        const ox = at.x / scale;
        const oy = at.y / scale;
        n.strokes.forEach((raw, strokeIndex) => {
          const pts = decodeStroke(raw.p);
          if (!pts.length) return;
          existing.push({ noteId: id, strokeIndex, points: pts.map(([x, y]) => [x + ox, y + oy]) });
        });
      }
      const hits = findScratchOutTargets(cand, existing);
      if (hits.length) {
        const byNote = new Map<string, Set<number>>();
        for (const h of hits) {
          let set = byNote.get(h.noteId);
          if (!set) { set = new Set(); byNote.set(h.noteId, set); }
          set.add(h.strokeIndex);
        }
        const before: Change = new Map();
        const after: Change = new Map();
        for (const [id, indices] of byNote) {
          const n = this.notes.get(id);
          if (!n || n.deleted) continue;
          before.set(id, clone(n));
          const strokes = n.strokes.filter((_, i) => !indices.has(i));
          const updated: MarginInk = { ...n, strokes, deleted: strokes.length ? undefined : true, updatedAt: stamp() };
          this.notes.set(id, updated);
          after.set(id, clone(updated));
        }
        if (before.size) {
          this.open = null;
          this.commit({ before, after });
          return;
        }
      }
    }
    const now = performance.now();
    let note: MarginInk | undefined;
    let origin: Placed | undefined;
    const open = this.open;
    if (open && open.page === page && open.spine === chunk.spineIndex && now - open.at < JOIN_MS) {
      note = this.notes.get(open.id);
      origin = this.placed.get(open.id);
      if (note?.deleted) note = undefined;
    }
    const before: Change = new Map();
    if (!note || !origin) {
      // A new note, anchored to the line beside where the pen came down.
      const [sx, sy] = px[0];
      const vx = sx - c.scroller.scrollLeft + c.box.left;
      const vy = sy - c.scroller.scrollTop + c.box.top;
      let local = this.lineAt(c, vx, vy);
      if (local === null) local = firstOffsetOnPage(c.frame, c.root, page, c.geo.column, c.geo.step - c.geo.column);
      if (local === null) return;
      const text = c.root.textContent || "";
      const stamped = stamp();
      note = { id: marginId(this.host.bookId, chunk.spineIndex), bookId: this.host.bookId, spineIndex: chunk.spineIndex, anchor: { start: chunk.textStart + local, prefix: text.slice(local, local + 24) }, strokes: [], layout: this.host.layout?.() || MARGIN_LAYOUT, createdAt: stamped, updatedAt: stamped };
      this.notes.set(note.id, note);
      origin = this.place(note, c, text) || undefined;
      if (!origin) return;
      before.set(note.id, undefined);
    } else before.set(note.id, clone(note));
    const scale = c.geo.scale;
    const units = simplify(px.map(([x, y, p]) => [(x - origin!.x) / scale, (y - origin!.y) / scale, p] as InkPoint), 0.6);
    const tool = this.tools.tool === "eraser" ? "pen" : this.tools.tool;
    const next: MarginInk = { ...note, strokes: [...note.strokes, { p: encodeStroke(units), t: tool, c: this.tools.colour }], updatedAt: stamp(), deleted: undefined };
    this.notes.set(next.id, next);
    this.open = { id: next.id, page, spine: chunk.spineIndex, at: now };
    this.commit({ before, after: new Map([[next.id, clone(next)]]) });
  }

  private erase(x: number, y: number) {
    const live = this.live;
    const c = this.ctx();
    if (!live || !c) return;
    const page = this.host.page();
    let hit = false;
    for (const [id, at] of this.placed) {
      if (at.page !== page) continue;
      const note = this.notes.get(id);
      if (!note || note.deleted) continue;
      const ux = (x - at.x) / c.geo.scale;
      const uy = (y - at.y) / c.geo.scale;
      const near = strokesNear(note.strokes, ux, uy, ERASE_PX / c.geo.scale);
      if (!near.length) continue;
      if (!live.before.has(id)) live.before.set(id, clone(note));
      const strokes = note.strokes.filter((_, i) => !near.includes(i));
      this.notes.set(id, { ...note, strokes, deleted: strokes.length ? undefined : true, updatedAt: stamp() });
      hit = true;
    }
    if (hit) this.render();
  }

  private finishErase(before: Change) {
    if (!before.size) return;
    const after: Change = new Map();
    for (const id of before.keys()) after.set(id, clone(this.notes.get(id)));
    this.open = null;
    this.commit({ before, after });
  }

  /** Erase every note on the page on screen. Returns how many went. */
  clearPage(): number {
    const notes = this.onPage();
    if (!notes.length) return 0;
    const before: Change = new Map();
    const after: Change = new Map();
    for (const note of notes) {
      before.set(note.id, clone(note));
      const gone = { ...note, strokes: [], deleted: true, updatedAt: stamp() };
      this.notes.set(note.id, gone);
      after.set(note.id, clone(gone));
    }
    this.open = null;
    this.commit({ before, after });
    return notes.length;
  }

  undo() {
    const step = this.undos.pop();
    if (!step) return;
    this.redos.push(step);
    this.restore(step.before);
  }

  redo() {
    const step = this.redos.pop();
    if (!step) return;
    this.undos.push(step);
    this.restore(step.after);
  }

  private restore(change: Change) {
    this.open = null;
    for (const [id, value] of change) {
      const current = this.notes.get(id);
      const next: MarginInk | undefined = value ? { ...clone(value)!, deleted: undefined, updatedAt: stamp() } : current ? { ...current, strokes: [], deleted: true, updatedAt: stamp() } : undefined;
      if (!next) continue;
      this.notes.set(id, next);
      void putMarginInk(next).catch(() => undefined);
    }
    this.render();
    this.host.changed();
  }

  private commit(step: Step) {
    this.undos.push(step);
    if (this.undos.length > 200) this.undos.shift();
    this.redos = [];
    for (const id of step.after.keys()) {
      const note = this.notes.get(id);
      if (note) void putMarginInk(note).catch(() => undefined);
    }
    this.render();
    this.host.changed();
  }
}

/** The text position under a point (WebKit, Blink and Gecko spell it differently). */
function caretAt(doc: Document, x: number, y: number): { node: Node; offset: number } | null {
  const d = doc as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null };
  if (typeof doc.caretRangeFromPoint === "function") {
    const range = doc.caretRangeFromPoint(x, y);
    return range ? { node: range.startContainer, offset: range.startOffset } : null;
  }
  const pos = d.caretPositionFromPoint?.(x, y);
  return pos ? { node: pos.offsetNode, offset: pos.offset } : null;
}

/** For tests and export: a note's strokes as points in units. */
export function notePoints(note: MarginInk): InkPoint[][] {
  return note.strokes.map((stroke) => decodeStroke(stroke.p));
}
