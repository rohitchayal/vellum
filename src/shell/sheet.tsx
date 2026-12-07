import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

/*
 * Sheets, the iOS way.
 *
 * 1. Scroll lock: while a sheet is open nothing behind it moves, including iOS rubber-banding in a standalone PWA.
 *    The body is pinned (position: fixed at minus the scroll offset, restored on close), the page's own scroll
 *    containers and same-origin frames (the book) get their touch and wheel scrolling cancelled, and inside a
 *    sheet a scroll area only scrolls while it has room in that direction (no chaining to the page).
 * 2. Keyboard: the visual viewport is mirrored into CSS variables (--vv-top, --vv-h, --kb), so a sheet sits on the
 *    keyboard and never moves with iOS's focus scroll.
 */

let locks = 0;
let undo: (() => void) | null = null;
const frameUndo = new Map<Document, () => void>();

export function isScrollLocked() {
  return locks > 0;
}

/** Can `el` (or a scroll area between it and the sheet) scroll by `dy` (finger moving down = positive)? */
function canScroll(target: EventTarget | null, dy: number, dx: number): boolean {
  let node = target instanceof Element ? target : (target as Node | null)?.parentElement || null;
  const sheet = node?.closest("[data-sheet]");
  if (!sheet) return false;
  for (; node && node !== sheet.parentElement; node = node.parentElement) {
    if (node instanceof HTMLInputElement && node.type === "range") return true;
    if (node instanceof HTMLElement && node.dataset.drag !== undefined) return true;
    const style = getComputedStyle(node);
    if (Math.abs(dx) > Math.abs(dy)) {
      if (/(auto|scroll)/.test(style.overflowX) && node.scrollWidth > node.clientWidth + 1) {
        const atLeft = node.scrollLeft <= 0;
        const atRight = node.scrollLeft + node.clientWidth >= node.scrollWidth - 1;
        if ((dx > 0 && !atLeft) || (dx < 0 && !atRight)) return true;
      }
      continue;
    }
    if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 1) {
      const atTop = node.scrollTop <= 0;
      const atBottom = node.scrollTop + node.clientHeight >= node.scrollHeight - 1;
      if ((dy > 0 && !atTop) || (dy < 0 && !atBottom)) return true;
    }
  }
  return false;
}

function guard(doc: Document, frame: boolean) {
  let startX = 0;
  let startY = 0;
  const start = (event: TouchEvent) => { startX = event.touches[0]?.clientX ?? 0; startY = event.touches[0]?.clientY ?? 0; };
  const move = (event: TouchEvent) => {
    if (event.touches.length > 1) { event.preventDefault(); return; }
    // The book: a finger adjusting a live text selection is left alone; nothing else scrolls or turns.
    if (frame) {
      if (doc.getSelection()?.toString().trim()) return;
      event.preventDefault();
      return;
    }
    const touch = event.touches[0];
    const dy = (touch?.clientY ?? startY) - startY;
    const dx = (touch?.clientX ?? startX) - startX;
    if (!canScroll(event.target, dy, dx)) event.preventDefault();
  };
  const wheel = (event: WheelEvent) => {
    if (frame || !canScroll(event.target, -event.deltaY, -event.deltaX)) event.preventDefault();
  };
  doc.addEventListener("touchstart", start, { passive: true, capture: true });
  doc.addEventListener("touchmove", move, { passive: false, capture: true });
  doc.addEventListener("wheel", wheel, { passive: false, capture: true });
  return () => {
    doc.removeEventListener("touchstart", start, { capture: true } as EventListenerOptions);
    doc.removeEventListener("touchmove", move, { capture: true } as EventListenerOptions);
    doc.removeEventListener("wheel", wheel, { capture: true } as EventListenerOptions);
  };
}

function guardFrames() {
  for (const frame of document.querySelectorAll("iframe")) {
    let doc: Document | null = null;
    try { doc = frame.contentDocument; } catch { doc = null; }
    if (doc && !frameUndo.has(doc)) frameUndo.set(doc, guard(doc, true));
  }
}

