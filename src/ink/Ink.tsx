import { forwardRef, memo, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { isIPhone } from "../device";
import { decodeStroke, encodeStroke, inkBounds, simplify, strokePath, strokeWidth, type Ink, type InkPoint } from "../../shared/ink";

export type InkFeed = { begin(x: number, y: number, pressure: number): void; move(x: number, y: number, pressure: number): void; end(): void };

/** Has an Apple Pencil (or any pen) ever written on this device? Then fingers are palms and never draw. */
const PEN_KEY = "vellum:pen-seen";
export function penSeen(): boolean {
  try { return localStorage.getItem(PEN_KEY) === "1"; } catch { return false; }
}
export function notePen() {
  try { localStorage.setItem(PEN_KEY, "1"); } catch { /* private mode */ }
}

/**
 * A writing session. Two shapes:
 * - "page": over the page, anchored to the passage (Apple Pencil on iPad, a mouse on desktop).
 *   Pens and mice draw anywhere. Fingers draw only near the passage and only on a device that has
 *   never seen a pen; otherwise a finger is a resting palm. A finger tap away from the passage closes.
 * - "pad": a writing card at the bottom of a phone, opened from the pen icon. Fingers draw; a tap on
 *   the dimmed page above, the close button, Done or Escape always leave.
 * Coordinates are stored relative to `anchor`, so a page note follows its passage.
 */
export const InkSession = forwardRef<InkFeed, {
  anchor: { left: number; top: number };
  existing?: Ink;
  mode?: "page" | "pad";
  /** Started by a pen touching the page: fingers are palms from the first moment. */
  penStarted?: boolean;
  onDone: (ink: Ink | null) => void;
  onCancel: () => void;
}>(function InkSession({ anchor: pageAnchor, existing, mode = "page", penStarted = false, onDone, onCancel }, ref) {
  const pad = mode === "pad";
  // Test hook: e2e/fixes.spec.ts proves a failing session closes instead of trapping the reader.
  if ((window as unknown as { __vellumCrashInk?: boolean }).__vellumCrashInk) throw new Error("handwriting test crash");
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const strokes = useRef<InkPoint[][]>(existing ? existing.strokes.map(decodeStroke) : []);
  const current = useRef<InkPoint[] | null>(null);
  const active = useRef<number | null>(null);
  const tap = useRef<{ id: number; x: number; y: number; t: number } | null>(null);
  const [count, setCount] = useState(strokes.current.length);
  // Fingers write only on a phone's card, or on a device that has never seen a pen. Once a pen
  // touches, fingers are palms for the rest of the session.
  const [fingers, setFingers] = useState(() => pad || (!penStarted && !penSeen()));
  // In a pad the strokes are relative to the pad's own corner.
  const [padOrigin, setPadOrigin] = useState({ left: 0, top: 0 });
  const anchor = pad ? padOrigin : pageAnchor;
  const anchorRef = useRef(anchor);
  anchorRef.current = anchor;
  const finished = useRef(false);

  useLayoutEffect(() => {
    if (!pad) return;
    const rect = canvasRef.current?.getBoundingClientRect();
    if (rect) setPadOrigin({ left: rect.left + 12, top: rect.top + 12 });
  }, [pad]);

  function draw() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      const ratio = window.devicePixelRatio || 1;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (canvas.width !== Math.round(width * ratio)) {
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
      }
      const context = canvas.getContext("2d");
      if (!context) return;
      const box = canvas.getBoundingClientRect();
      const { left, top } = anchorRef.current;
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, width, height);
      context.lineCap = "round";
      context.lineJoin = "round";
      context.strokeStyle = getComputedStyle(canvas).color || "#1f3a5f";
      for (const stroke of [...strokes.current, ...(current.current ? [current.current] : [])]) {
        context.lineWidth = strokeWidth(stroke);
        context.stroke(new Path2D(strokePath(stroke.map(([x, y, p]) => [x + left - box.left, y + top - box.top, p] as InkPoint))));
      }
    } catch {
      // Drawing is best effort; a canvas failure must never trap the reader in the session.
    }
  }

  useEffect(() => {
    draw();
    const onResize = () => draw();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  });

  // Escape keeps what was written and leaves (Done); nothing written is the same as Cancel.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      finish();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  const feed: InkFeed = {
    begin(x, y, pressure) {
      if (isIPhone()) return;
      current.current = [[x - anchorRef.current.left, y - anchorRef.current.top, pressure]];
      draw();
    },
    move(x, y, pressure) {
      if (!current.current) return;
      current.current.push([x - anchorRef.current.left, y - anchorRef.current.top, pressure]);
      draw();
    },
    end() {
      if (current.current && current.current.length) {
        strokes.current.push(simplify(current.current));
        setCount(strokes.current.length);
      }
      current.current = null;
      draw();
    },
  };
  useImperativeHandle(ref, () => feed);

  function finish() {
    if (finished.current) return;
    finished.current = true;
    if (!strokes.current.length) return onDone(null);
    const box = inkBounds({ strokes: strokes.current.map(encodeStroke) });
    onDone({
      ...(existing || {}),
      w: Math.round(box?.w || 0),
      h: Math.round(box?.h || 0),
      strokes: strokes.current.map(encodeStroke),
      createdAt: existing?.createdAt || Date.now(),
      updatedAt: Date.now(),
      // New strokes mean the old transcription no longer holds.
      text: undefined,
      edited: false,
      ...(pad ? { pad: true } : { pad: undefined }),
    });
  }

  function cancel() {
    if (finished.current) return;
    finished.current = true;
    onCancel();
  }

  /** Near the passage (page mode): where a finger may write on a pen-less device. */
  function nearPassage(y: number) {
    return y >= pageAnchor.top - 140 && y <= pageAnchor.top + 360;
  }

  const canvas = (
    <canvas
      ref={canvasRef}
      className="ink-canvas"
      data-testid="ink-canvas"
      onPointerDown={(event) => {
        if (active.current !== null) return;
        if (event.pointerType === "pen" && !pad) {
          notePen();
          if (fingers) setFingers(false);
        }
        if (event.pointerType === "touch" && !(fingers && (pad || nearPassage(event.clientY)))) {
          // A palm, or a finger tap away from the passage: maybe a tap to close.
          tap.current = { id: event.pointerId, x: event.clientX, y: event.clientY, t: performance.now() };
          return;
        }
        active.current = event.pointerId;
        try {
          event.currentTarget.setPointerCapture?.(event.pointerId);
        } catch {
          // A pointer that is no longer active cannot be captured; drawing still works.
        }
        event.preventDefault();
        feed.begin(event.clientX, event.clientY, event.pointerType === "pen" ? event.pressure || 0.5 : 0.5);
      }}
      onPointerMove={(event) => {
        if (event.pointerId !== active.current) return;
        const samples = (event.nativeEvent.getCoalescedEvents?.() || []) as PointerEvent[];
        for (const sample of samples.length ? samples : [event.nativeEvent]) {
          feed.move(sample.clientX, sample.clientY, event.pointerType === "pen" ? sample.pressure || 0.5 : 0.5);
        }
      }}
      onPointerUp={(event) => {
        const start = tap.current;
        if (start && start.id === event.pointerId) {
          tap.current = null;
          const still = Math.hypot(event.clientX - start.x, event.clientY - start.y) < 10 && performance.now() - start.t < 350;
          // Only away from the passage: a palm resting beside the writing must not close it.
          if (still && !pad && !nearPassage(event.clientY)) finish();
          return;
        }
        if (event.pointerId !== active.current) return;
        active.current = null;
        feed.end();
      }}
      onPointerCancel={() => {
        tap.current = null;
        active.current = null;
        current.current = null;
        draw();
      }}
    />
  );

  const tools = (
    <div className="ink-tools" role="toolbar" aria-label="Handwriting">
      <button type="button" className="ink-close" aria-label="Cancel" data-testid="ink-cancel" onClick={cancel}>
        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 5l10 10M15 5L5 15" /></svg>
      </button>
      <span className="ink-hint">{pad ? "Write with your finger" : fingers ? "Write near the passage" : "Write with Apple Pencil"}</span>
      <button type="button" onClick={() => { strokes.current.pop(); setCount(strokes.current.length); draw(); }} disabled={!count}>Undo</button>
      <button type="button" onClick={() => { strokes.current = []; setCount(0); draw(); }} disabled={!count}>Clear</button>
      <button type="button" className="strong" data-testid="ink-done" onClick={finish}>Done</button>
    </div>
  );

  if (isIPhone()) return null;
  if (pad) {
    return (
      <div className="ink-session pad" data-testid="ink-session" data-mode="pad">
        <div className="ink-scrim" data-testid="ink-scrim" onClick={finish} />
        <div className="ink-pad" role="dialog" aria-label="Handwriting">
          {tools}
          {canvas}
        </div>
      </div>
    );
  }
  return (
    <div className="ink-session" data-testid="ink-session" data-mode="page" data-fingers={fingers ? "1" : "0"}>
      {canvas}
      {tools}
    </div>
  );
});

