import { pageCount, pageForOffset } from "../../shared/pages";

export const COLUMN_GAP = 28;

export type ThemeName = "light" | "sepia" | "dark";

const THEMES: Record<ThemeName, { bg: string; fg: string; muted: string }> = {
  light: { bg: "#f7f5f0", fg: "#221f1b", muted: "#746c63" },
  sepia: { bg: "#f3e4cc", fg: "#3e2d20", muted: "#8a7056" },
  dark: { bg: "#141311", fg: "#e8e2d6", muted: "#9c9488" },
};

export function readerDocument(body: string, theme: ThemeName, fontPx: number, dropCap = true): string {
  const colors = THEMES[theme];
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    @font-face{font-family:Newsreader;src:url(/fonts/newsreader.woff2) format("woff2");font-weight:200 800;font-display:swap;}
    html,body{margin:0;height:100%;background:${colors.bg};color:${colors.fg};}
    #scroller{height:100%;overflow:hidden;}
    #flow{height:100%;box-sizing:border-box;padding:8px 4px 12px;font-family:Newsreader,Georgia,serif;font-size:${fontPx}px;line-height:1.55;font-weight:450;}
    p{margin:0 0 .9em;}
    h1,h2,h3{font-weight:560;line-height:1.2;margin:.2em 0 .6em;}
    img,svg{max-width:100%;height:auto;}
    blockquote{margin:0 0 .9em;padding-left:1em;}
    a{color:inherit;}
    ${dropCap ? "#flow p:first-of-type::first-letter{float:left;font-size:3.05em;line-height:.78;padding:.06em .08em 0 0;font-weight:560;}" : ""}
    ::highlight(vellum){background:rgba(214,168,52,.34);color:inherit;}
    ::highlight(vellum-flash){background:rgba(196,128,40,.62);color:inherit;}
    figure{margin:0 0 .9em;} figcaption{font-size:.8em;opacity:.7;}
    .byline{font-size:.78em;letter-spacing:.04em;opacity:.7;margin:-.2em 0 1.4em;}
  </style></head><body><div id="scroller"><div id="flow">${body}</div></div></body></html>`;
}

/** Narrowest comfortable column for a two-page spread, and the widest single column (reading measure). */
export const SPREAD_MIN_COLUMN = 400;
export const MAX_MEASURE = 680;
export const SPREAD_GAP = 64;

/**
 * Lay the chapter out in columns. A "page" is what one screen shows: one column, or a
 * two-column spread when the frame is landscape and wide enough (iPad mini landscape,
 * desktop). A single column wider than MAX_MEASURE is centred to keep lines readable.
 * Returned `column` is the width of one screen, so page n starts at n * (column + gap).
 */
export function layoutFrame(frame: HTMLIFrameElement): { pages: number; column: number; gap: number; spread: boolean } {
  const doc = frame.contentDocument;
  if (!doc) return { pages: 1, column: 1, gap: COLUMN_GAP, spread: false };
  const scroller = doc.getElementById("scroller");
  const flow = doc.getElementById("flow");
  if (!scroller || !flow) return { pages: 1, column: 1, gap: COLUMN_GAP, spread: false };
  const top = frame.ownerDocument.defaultView;
  const landscape = top ? top.innerWidth > top.innerHeight : false;
  const width = scroller.clientWidth;
  // The flow's own side padding (4px) is part of every column's content box.
  flow.style.paddingLeft = "";
  flow.style.paddingRight = "";
  const style = doc.defaultView?.getComputedStyle(flow);
  const baseSides = style ? (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0) : 0;
  const spread = landscape && width - baseSides >= 2 * SPREAD_MIN_COLUMN + SPREAD_GAP;
  const gap = spread ? SPREAD_GAP : COLUMN_GAP;
  let sides = baseSides;
  if (!spread && width - baseSides > MAX_MEASURE) {
    const extra = Math.floor((width - baseSides - MAX_MEASURE) / 2);
    const pad = (parseFloat(style?.paddingLeft || "0") || 0) + extra;
    flow.style.paddingLeft = `${pad}px`;
    flow.style.paddingRight = `${pad}px`;
    sides = pad * 2;
  }
  // The column is the flow's content box. Using the scroller's full width made
  // every page turn overshoot by the flow's side padding (visible by page 4–5).
  const screen = Math.max(1, width - sides);
  const perScreen = spread ? 2 : 1;
  const column = spread ? Math.max(1, Math.floor((screen - gap) / 2)) : screen;
  const step = column + gap;
  const height = Math.max(1, scroller.clientHeight);
  flow.style.height = `${height}px`;
  flow.style.columnWidth = `${column}px`;
  flow.style.columnGap = `${gap}px`;
  flow.style.columnFill = "auto";
  flow.dataset.spread = spread ? "2" : "1";
  const columns = pageCount(flow.scrollWidth - (sides - baseSides), column, gap);
  const pages = Math.max(1, Math.ceil(columns / perScreen));
  // WebKit can report a scrollWidth that stops short of the last column's start,
  // which clamps scrollLeft and leaves the last page half-turned. A spacer makes
  // every page start reachable.
  let spacer = doc.getElementById("vellum-spacer");
  if (!spacer) {
    spacer = doc.createElement("div");
    spacer.id = "vellum-spacer";
    spacer.setAttribute("aria-hidden", "true");
    spacer.style.cssText = "position:absolute;top:0;left:0;height:1px;pointer-events:none;visibility:hidden;";
    scroller.style.position = "relative";
    scroller.appendChild(spacer);
  }
  spacer.style.width = `${pages * perScreen * step}px`;
  return { pages, column: perScreen * step - gap, gap, spread };
}

export function showPage(frame: HTMLIFrameElement, page: number, column: number, gap: number): void {
  const scroller = frame.contentDocument?.getElementById("scroller");
  if (!scroller) return;
  scroller.scrollLeft = Math.max(0, page) * (column + gap);
}

export function pageFromOffset(offset: number, chars: number, pages: number): number {
  return pageForOffset(offset, chars, pages);
}

export function offsetFromPage(page: number, chars: number, pages: number): number {
  if (pages <= 1 || chars <= 0) return 0;
  return Math.min(chars, Math.round((page / pages) * chars));
}

export function offsetsOf(root: HTMLElement, range: Range): { start: number; end: number } {
  const before = range.cloneRange();
  before.selectNodeContents(root);
  before.setEnd(range.startContainer, range.startOffset);
  const start = before.toString().length;
  return { start, end: start + range.toString().length };
}

export function rangeFromOffsets(root: HTMLElement, start: number, end: number): Range | null {
  const doc = root.ownerDocument;
  if (!doc) return null;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let seen = 0;
  let startNode: Text | null = null;
  let startOffset = 0;
  let endNode: Text | null = null;
  let endOffset = 0;
  let current = walker.nextNode();
  while (current) {
    const text = current as Text;
    const next = seen + text.data.length;
    if (!startNode && start <= next) {
      startNode = text;
      startOffset = Math.max(0, start - seen);
    }
    if (end <= next) {
      endNode = text;
      endOffset = Math.max(0, end - seen);
      break;
    }
    seen = next;
    current = walker.nextNode();
  }
  if (!startNode || !endNode) return null;
  const range = doc.createRange();
  range.setStart(startNode, Math.min(startOffset, startNode.data.length));
  range.setEnd(endNode, Math.min(endOffset, endNode.data.length));
  return range;
}

export function paintHighlights(frame: HTMLIFrameElement, ranges: Range[]): void {
  const doc = frame.contentDocument;
  const view = doc?.defaultView as (Window & { Highlight?: typeof Highlight; CSS?: { highlights: { set: (name: string, value: Highlight) => void } } }) | null;
  if (!doc || !view?.Highlight || !view.CSS?.highlights) return;
  view.CSS.highlights.set("vellum", new view.Highlight(...ranges));
}

export function surrounding(root: HTMLElement, start: number, end: number): string {
  const text = root.innerText.replace(/\s+/g, " ").trim();
  const from = Math.max(0, start - 280);
  const to = Math.min(text.length, end + 280);
  return text.slice(from, to);
}

export function paintFlash(frame: HTMLIFrameElement, range: Range | null): void {
  const doc = frame.contentDocument;
  const view = doc?.defaultView as (Window & { Highlight?: typeof Highlight; CSS?: { highlights: { set: (name: string, value: Highlight) => void; delete: (name: string) => void } } }) | null;
  if (!doc || !view?.Highlight || !view.CSS?.highlights) return;
  if (range) view.CSS.highlights.set("vellum-flash", new view.Highlight(range));
  else view.CSS.highlights.delete("vellum-flash");
}

/** The column (page) that holds the start of a range. */
export function pageOfRange(frame: HTMLIFrameElement, range: Range, column: number, gap: number, pages: number): number {
  const scroller = frame.contentDocument?.getElementById("scroller");
  const rect = firstRect(range);
  if (!scroller || !rect) return 0;
  // The middle of the first line box: WebKit can report a fragment's left edge a few pixels into the previous column.
  const x = rect.left + rect.width / 2 + scroller.scrollLeft;
  return Math.min(Math.max(0, pages - 1), Math.max(0, Math.floor(x / (column + gap))));
}

/** Text of a chunk of chapter HTML exactly as the reader's text nodes will hold it. */
export function textOfHtml(html: string): string {
  const doc = new DOMParser().parseFromString(`<!doctype html><html><body><div id="flow">${html}</div></body></html>`, "text/html");
  return doc.getElementById("flow")?.textContent || "";
}

export function firstRect(range: Range): DOMRect | null {
  const rects = [...range.getClientRects()].filter((rect) => rect.width > 1 && rect.height > 0);
  return rects[0] || range.getBoundingClientRect() || null;
}