/** Lock the page behind a sheet. Returns the unlock; locks nest. */
export function lockScroll(): () => void {
  locks++;
  if (locks === 1) {
    const body = document.body;
    const html = document.documentElement;
    const y = window.scrollY;
    const before = { position: body.style.position, top: body.style.top, left: body.style.left, right: body.style.right, width: body.style.width, overflow: body.style.overflow };
    Object.assign(body.style, { position: "fixed", top: `-${y}px`, left: "0", right: "0", width: "100%", overflow: "hidden" });
    html.classList.add("scroll-locked");
    const unguard = guard(document, false);
    guardFrames();
    undo = () => {
      unguard();
      for (const off of frameUndo.values()) off();
      frameUndo.clear();
      Object.assign(body.style, before);
      html.classList.remove("scroll-locked");
      window.scrollTo(0, y);
    };
  } else {
    guardFrames();
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    locks = Math.max(0, locks - 1);
    if (locks === 0 && undo) { const run = undo; undo = null; run(); }
  };
}

export function useScrollLock(active: boolean) {
  useLayoutEffect(() => (active ? lockScroll() : undefined), [active]);
}

/** Mirror the visual viewport (keyboard, iOS focus scroll) into CSS variables, once for the app. */
export function watchViewport() {
  const view = window.visualViewport;
  const root = document.documentElement;
  if (!view) return;
  let frame = 0;
  let last = "";
  const apply = () => {
    frame = 0;
    const kb = Math.max(0, Math.round(window.innerHeight - view.height - view.offsetTop));
    // The keyboard is gone (or the screen turned): an installed app can be left scrolled; put the page back at the top.
    if (kb === 0 && (window.scrollY || window.scrollX || view.offsetTop)) window.scrollTo(0, 0);
    const key = `${view.offsetTop}|${view.height}|${kb}`;
    if (key === last) return;
    last = key;
    root.style.setProperty("--vv-top", `${Math.round(view.offsetTop)}px`);
    root.style.setProperty("--vv-h", `${Math.round(view.height)}px`);
    root.style.setProperty("--kb", `${kb}px`);
    root.classList.toggle("keyboard-open", kb > 80);
  };
  const schedule = () => { if (!frame) frame = requestAnimationFrame(apply); };
  view.addEventListener("resize", schedule);
  view.addEventListener("scroll", schedule);
  window.addEventListener("resize", schedule);
  window.addEventListener("pageshow", schedule);
  window.addEventListener("orientationchange", schedule);
  document.addEventListener("visibilitychange", schedule);
  apply();
}