/** Strokes as SVG. `fit` draws a thumbnail scaled into its box; otherwise paths sit at the anchor. */
/** Memoised: a Vault of 2,000 entries re-renders rows on every keystroke; strokes are decoded once per ink. */
export const InkSvg = memo(function InkSvg({ ink, fit, className, height = 64 }: { ink: Ink; fit?: boolean; className?: string; height?: number }) {
  const strokes = ink.strokes.map(decodeStroke);
  if (fit) {
    const box = inkBounds(ink) || { x: 0, y: 0, w: 1, h: 1 };
    const pad = 4;
    return (
      <svg className={className} viewBox={`${box.x - pad} ${box.y - pad} ${box.w + pad * 2} ${box.h + pad * 2}`} style={{ height, width: Math.min(560, ((box.w + pad * 2) / (box.h + pad * 2)) * height) }} aria-label={ink.text ? `Handwritten: ${ink.text}` : "Handwritten note"} role="img">
        {strokes.map((stroke, index) => <path key={index} d={strokePath(stroke)} strokeWidth={strokeWidth(stroke)} />)}
      </svg>
    );
  }
  return (
    <svg className={className} width="1" height="1" style={{ overflow: "visible" }} aria-hidden="true">
      {strokes.map((stroke, index) => <path key={index} d={strokePath(stroke)} strokeWidth={strokeWidth(stroke)} />)}
    </svg>
  );
});

