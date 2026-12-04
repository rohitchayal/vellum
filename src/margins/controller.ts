/**
 * Margin mode's ink on the page: catches the Pencil (and, in Draw mode, a finger or the mouse) inside the reading
 * frame, keeps the book's margin notes, and draws them into two SVG layers inside the frame's scroller so they page
 * with the text: one clipped to the margins (full strength) and one clipped to the text column (translucent and
 * blended, so the words read through). Fingers keep turning pages and selecting text unless Draw is on.
 */
import { encodeStroke, simplify, strokePath, type InkPoint } from "../../shared/ink";
import { MARGIN_LAYOUT, OVER_TEXT_OPACITY, findAnchor, marginId, marginMarkup, marginWidth, marginColour, strokesNear, type MarginColour, type MarginInk, type MarginTool } from "../../shared/margins";
import { decodeStroke } from "../../shared/ink";
import { marginLayout, offsetsOf, rangeFromOffsets, firstOffsetOnPage } from "../reader/engine";
import { notePen, penSeen } from "../ink/Ink";
import { putMarginInk, stamp } from "../storage/db";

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
};

type Placed = { x: number; y: number; page: number };
type Change = Map<string, MarginInk | undefined>;
type Step = { before: Change; after: Change };

const JOIN_MS = 2600;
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
  private live: { id: number; points: InkPoint[]; eraser: boolean; before: Change; frame: number } | null = null;
  private lastStrokeAt = -1e9;
  private attached = new WeakSet<Document>();

  constructor(private host: MarginHost) {}

  get canUndo() { return this.undos.length > 0; }
  get canRedo() { return this.redos.length > 0; }

  /** Notes in a chapter (for the toolbar's count and the hint when margin mode is off). */
  countIn(spineIndex: number): number {
    let n = 0;
    for (const note of this.notes.values()) if (note.spineIndex === spineIndex && !note.deleted && note.strokes.length) n++;
    return n;
  }

  /** Notes laid out on the page on screen now. */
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

  private ctx() {
    const frame = this.host.frame();
    const doc = frame?.contentDocument;
    const root = doc?.getElementById("flow");
    const scroller = doc?.getElementById("scroller");
    const geo = frame ? marginLayout(frame) : null;
    if (!frame || !doc || !root || !scroller || !geo) return null;
    const box = scroller.getBoundingClientRect();
    return { frame, doc, root, scroller, geo, box };
  }

  /** Frame (viewport) point to scroller content point. */
  private content(c: NonNullable<ReturnType<MarginInkController["ctx"]>>, x: number, y: number): [number, number] {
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
  private lineAt(c: NonNullable<ReturnType<MarginInkController["ctx"]>>, x: number, y: number): number | null {
    const { doc, root, geo } = c;
    const cx = Math.min(Math.max(x, geo.side + 6), geo.side + geo.column - 6);
    const width = doc.documentElement.clientWidth;
    for (let k = 0; k < 24; k++) {
      const dy = k === 0 ? 0 : (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 6;
      const py = y + dy;
      if (py < 0 || py > geo.height) continue;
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
  private place(note: MarginInk, c: NonNullable<ReturnType<MarginInkController["ctx"]>>, text: string): Placed | null {
    const chunk = this.host.chunk();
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

  /** Draw every note of this chunk into the frame (call after a layout change, a load or an edit). */
  render() {
    const c = this.ctx();
    const frame = this.host.frame();
    const doc = frame?.contentDocument;
    if (!c || !this.host.on()) {
      doc?.getElementById("vm-side")?.remove();
      doc?.getElementById("vm-text")?.remove();
      this.placed.clear();
      return;
    }
    const text = c.root.textContent || "";
    this.placed.clear();
    const width = Math.max(c.scroller.scrollWidth, c.geo.step);
    const height = c.geo.height;
    const pages = Math.ceil(width / c.geo.step);
    const read = this.host.night() ? this.host.readColour() : undefined;
    let notes = "";
    for (const note of this.notes.values()) {
      if (note.deleted || !note.strokes.length) continue;
      const at = this.place(note, c, text);
      if (!at) continue;
      this.placed.set(note.id, at);
      const left = at.page * c.geo.step;
      notes += `<svg x="${left}" y="0" width="${c.geo.step}" height="${height}" overflow="hidden" data-note="${note.id}"><g transform="translate(${(at.x - left).toFixed(1)} ${at.y.toFixed(1)}) scale(${c.geo.scale.toFixed(4)})">${marginMarkup(note.strokes, read)}</g></svg>`;
    }
    let sideRects = "";
    let textRects = "";
    for (let k = 0; k < pages; k++) {
      const left = k * c.geo.step;
      sideRects += `<rect x="${left}" y="0" width="${c.geo.side}" height="${height}"/><rect x="${left + c.geo.side + c.geo.column}" y="0" width="${c.geo.step - c.geo.side - c.geo.column}" height="${height}"/>`;
      textRects += `<rect x="${left + c.geo.side}" y="0" width="${c.geo.column}" height="${height}"/>`;
    }
    const layer = (id: string, rects: string, style: string) => {
      let svg = c.doc.getElementById(id) as SVGSVGElement | null;
      if (!svg) {
        svg = c.doc.createElementNS("http://www.w3.org/2000/svg", "svg");
        svg.id = id;
        svg.setAttribute("aria-hidden", "true");
        c.scroller.appendChild(svg);
      }
      svg.setAttribute("width", String(width));
      svg.setAttribute("height", String(height));
      svg.setAttribute("style", `position:absolute;left:0;top:0;width:${width}px;height:${height}px;pointer-events:none;overflow:hidden;z-index:4;${style}`);
      svg.innerHTML = `<defs><clipPath id="${id}-clip" clipPathUnits="userSpaceOnUse">${rects}</clipPath></defs><g clip-path="url(#${id}-clip)">${notes}<path class="vm-live" fill="none" stroke-linecap="round" stroke-linejoin="round"/></g>`;
    };
    layer("vm-side", sideRects, "");
    // Over the words: translucent and blended (multiply on paper, screen on a dark page) so the text reads through.
    layer("vm-text", textRects, `opacity:${OVER_TEXT_OPACITY};mix-blend-mode:${this.host.night() ? "screen" : "multiply"};`);
    c.doc.documentElement.dataset.marginNotes = String(this.placed.size);
  }

  private drawLive() {
    const c = this.ctx();
    const live = this.live;
    if (!c || !live || live.eraser) return;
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
  }

  /** Should this pointer draw? The Pencil always does in margin mode; a finger or mouse only in Draw mode (never a finger once a Pencil has been used). */
  private draws(event: PointerEvent): boolean {
    if (!this.host.on()) return false;
    if (event.pointerType === "pen") return true;
    if (!this.tools.draw) return false;
    if (event.pointerType === "touch") return !penSeen();
    return event.pointerType === "mouse" && event.button === 0;
  }

  /** Listen on a freshly loaded chapter's document. Runs before the reader's own handlers (capture phase). */
  attach(doc: Document) {
    if (this.attached.has(doc)) return;
    this.attached.add(doc);
    const stop = (event: Event) => { event.stopImmediatePropagation(); if (event.cancelable) event.preventDefault(); };
    doc.addEventListener("pointerdown", (event) => {
      if (event.pointerType === "pen") notePen();
      if (this.live || !this.draws(event) || !event.isPrimary) return;
      stop(event);
      doc.getSelection()?.removeAllRanges();
      const c = this.ctx();
      if (!c) return;
      const eraser = this.tools.tool === "eraser" || (event.pointerType === "pen" && (event.button === 5 || (event.buttons & 32) === 32));
      const [x, y] = this.content(c, event.clientX, event.clientY);
      this.live = { id: event.pointerId, points: [[x, y, event.pressure || 0.5]], eraser, before: new Map(), frame: 0 };
      try { (event.target as Element).setPointerCapture?.(event.pointerId); } catch { /* synthetic events */ }
      if (eraser) this.erase(x, y);
      else this.drawLive();
    }, true);
    doc.addEventListener("pointermove", (event) => {
      const live = this.live;
      if (!live || event.pointerId !== live.id) return;
      stop(event);
      const c = this.ctx();
      if (!c) return;
      const events = typeof event.getCoalescedEvents === "function" ? event.getCoalescedEvents() : [];
      for (const e of events.length ? events : [event]) {
        const [x, y] = this.content(c, e.clientX, e.clientY);
        live.points.push([x, y, e.pressure || 0.5]);
        if (live.eraser) this.erase(x, y);
      }
      if (!live.eraser && !live.frame) live.frame = requestAnimationFrame(() => { live.frame = 0; this.drawLive(); });
    }, true);
    const up = (event: PointerEvent) => {
      const live = this.live;
      if (!live || event.pointerId !== live.id) return;
      stop(event);
      this.live = null;
      cancelAnimationFrame(live.frame);
      this.lastStrokeAt = performance.now();
      this.clearLive(doc);
      if (live.eraser) this.finishErase(live.before);
      else if (event.type === "pointerup") this.addStroke(live.points);
    };
    doc.addEventListener("pointerup", up, true);
    doc.addEventListener("pointercancel", up, true);
    // The Pencil (and a drawing finger) must not scroll, select or turn the page.
    const touchy = (event: TouchEvent) => {
      if (!this.host.on()) return;
      const touch = event.touches[0] || event.changedTouches[0];
      const stylus = (touch as Touch & { touchType?: string })?.touchType === "stylus";
      if (stylus || this.live || (this.tools.draw && !penSeen() && event.type === "touchstart")) stop(event);
    };
    for (const type of ["touchstart", "touchmove", "touchend"] as const) doc.addEventListener(type, touchy, { capture: true, passive: false });
    // The click a mouse stroke ends with is not a tap.
    doc.addEventListener("click", (event) => { if (this.host.on() && performance.now() - this.lastStrokeAt < 450) stop(event); }, true);
    for (const type of ["selectstart", "dragstart", "contextmenu"] as const) doc.addEventListener(type, (event) => { if (this.live) stop(event); }, true);
  }

  // ---- edits ----

  private addStroke(px: InkPoint[]) {
    const c = this.ctx();
    if (!c || !px.length) return;
    const chunk = this.host.chunk();
    const page = this.host.page();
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
      note = { id: marginId(this.host.bookId, chunk.spineIndex), bookId: this.host.bookId, spineIndex: chunk.spineIndex, anchor: { start: chunk.textStart + local, prefix: text.slice(local, local + 24) }, strokes: [], layout: MARGIN_LAYOUT, createdAt: stamped, updatedAt: stamped };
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
