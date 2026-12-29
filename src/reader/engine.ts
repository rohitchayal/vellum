import { pageCount, pageForOffset } from "../../shared/pages";
import { FONTS, MARGINS, fontFaces, frameCss, type ReadingPrefs } from "./prefs";
import { fixedMarginGeometry, portraitMarginPage, type MarginOverflow, type PortraitMarginPage } from "../../shared/margins";

export const COLUMN_GAP = 28;

export type { ThemeName } from "./prefs";

/**
 * The reading frame's document. Appearance lives in `<style id="vellum-prefs">` so a
 * setting change swaps that one stylesheet in place (no reload, the DOM and its
 * highlight ranges stay), then the pages are re-measured.
 */
export function readerDocument(body: string, prefs: ReadingPrefs, dropCap = true, lang = "en", scroll = false, slide = false): string {
  return `<!doctype html><html lang="${lang.replace(/[^A-Za-z-]/g, "") || "en"}"><head><meta charset="utf-8"><style>
    ${fontFaces()}
    html,body{margin:0;height:100%;}
    #scroller{height:100%;overflow:hidden;}
    #flow{height:100%;box-sizing:border-box;padding-top:8px;padding-bottom:12px;overflow-wrap:break-word;}
    p{margin:0 0 .9em;}
    html,body,#flow{-webkit-touch-callout:none;}
    h1,h2,h3{font-weight:560;line-height:1.2;margin:.2em 0 .6em;text-align:start;hyphens:manual;-webkit-hyphens:manual;}
    img,svg{max-width:100%;height:auto;}
    blockquote{margin:0 0 .9em;padding-left:1em;}
    a{color:inherit;-webkit-touch-callout:none;}
    /* Publisher chapter openings split into their parts (see tidy.ts markHeadingParts). */
    .vhead{font-size:1em;font-weight:inherit;line-height:1.2;margin:.6em 0 1.8em;}
    .vpart{display:block;}
    .vpart-kicker{font-size:.8em;font-weight:450;text-transform:uppercase;letter-spacing:.06em;line-height:1.3;margin:0 0 .35em;}
    .vpart-link{font-size:.8em;font-weight:400;line-height:1.3;margin:0 0 1.4em;opacity:.8;}
    .vpart-link a{text-decoration:underline;text-underline-offset:2px;}
    .vpart-title{font-size:2.05em;font-weight:450;line-height:1.12;margin:.1em 0 .6em;}
    .vpart-sub{font-size:.8em;font-weight:450;text-transform:uppercase;letter-spacing:.05em;line-height:1.3;margin:.2em 0 .8em;}
    h2.vsub,h3.vsub,h4.vsub{font-size:.85em;font-weight:450;text-transform:uppercase;letter-spacing:.05em;margin:1.2em 0 1.2em;}
    img,svg,video,iframe,table,pre{max-width:100%;height:auto;} pre,code{white-space:pre-wrap;overflow-wrap:anywhere;overflow-x:auto;}
    table{display:block;overflow-x:auto;}
    ${scroll
      // Articles: vertical scroll only. Clip horizontal overflow (do not change the page margins).
      ? "html,body{overflow-x:clip;overscroll-behavior-x:none;} #scroller{overflow-x:clip;overflow-y:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;overscroll-behavior-x:none;touch-action:pan-y;} #flow{height:auto;padding-bottom:40vh;max-width:100%;box-sizing:border-box;overflow-wrap:anywhere;}"
      // Books: the browser pans nothing (no vertical scroll, no iOS rubber-band, no pan that would cancel the swipe);
      // the page moves only with our own swipe. Long press, selection handles and taps are not pans, so they still work.
      : `html,body{overflow:hidden;overscroll-behavior:none;touch-action:${slide ? "none" : "pan-x"};} #scroller{overflow:hidden;overscroll-behavior:none;touch-action:${slide ? "none" : "pan-x"};} #flow{overscroll-behavior:none;} html,body,#scroller{-webkit-overflow-scrolling:auto;}`}
    ${dropCap ? "#flow p.dropcap::first-letter{float:left;font-size:3.05em;line-height:.78;padding:.06em .08em 0 0;font-weight:560;}" : ""}
    /* Smart layout: see tidy.ts. */
    .vblank{margin:0 !important;padding:0 !important;height:0;min-height:0;overflow:hidden;border:0;}
    .vtoc,blockquote.vtoc,ul.vtoc,ol.vtoc,li.vtoc{margin-left:0 !important;margin-right:0 !important;padding-left:0 !important;padding-right:0 !important;text-indent:0 !important;list-style:none;text-align:start;}
    .vtoc{margin-bottom:.55em !important;}
    ul,ol{margin:0 0 .9em;padding-left:1.4em;} li{margin:0 0 .3em;}
    p,li,blockquote,dd,dt,div{text-indent:0;}
    .vcenter{text-align:center !important;} .vtitle{text-align:center !important;font-size:1.25em;font-weight:560;margin:.5em 0 .6em !important;}
    img,svg,figure,table,tr,pre{break-inside:avoid;page-break-inside:avoid;-webkit-column-break-inside:avoid;}
    h1,h2,h3,h4{break-after:avoid;page-break-after:avoid;-webkit-column-break-after:avoid;}
    img,svg{max-height:calc(100vh - 40px);object-fit:contain;}
    img.vfig,svg.vfig{display:block;margin:0 auto .9em;width:auto;max-width:100%;}
    svg.vfig{width:100%;height:calc(100vh - 40px);}
    /* Margin Mode uses this device's portrait layout; large figures scale with that whole sheet. */
    #flow[data-margin="1"] img,#flow[data-margin="1"] svg,#flow[data-margin="1"].vsolo img.vfig{max-height:var(--margin-figure-h,calc(100vh - 40px));}
    #flow[data-margin="1"] svg.vfig{height:var(--margin-figure-h,calc(100vh - 40px));}
    /* Margin Mode ink layers span every page of the chapter: never capped to one page like book pictures. */
    svg.vm-layer,svg.vm-layer svg{max-width:none!important;max-height:none!important;}
    /* Ink layers are only for margin layout. If a layer is left behind, it still cannot show. */
    #flow:not([data-margin="1"]) ~ svg.vm-layer{display:none!important;}
    #flow.vsolo img.vfig{max-height:calc(100vh - 40px);}
    figure{margin:0 0 .9em;} figcaption{font-size:.8em;opacity:.7;}
    /* Figures can be drawn on (tap); one that carries ink has a faint gold outline. */
    img[data-fig]{cursor:zoom-in;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;}
    img[data-inked]{outline:1.5px solid rgba(192,138,46,.42);outline-offset:4px;border-radius:2px;}
    .byline{font-size:.78em;letter-spacing:.04em;opacity:.7;margin:-.2em 0 1.4em;}
  </style><script>
    /* From the first paint, before the reader attaches its own handlers: a link in a book never navigates this frame. */
    addEventListener("click",function(e){var n=e.target;while(n&&n.nodeType===1){var t=n.localName;if((t==="a"||t==="area")&&(n.hasAttribute("href")||n.hasAttribute("xlink:href"))){e.preventDefault();return;}n=n.parentNode;}},true);
    addEventListener("submit",function(e){e.preventDefault();},true);
  </script><style id="vellum-prefs">${frameCss(prefs)}</style></head><body><div id="scroller"><div id="flow" data-measure="${MARGINS[prefs.margins].measure}"${scroll ? ' data-scroll="1"' : ""}${prefs.margin && !scroll ? ' data-margin="1"' : ""}>${body}</div></div></body></html>`;
}

/** Swap the frame's appearance in place. Returns true when line breaks may have changed. */
export function applyPrefs(frame: HTMLIFrameElement, prefs: ReadingPrefs): void {
  const doc = frame.contentDocument;
  const style = doc?.getElementById("vellum-prefs");
  const flow = doc?.getElementById("flow");
  if (!style || !flow) return;
  style.textContent = frameCss(prefs);
  flow.dataset.measure = String(MARGINS[prefs.margins].measure);
  if (prefs.margin && flow.dataset.scroll !== "1") flow.dataset.margin = "1";
  else delete flow.dataset.margin;
}

/** Wait until the frame's fonts for the current text are loaded (bounded), so measuring is final. */

/**
 * Load HTML into an iframe and wait for it to become ready for layout without ever stalling forever.
 * Attaches onload BEFORE setting srcdoc (avoiding the sync-load race), and falls back after timeoutMs
 * if a slow/broken external subresource delays iframe.onload while #flow is already in the DOM.
 */
export function loadFrameDocument(
  frame: HTMLIFrameElement,
  html: string,
  options: { timeoutMs?: number; isStale?: () => boolean } = {},
): Promise<"load" | "timeout" | "stale"> {
  const timeoutMs = options.timeoutMs ?? 2500;
  const isStale = options.isStale ?? (() => false);
  return new Promise((resolve) => {
    let settled = false;
    let poll = 0;
    const finish = (reason: "load" | "timeout" | "stale") => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      window.clearInterval(poll);
      if (frame.onload === onLoad) frame.onload = null;
      resolve(reason);
    };
    const onLoad = () => finish(isStale() ? "stale" : "load");
    // Attach listener BEFORE assigning srcdoc so a fast/synchronous load is never missed.
    frame.onload = onLoad;
    const timer = window.setTimeout(() => finish(isStale() ? "stale" : "timeout"), timeoutMs);
    // Also check periodically for staleness or a ready #flow if onload was dropped (e.g. iOS PWA resume).
    poll = window.setInterval(() => {
      if (isStale()) { finish("stale"); return; }
      const doc = frame.contentDocument;
      if (doc && doc.readyState === "complete" && doc.getElementById("flow")) finish("load");
    }, 120);
    frame.srcdoc = html;
  });
}

export async function fontsSettled(frame: HTMLIFrameElement, prefs: ReadingPrefs, timeout = 2500): Promise<void> {
  const doc = frame.contentDocument;
  const fonts = (doc as Document & { fonts?: FontFaceSet } | null)?.fonts;
  if (!fonts) return;
  const font = FONTS[prefs.font];
  const size = `${prefs.fontSize}px "${font.family}"`;
  const wanted = Promise.all([fonts.load(size), fonts.load(`italic ${size}`).catch(() => [])]).then(() => fonts.ready);
  await Promise.race([wanted.catch(() => undefined), new Promise((resolve) => setTimeout(resolve, timeout))]);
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
  // Measuring resets the side padding for a moment; a scrolling column would be clamped to the
  // shorter height in between, so its scroll position is put back afterwards.
  const keepTop = scroller.scrollTop;
  const landscape = top ? top.innerWidth > top.innerHeight : false;
  const width = scroller.clientWidth;
  // The flow's own side padding (4px) is part of every column's content box.
  flow.style.paddingLeft = "";
  flow.style.paddingRight = "";
  const style = doc.defaultView?.getComputedStyle(flow);
  const baseSides = style ? (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0) : 0;
  // A spread needs columns of about 20 em: big type on iPad mini landscape goes back to one page.
  const fontPx = style ? parseFloat(style.fontSize) || 20 : 20;
  const minColumn = Math.max(SPREAD_MIN_COLUMN, fontPx * 20);
  const measure = Number(flow.dataset.measure) || MAX_MEASURE;
  if (flow.dataset.margin !== "1" || flow.dataset.scroll === "1") clearMarginScale(flow);
  if (flow.dataset.scroll === "1") {
    const measured = layoutScroll(scroller, flow, style, baseSides, measure);
    scroller.scrollTop = keepTop;
    scroller.dataset.appTop = String(scroller.scrollTop); // the app's own scroll, not the reader's
    return measured;
  }
  if (flow.dataset.margin === "1") return layoutMargin(frame, doc, scroller, flow, width, baseSides);
  flow.style.removeProperty("--mu");
  flow.style.removeProperty("--margin-figure-h");
  flow.style.removeProperty("margin-top");
  const spread = landscape && width - baseSides >= 2 * minColumn + SPREAD_GAP;
  let sides = baseSides;
  if (!spread && width - baseSides > measure) {
    const extra = Math.floor((width - baseSides - measure) / 2);
    const pad = (parseFloat(style?.paddingLeft || "0") || 0) + extra;
    flow.style.paddingLeft = `${pad}px`;
    flow.style.paddingRight = `${pad}px`;
    sides = pad * 2;
  }
  // The column is the flow's content box. Using the scroller's full width made
  // every page turn overshoot by the flow's side padding (visible by page 4–5).
  const screen = Math.max(1, width - sides);
  // A single column centred by wide side padding needs the same separation as Margin Mode:
  // the gap is both side paddings, so adjacent pages stay off screen and each turn is one screen.
  // Preserve the default gap whenever the existing padding is no wider than it (phones, narrow frames).
  const gap = spread ? SPREAD_GAP : Math.max(COLUMN_GAP, sides);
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

/**
 * Margin mode: this device's portrait sheet, scaled and centred in the screen.
 */
export function getMarginOverflow(frame: HTMLIFrameElement): MarginOverflow {
  const flow = frame.contentDocument?.getElementById("flow");
  const [x, y, top, bottom, left, right] = (flow?.dataset.marginOverflow || "0,0").split(",").map(Number);
  const out: MarginOverflow = { x: x || 0, y: y || 0 };
  if (top !== undefined) { out.top = top || 0; out.bottom = bottom || 0; }
  if (left !== undefined) { out.left = left || 0; out.right = right || 0; }
  return out;
}

export function setMarginOverflow(frame: HTMLIFrameElement, overflow: MarginOverflow): void {
  const flow = frame.contentDocument?.getElementById("flow");
  if (flow) flow.dataset.marginOverflow = [
    overflow.x, overflow.y, overflow.top ?? overflow.y, overflow.bottom ?? overflow.y,
    overflow.left ?? overflow.x, overflow.right ?? overflow.x,
  ].join(",");
}

const portraitMeasurements = new Map<string, string>();

/**
 * This device's portrait reading area, even when the reader first opens in landscape.
 * The screen size is independent of Split View; reduced windows scale this same sheet.
 */
function marginPortraitPage(frame: HTMLIFrameElement): PortraitMarginPage {
  const doc = frame.contentDocument!;
  const scroller = doc.getElementById("scroller")!;
  const width = Math.max(1, scroller.clientWidth), height = Math.max(1, scroller.clientHeight);
  const win = frame.ownerDocument?.defaultView;
  const sw = win?.screen?.width || 0, sh = win?.screen?.height || 0;
  const fallback = () => {
    const w = win && win.innerWidth > 0 ? win.innerWidth : width;
    const h = win && win.innerHeight > 0 ? win.innerHeight : height;
    if (w <= h) return portraitMarginPage(width, height);
    const chrome = Math.max(0, h - height);
    return portraitMarginPage(h, Math.max(1, w - chrome));
  };
  if (!win || !sw || !sh) return fallback();
  const short = Math.min(sw, sh), long = Math.max(sw, sh);
  const winW = win.innerWidth, winH = win.innerHeight;
  if (winW > long + 2 || winH > long + 2) return fallback();
  const landscape = winW > winH;
  const reader = frame.closest?.(".reader") as HTMLElement | null;
  const fullWidth = Math.abs(winW - (landscape ? long : short)) <= 2;
  const frameFullWidth = Math.abs(width - winW) <= 2;
  const standalone = Boolean((win.navigator as Navigator & { standalone?: boolean })?.standalone) ||
    Boolean(win.matchMedia?.("(display-mode: standalone)").matches);
  const key = "vellum:margin-portrait:" + short + "x" + long + ":" + (standalone ? "app" : "browser");

  // A full portrait window is the reference: keep the deployed layout exactly.
  if (!landscape && fullWidth && frameFullWidth) {
    if (reader && scroller.clientWidth > 0 && scroller.clientHeight > 0) {
      const value = width + "," + height;
      if (portraitMeasurements.get(key) !== value) {
        portraitMeasurements.set(key, value);
        try { win.localStorage.setItem(key, value); } catch { /* storage can be unavailable */ }
      }
    }
    return portraitMarginPage(width, height);
  }

  if (reader) {
    let value = portraitMeasurements.get(key);
    if (!value) {
      try { value = win.localStorage.getItem(key) || undefined; } catch { /* storage can be unavailable */ }
    }
    const saved = (value || "").split(",").map(Number);
    if (saved.length === 2 && Math.abs(saved[0] - short) <= 2 && saved[1] > 0 && saved[1] <= long) {
      return portraitMarginPage(saved[0], saved[1]);
    }
  }

  const portraitBar = short <= 800 ? 50 : 52;
  let chrome = portraitBar + 44;
  if (reader) {
    const currentBar = parseFloat(win.getComputedStyle(reader).getPropertyValue("--bar-h"));
    const currentChrome = winH - height;
    if (Number.isFinite(currentBar) && currentChrome >= 0) chrome = currentChrome - currentBar + portraitBar;
  }
  // Safari occupies part of the screen; estimate its toolbar from a full-width window.
  const browserChrome = !standalone && fullWidth ? Math.max(0, (landscape ? short : long) - winH) : 0;
  return portraitMarginPage(Math.round(short), Math.max(1, Math.round(long - browserChrome - chrome)));
}

/** Visual scale between the canonical Margin Mode sheet and the screen. */
export function marginFlowScale(flow: HTMLElement): number {
  const value = Number(flow.dataset.marginScaled === "1" ? flow.style.scale : 0);
  return Number.isFinite(value) && value > 0 ? value : 1;
}

/** The page-turn displacement of the text, in screen pixels. */
export function flowSwipeTransform(flow: HTMLElement): string {
  const k = marginFlowScale(flow);
  const moved = flow.style.transform;
  if (k === 1 || !moved) return moved;
  const m = moved.match(/^translate3d\(([-\d.e+]+)px,\s*0(?:px)?,\s*0(?:px)?\)$/);
  return m ? `translate3d(${Number(m[1]) * k}px,0,0)` : moved;
}

function clearMarginScale(flow: HTMLElement) {
  if (flow.dataset.marginScaled !== "1") return;
  const moved = flowSwipeTransform(flow);
  for (const prop of ["scale", "transform-origin", "width", "max-width"]) flow.style.removeProperty(prop);
  delete flow.dataset.marginScaled;
  flow.style.transform = moved;
}

function layoutMargin(frame: HTMLIFrameElement, doc: Document, scroller: HTMLElement, flow: HTMLElement, width: number, baseSides: number) {
  const sheet = marginPortraitPage(frame);
  const { scale, side, column, top } = fixedMarginGeometry(width, scroller.clientHeight, getMarginOverflow(frame), sheet);
  // Typeset at this device's original portrait size in both orientations, preserving its exact font metrics and line breaks.
  const k = scale / sheet.scale;
  const moved = flowSwipeTransform(flow);
  flow.style.setProperty("--mu", String(sheet.scale));
  flow.style.setProperty("--margin-figure-h", Math.max(1, sheet.pxHeight - 40) + "px");
  const gap = Math.max(0, width - column);
  flow.style.paddingLeft = Math.max(0, side) / k + "px";
  flow.style.paddingRight = Math.max(0, width - side - column) / k + "px";
  if (top > 0.001) flow.style.marginTop = top + "px";
  else flow.style.removeProperty("margin-top");
  flow.style.height = sheet.pxHeight + "px";
  flow.style.columnWidth = sheet.column + "px";
  flow.style.columnGap = gap / k + "px";
  if (Math.abs(k - 1) > 1e-8) {
    flow.dataset.marginScaled = "1";
    flow.style.width = width / k + "px";
    flow.style.maxWidth = "none";
    flow.style.transformOrigin = "0 0";
    flow.style.scale = String(k);
    const m = moved.match(/^translate3d\(([-\d.e+]+)px/);
    if (m) flow.style.transform = "translate3d(" + Number(m[1]) / k + "px,0,0)";
  } else {
    clearMarginScale(flow);
    if (moved) flow.style.transform = moved;
  }
  flow.style.columnFill = "auto";
  flow.dataset.spread = "1";
  const pages = Math.max(1, pageCount(flow.scrollWidth - (gap / k - baseSides / k), sheet.column, gap / k));
  let spacer = doc.getElementById("vellum-spacer");
  if (!spacer) {
    spacer = doc.createElement("div");
    spacer.id = "vellum-spacer";
    spacer.setAttribute("aria-hidden", "true");
    spacer.style.cssText = "position:absolute;top:0;left:0;height:1px;pointer-events:none;visibility:hidden;";
    scroller.style.position = "relative";
    scroller.appendChild(spacer);
  }
  spacer.style.width = pages * (column + gap) + "px";

  return { pages, column, gap, spread: false };
}

/** Margin mode's geometry for the frame now (px per unit, column, side), or null when it is off. */
export function marginLayout(frame: HTMLIFrameElement): { scale: number; column: number; side: number; step: number; height: number; left: number; right: number; top: number; pageHeight: number; sheet: PortraitMarginPage } | null {
  const doc = frame.contentDocument;
  const flow = doc?.getElementById("flow");
  const scroller = doc?.getElementById("scroller");
  if (!flow || !scroller || flow.dataset.margin !== "1") return null;
  const width = scroller.clientWidth;
  const { scale, side, column, left, right, top, pageHeight, sheet } = fixedMarginGeometry(width, scroller.clientHeight, getMarginOverflow(frame), marginPortraitPage(frame));
  return { scale, side, column, step: width, height: scroller.clientHeight, left, right, top, pageHeight, sheet };
}

/**
 * Continuous (article) layout: one measure-wide column that scrolls. A "page" is one screen
 * height, and may be fractional: page 2.5 is half way down the third screen.
 */
function layoutScroll(scroller: HTMLElement, flow: HTMLElement, style: CSSStyleDeclaration | undefined, baseSides: number, measure: number) {
  const width = scroller.clientWidth;
  flow.style.height = "auto";
  flow.style.columnWidth = "";
  flow.style.columnGap = "";
  if (width - baseSides > measure) {
    const pad = (parseFloat(style?.paddingLeft || "0") || 0) + Math.floor((width - baseSides - measure) / 2);
    flow.style.paddingLeft = `${pad}px`;
    flow.style.paddingRight = `${pad}px`;
  }
  const height = Math.max(1, scroller.clientHeight);
  const pages = Math.max(1, scroller.scrollHeight / height);
  return { pages, column: height, gap: 0, spread: false };
}

/** True when the frame scrolls vertically (articles) instead of turning pages. */
export function isScrolling(frame: HTMLIFrameElement): boolean {
  return frame.contentDocument?.getElementById("flow")?.dataset.scroll === "1";
}

export function showPage(frame: HTMLIFrameElement, page: number, column: number, gap: number): void {
  const scroller = frame.contentDocument?.getElementById("scroller");
  if (!scroller) return;
  if (isScrolling(frame)) {
    scroller.scrollTop = Math.max(0, page) * column;
    scroller.dataset.appTop = String(scroller.scrollTop); // the app's own scroll, not the reader's
  } else {
    scroller.scrollLeft = Math.max(0, page) * (column + gap);
    notifyMarginPage(scroller);
  }
}

/** Let margin ink adapt synchronously when this frame moves to another page. */
export function notifyMarginPage(scroller: HTMLElement): void {
  const view = scroller.ownerDocument.defaultView;
  if (view && scroller.ownerDocument.getElementById("flow")?.dataset.margin === "1") {
    scroller.dispatchEvent(new view.Event("vellum-margin-page"));
  }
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
  const view = doc?.defaultView as (Window & { Highlight?: typeof Highlight; CSS?: { highlights: { set: (name: string, value: Highlight) => void; delete: (name: string) => void } } }) | null;
  if (!doc || !view?.Highlight || !view.CSS?.highlights) return;
  // WebKit can leave a previous ::highlight painted if we only set an empty Highlight.
  view.CSS.highlights.delete("vellum");
  if (ranges.length) view.CSS.highlights.set("vellum", new view.Highlight(...ranges));
  forceHighlightPaint(doc);
}

/** Queued/answered AI questions: a subtle dotted underline, never the yellow kept colour. */
export function paintQuestions(frame: HTMLIFrameElement, ranges: Range[]): void {
  const doc = frame.contentDocument;
  const view = doc?.defaultView as (Window & { Highlight?: typeof Highlight; CSS?: { highlights: { set: (name: string, value: Highlight) => void; delete: (name: string) => void } } }) | null;
  if (!doc || !view?.Highlight || !view.CSS?.highlights) return;
  view.CSS.highlights.delete("vellum-question");
  if (ranges.length) view.CSS.highlights.set("vellum-question", new view.Highlight(...ranges));
  forceHighlightPaint(doc);
}

/** Nudge WebKit to apply CSS Highlight changes immediately. */
function forceHighlightPaint(doc: Document) {
  const flow = doc.getElementById("flow") || doc.body;
  if (!flow) return;
  const style = flow.style;
  const prev = style.transform;
  style.transform = prev ? `${prev} translateZ(0)` : "translateZ(0)";
  void flow.offsetHeight;
  style.transform = prev;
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

/** Temporary mark for a live selection after the native range is cleared (so iOS's edit menu goes away). */
export function paintSelection(frame: HTMLIFrameElement, range: Range | null): void {
  const doc = frame.contentDocument;
  const view = doc?.defaultView as (Window & { Highlight?: typeof Highlight; CSS?: { highlights: { set: (name: string, value: Highlight) => void; delete: (name: string) => void; get?: (name: string) => unknown } } }) | null;
  if (!doc || !view?.Highlight || !view.CSS?.highlights) return;
  if (range) view.CSS.highlights.set("vellum-sel", new view.Highlight(range));
  else if (view.CSS.highlights.get?.("vellum-sel")) {
    view.CSS.highlights.delete("vellum-sel");
    // WebKit can leave a removed ::highlight painted until something else repaints: the tint stayed on the word.
    forceHighlightPaint(doc);
  }
}

/** The column (page) that holds the start of a range. */
export function pageOfRange(frame: HTMLIFrameElement, range: Range, column: number, gap: number, pages: number): number {
  const scroller = frame.contentDocument?.getElementById("scroller");
  const rect = firstRect(range);
  if (!scroller || !rect) return 0;
  // Scrolling: the fractional screen that puts the line a little below the top edge.
  if (isScrolling(frame)) return Math.max(0, (rect.top + scroller.scrollTop - 24) / Math.max(1, column));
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

/**
 * Text offset (within `root`) of the first character shown on `page`. Used to keep the
 * same passage on screen when type size, font, spacing or margins reflow the pages.
 * Binary search over text nodes, then over characters: O(log n) layout reads.
 */
export function firstOffsetOnPage(frame: HTMLIFrameElement, root: HTMLElement, page: number, column: number, gap: number): number | null {
  const doc = frame.contentDocument;
  const scroller = doc?.getElementById("scroller");
  if (!doc || !scroller) return null;
  const step = column + gap;
  const left = scroller.scrollLeft;
  const vertical = isScrolling(frame);
  // Scrolling: "page 1" is everything below the top edge, "page 0" what has scrolled past it.
  const pageOf = vertical
    ? (rect: DOMRect) => (rect.bottom > 4 ? page : page - 1)
    : (rect: DOMRect) => Math.floor((rect.left + rect.width / 2 + left) / step);
  const nodes: { node: Text; start: number }[] = [];
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let seen = 0;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (node.data.trim()) nodes.push({ node, start: seen });
    seen += node.data.length;
  }
  if (!nodes.length) return null;
  const range = doc.createRange();
  const rectsOf = (node: Text, from: number, to: number) => {
    range.setStart(node, from);
    range.setEnd(node, to);
    return [...range.getClientRects()].filter((rect) => rect.width > 0.5 && rect.height > 0);
  };
  // Last page a node reaches; nodes are in reading order, so this is non-decreasing.
  const lastPage = (index: number) => {
    const { node } = nodes[index];
    const rects = rectsOf(node, 0, node.data.length);
    return rects.length ? Math.max(...rects.map(pageOf)) : -1;
  };
  let lo = 0;
  let hi = nodes.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (lastPage(mid) >= page) hi = mid;
    else lo = mid + 1;
  }
  const { node, start } = nodes[lo];
  // First character of that node on or after the page.
  let a = 0;
  let b = node.data.length - 1;
  const charPage = (i: number) => {
    for (let j = i; j < Math.min(node.data.length, i + 8); j++) {
      const rects = rectsOf(node, j, j + 1);
      if (rects.length) return pageOf(rects[0]);
    }
    return page;
  };
  while (a < b) {
    const mid = (a + b) >> 1;
    if (charPage(mid) >= page) b = mid;
    else a = mid + 1;
  }
  // Skip leading spaces so the anchor is a visible character.
  while (a < node.data.length - 1 && /\s/.test(node.data[a])) a++;
  return start + a;
}