/** A cropped black-on-white PNG of the strokes for OCR (base64, no prefix). */
export async function inkPng(ink: Ink, targetHeight = 160): Promise<string> {
  const box = inkBounds(ink);
  if (!box) return "";
  const pad = 12;
  const scale = Math.min(4, Math.max(0.5, targetHeight / (box.h + pad * 2)));
  const width = Math.min(2000, Math.ceil((box.w + pad * 2) * scale));
  const height = Math.ceil((box.h + pad * 2) * scale);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#fff";
  context.fillRect(0, 0, width, height);
  context.strokeStyle = "#000";
  context.lineCap = "round";
  context.lineJoin = "round";
  context.setTransform(scale, 0, 0, scale, (pad - box.x) * scale, (pad - box.y) * scale);
  for (const stroke of ink.strokes.map(decodeStroke)) {
    context.lineWidth = Math.max(1.6, strokeWidth(stroke)) * 1.2;
    context.stroke(new Path2D(strokePath(stroke)));
  }
  return canvas.toDataURL("image/png").replace(/^data:image\/png;base64,/, "");
}

/** Recognise handwriting via the server. Returns "" when it cannot. */
export async function recognise(ink: Ink): Promise<{ text: string; tokens?: number; totalMs?: number }> {
  const image = await inkPng(ink);
  if (!image) return { text: "" };
  const response = await fetch("/api/ocr", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ image }) });
  if (!response.ok) return { text: "" };
  const data = (await response.json()) as { text?: string; inputTokens?: number; totalMs?: number };
  return { text: (data.text || "").trim(), tokens: data.inputTokens, totalMs: data.totalMs };
}
