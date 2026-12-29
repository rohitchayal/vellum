/**
 * One palm-rejection state shared by the app and its book frames.
 * A touch rejected during Pencil writing stays rejected until that touch lifts.
 */
export const PALM_GRACE_MS = 700;
const COMPAT_MS = 700;
const STYLUS_TOUCH = -100000;
const STALE_PEN_MS = 15000;

type StylusTouch = Touch & { touchType?: string };
type TouchState = { rejected: boolean };
type DocState = {
  pointers: Map<number, TouchState>;
  touches: Map<number, TouchState>;
  cancel: Set<(ids: number[]) => void>;
};
const docs = new Map<Document, DocState>();
const pens = new Map<number, number>();
let lastPen = -1e9;
let compatibilityUntil = -1e9;
let lastPalm = false;
let restoreTimer: ReturnType<typeof setTimeout> | undefined;

const now = () => performance.now();

function penDown(t: number): boolean {
  for (const [id, seen] of pens) if (t - seen > STALE_PEN_MS) pens.delete(id);
  return pens.size > 0;
}

export function palmSuppressed(): boolean {
  const t = now();
  return penDown(t) || t - lastPen < PALM_GRACE_MS;
}

function stop(event: Event) {
  event.stopImmediatePropagation();
  if (event.cancelable) event.preventDefault();
}

function clearBookSelection(doc: Document) {
  if (typeof window === "undefined" || doc === window.document) return;
  const sel = doc.getSelection();
  if (sel && (sel.rangeCount || sel.toString())) sel.removeAllRanges();
}

function restoreStyles() {
  for (const doc of docs.keys()) doc.documentElement?.removeAttribute("data-palm-writing");
}

function scheduleRestore() {
  if (restoreTimer) clearTimeout(restoreTimer);
  restoreTimer = setTimeout(() => {
    restoreTimer = undefined;
    if (palmSuppressed()) scheduleRestore();
    else restoreStyles();
  }, PALM_GRACE_MS + 20);
}

function beginPen(id: number) {
  const already = pens.has(id);
  const t = now();
  pens.set(id, t);
  lastPen = t;
  lastPalm = false;
  if (already) return;
  for (const [doc, state] of docs) {
    const cancelled: number[] = [];
    for (const [pointer, touch] of state.pointers) {
      if (!touch.rejected) {
        touch.rejected = true;
        cancelled.push(pointer);
      }
    }
    for (const touch of state.touches.values()) touch.rejected = true;
    doc.documentElement?.setAttribute("data-palm-writing", "");
    if (cancelled.length || [...state.touches.values()].some((touch) => touch.rejected)) {
      lastPalm = true;
      compatibilityUntil = t + COMPAT_MS;
    }
    for (const cb of state.cancel) cb(cancelled);
    clearBookSelection(doc);
  }
}

function endPen(id: number) {
  if (!pens.has(id)) return;
  pens.delete(id);
  lastPen = now();
  scheduleRestore();
}

/** Register cancellation of gestures that may have started just before the Pencil touched down. */
export function onPalmCancel(doc: Document, cancel: (pointerIds: number[]) => void): () => void {
  attachPalmGuard(doc);
  const state = docs.get(doc)!;
  state.cancel.add(cancel);
  return () => { state.cancel.delete(cancel); };
}