const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Swipe a sheet down to dismiss it from its grabber or header (fields and buttons keep working). */
export function dragToDismiss(event: React.PointerEvent<HTMLElement>, sheet: HTMLElement | null, onClose: () => void) {
  if (!sheet || (event.pointerType === "mouse" && event.button !== 0)) return;
  if ((event.target as Element).closest("button, input, textarea, select, a, [role=menuitem]")) return;
  const startY = event.clientY;
  const id = event.pointerId;
  let dy = 0;
  let last = { y: startY, t: performance.now() };
  let speed = 0;
  sheet.style.transition = "none";
  const move = (e: PointerEvent) => {
    if (e.pointerId !== id) return;
    const raw = e.clientY - startY;
    // Down follows the finger; up resists, like iOS.
    dy = raw >= 0 ? raw : -Math.sqrt(-raw) * 2;
    const now = performance.now();
    speed = (e.clientY - last.y) / Math.max(1, now - last.t);
    last = { y: e.clientY, t: now };
    sheet.style.transform = `translate3d(0, ${dy}px, 0)`;
  };
  const up = (e: PointerEvent) => {
    if (e.pointerId !== id) return;
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", up);
    sheet.style.transition = "";
    if (dy > Math.min(140, sheet.offsetHeight * 0.3) || (dy > 24 && speed > 0.5)) onClose();
    else sheet.style.transform = "";
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
}

/** Run `fn` after the closing animation (or at once with reduced motion). */
export function useClosing(onClose: () => void, ms = 240) {
  const [closing, setClosing] = useState(false);
  const done = useRef(onClose);
  done.current = onClose;
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const close = () => {
    if (closing) return;
    if (reduced()) { done.current(); return; }
    setClosing(true);
    timer.current = window.setTimeout(() => done.current(), ms);
  };
  return { closing, close };
}

/**
 * An iOS-style sheet: a translucent dim behind, a rounded card from the bottom (a centred card on wide screens),
 * a grabber, swipe down to dismiss, Escape to close, and the page behind locked.
 */
export function Sheet({ onClose, label, labelledBy, testId, className = "", stacked = true, children, closeRef }: {
  onClose: () => void;
  label?: string;
  labelledBy?: string;
  testId?: string;
  className?: string;
  /** On a phone the page behind steps back like a stacked iOS sheet. */
  stacked?: boolean;
  children: ReactNode;
  /** Lets the content close the sheet with the animation. */
  closeRef?: React.MutableRefObject<(() => void) | null>;
}) {
  const { closing, close } = useClosing(onClose);
  const card = useRef<HTMLDivElement>(null);
  useScrollLock(true);
  if (closeRef) closeRef.current = close;
  useEffect(() => {
    const html = document.documentElement;
    if (stacked) html.classList.add("sheet-stacked");
    return () => { if (stacked) html.classList.remove("sheet-stacked"); };
  }, [stacked]);
  useEffect(() => {
    if (closing && stacked) document.documentElement.classList.remove("sheet-stacked");
  }, [closing, stacked]);
  // Keyboard: focus goes back to whatever opened the sheet, and Tab stays inside it.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    return () => { if (opener && document.contains(opener)) opener.focus({ preventScroll: true }); };
  }, []);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === "Tab" && card.current) {
        const items = [...card.current.querySelectorAll<HTMLElement>("button:not(:disabled), input:not([type=hidden]):not([hidden]), textarea, select, a[href], [tabindex]:not([tabindex='-1'])")].filter((el) => el.offsetParent !== null);
        if (!items.length) return;
        const first = items[0];
        const last = items[items.length - 1];
        const active = document.activeElement;
        if (event.shiftKey && (active === first || !card.current.contains(active))) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && (active === last || !card.current.contains(active))) { event.preventDefault(); first.focus(); }
        return;
      }
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if ((event.target as HTMLElement).closest?.(".link-suggest, [data-escape-local]")) return;
      close();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  return (
    <div className={`vsheet-layer${closing ? " closing" : ""}`} data-testid={testId} data-state={closing ? "closing" : "open"}>
      <div className="vsheet-backdrop" aria-hidden="true" onPointerDown={(event) => { event.preventDefault(); close(); }} />
      <div
        ref={card}
        className={`vsheet ${className}`}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        aria-labelledby={labelledBy}
        data-sheet=""
      >
        <div className="vsheet-grab" aria-hidden="true" onPointerDown={(event) => dragToDismiss(event, card.current, close)}><i /></div>
        {children}
      </div>
    </div>
  );
}

/** The sheet header: a title on the left, actions on the right; dragging it dismisses the sheet. */
export function SheetHeader({ title, sub, titleId, children, onDrag }: { title: ReactNode; sub?: ReactNode; titleId?: string; children?: ReactNode; onDrag?: (event: React.PointerEvent<HTMLElement>) => void }) {
  return (
    <div className="vsheet-head" onPointerDown={onDrag}>
      <div className="vsheet-title">
        <h2 id={titleId}>{title}</h2>
        {sub ? <span className="vsheet-sub">{sub}</span> : null}
      </div>
      <div className="vsheet-actions">{children}</div>
    </div>
  );
}

export const checkIcon = <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5.5 12.5l4.2 4.2L18.5 7.5" /></svg>;
export const closeIcon = <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7 7 17" /></svg>;