export function attachPalmGuard(doc: Document): void {
  if (docs.has(doc)) return;
  // Drop frames that have navigated away.
  for (const old of docs.keys()) {
    if (old !== doc && !old.defaultView) {
      docs.delete(old);
    }
  }
  const win = doc.defaultView;
  if (!win) return;
  const state: DocState = { pointers: new Map(), touches: new Map(), cancel: new Set() };
  docs.set(doc, state);

  if (!doc.getElementById("vellum-palm-style")) {
    const style = doc.createElement("style");
    style.id = "vellum-palm-style";
    const isMain = typeof window !== "undefined" && doc === window.document;
    style.textContent = isMain
      ? "html[data-palm-writing] .note-card, html[data-palm-writing] .note-card *{-webkit-user-select:none!important;user-select:none!important;-webkit-touch-callout:none!important}"
      : "html[data-palm-writing],html[data-palm-writing] *{-webkit-user-select:none!important;user-select:none!important;-webkit-touch-callout:none!important}";
    (doc.head || doc.documentElement).appendChild(style);
  }

  const listen = (type: string, fn: (event: any) => void) =>
    win.addEventListener(type, fn, { capture: true, passive: false });

  listen("pointerdown", (event: PointerEvent) => {
    if (event.pointerType === "pen") {
      beginPen(event.pointerId);
      return;
    }
    if (event.pointerType !== "touch") {
      lastPalm = false;
      compatibilityUntil = -1e9;
      return;
    }
    const rejected = palmSuppressed();
    state.pointers.set(event.pointerId, { rejected });
    lastPalm = rejected;
    if (rejected) {
      compatibilityUntil = now() + COMPAT_MS;
      stop(event);
    } else {
      compatibilityUntil = -1e9;
    }
  });

  listen("pointermove", (event: PointerEvent) => {
    if (event.pointerType === "pen") {
      if (pens.has(event.pointerId)) {
        pens.set(event.pointerId, now());
        lastPen = now();
      }
      return;
    }
    if (event.pointerType === "touch" && state.pointers.get(event.pointerId)?.rejected) stop(event);
  });

  const pointerEnd = (event: PointerEvent) => {
    if (event.pointerType === "pen") {
      endPen(event.pointerId);
      return;
    }
    if (event.pointerType !== "touch") return;
    const touch = state.pointers.get(event.pointerId);
    state.pointers.delete(event.pointerId);
    if (touch?.rejected) {
      lastPalm = true;
      compatibilityUntil = now() + COMPAT_MS;
      stop(event);
    }
  };
  listen("pointerup", pointerEnd);
  listen("pointercancel", pointerEnd);
  const touchEvents = (event: TouchEvent) => {
    const changed = Array.from(event.changedTouches || []) as StylusTouch[];
    let rejected = false;
    let stylus = false;
    for (const touch of changed) {
      if (touch.touchType === "stylus") { stylus = true; continue; }
      if (event.type === "touchstart") {
        const reject = palmSuppressed();
        state.touches.set(touch.identifier, { rejected: reject });
        if (reject) rejected = true;
      } else {
        const known = state.touches.get(touch.identifier);
        if (known?.rejected || (!known && palmSuppressed())) rejected = true;
        if (event.type === "touchend" || event.type === "touchcancel") state.touches.delete(touch.identifier);
      }
    }
    if ((event.type === "touchend" || event.type === "touchcancel") && event.touches.length === 0) {
      state.touches.clear();
      // Touch ended everywhere: clear any pointer records whose release was lost.
      for (const [id, p] of state.pointers) if (p.rejected) state.pointers.delete(id);
    }
    // Some Safari sequences report the Pencil as a touch before its pointer event.
    for (const touch of changed) {
      if (touch.touchType !== "stylus") continue;
      const stylusKey = STYLUS_TOUCH - touch.identifier;
      if (event.type === "touchstart") beginPen(stylusKey);
      else if (event.type === "touchend" || event.type === "touchcancel") endPen(stylusKey);
    }
    if (rejected) {
      lastPalm = true;
      compatibilityUntil = now() + COMPAT_MS;
      if (!stylus) stop(event);
      else if (event.cancelable) event.preventDefault();
    }
  };
  for (const type of ["touchstart", "touchmove", "touchend", "touchcancel"]) listen(type, touchEvents);

  const compatibility = (event: MouseEvent) => {
    if (!lastPalm) return;
    const pointerType = (event as PointerEvent).pointerType;
    if (pointerType === "pen") return;
    if (now() <= compatibilityUntil || palmSuppressed()) {
      // Keyboard activation has no pointer and must keep working.
      if (event.type === "click" && event.detail === 0) return;
      stop(event);
    }
  };
  for (const type of ["mousedown", "mousemove", "mouseup", "click", "dblclick", "auxclick"]) listen(type, compatibility);

  for (const type of ["selectstart", "contextmenu", "dragstart"]) {
    listen(type, (event: Event) => {
      if (typeof window !== "undefined" && doc === window.document) {
        if (lastPalm && (palmSuppressed() || now() <= compatibilityUntil)) stop(event);
        return;
      }
      if (palmSuppressed()) stop(event);
    });
  }
  doc.addEventListener("selectionchange", () => {
    if (palmSuppressed()) clearBookSelection(doc);
  });

  listen("focusin", (event: FocusEvent) => {
    if (!lastPalm || !(palmSuppressed() || now() <= compatibilityUntil)) return;
    const target = event.target as HTMLElement | null;
    if (target?.matches?.("textarea, input") && target.closest?.(".note-card")) target.blur();
  });
}

/** Tests and teardown: forget every gesture. */
export function resetPalmGuard(): void {
  pens.clear();
  lastPen = -1e9;
  compatibilityUntil = -1e9;
  lastPalm = false;
  if (restoreTimer) clearTimeout(restoreTimer);
  restoreTimer = undefined;
  restoreStyles();
  for (const state of docs.values()) {
    state.pointers.clear();
    state.touches.clear();
  }
}
