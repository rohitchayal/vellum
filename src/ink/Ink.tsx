import { forwardRef, memo, useEffect, useImperativeHandle, useRef, useState } from "react";
import { decodeStroke, encodeStroke, inkBounds, simplify, strokePath, strokeWidth, type Ink, type InkPoint } from "../../shared/ink";

export type InkFeed = { begin(x: number, y: number, pressure: number): void; move(x: number, y: number, pressure: number): void; end(): void };

/**
 * A writing session over the page. Apple Pencil (pointerType "pen") and a mouse draw;
 * fingers never draw here, so a resting palm leaves no marks. Coordinates are stored
 * relative to `anchor` (the passage's first line), so the note follows the passage.
 */
export const InkSession = forwardRef<InkFeed, {
  anchor: { left: number; top: number };
  existing?: Ink;
  onDone: (ink: Ink | null) => void;
  onCancel: () => void;
}>(function InkSession({ anchor, existing, onDone, onCancel }, ref) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const strokes = useRef<InkPoint[][]>(existing ? existing.strokes.map(decodeStroke) : []);
  const current = useRef<InkPoint[] | null>(null);
  const active = useRef<number | null>(null);
  const [count, setCount] = useState(strokes.current.length);

  function draw() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ratio = window.devicePixelRatio || 1;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (canvas.width !== Math.round(width * ratio)) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
    }
    const context = canvas.getContext("2d");
    if (!context) return;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    context.lineCap = "round";
    context.lineJoin = "round";
    context.strokeStyle = getComputedStyle(canvas).color || "#1f3a5f";
    for (const stroke of [...strokes.current, ...(current.current ? [current.current] : [])]) {
      context.lineWidth = strokeWidth(stroke);
      context.stroke(new Path2D(strokePath(stroke.map(([x, y, p]) => [x + anchor.left, y + anchor.top, p] as InkPoint))));
    }
  }

  useEffect(() => {
    draw();
    const onResize = () => draw();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  });

  const feed: InkFeed = {
    begin(x, y, pressure) {
      current.current = [[x - anchor.left, y - anchor.top, pressure]];
      draw();
    },
    move(x, y, pressure) {
      if (!current.current) return;
      current.current.push([x - anchor.left, y - anchor.top, pressure]);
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
    });
  }

  return (
    <div className="ink-session" data-testid="ink-session">
      <canvas
        ref={canvasRef}
        className="ink-canvas"
        data-testid="ink-canvas"
        onPointerDown={(event) => {
          // Palm rejection: only a pen or a mouse writes. Fingers fall through to nothing.
          if (event.pointerType === "touch") return;
          if (active.current !== null) return;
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
          if (event.pointerId !== active.current) return;
          active.current = null;
          feed.end();
        }}
        onPointerCancel={() => {
          active.current = null;
          current.current = null;
          draw();
        }}
      />
      <div className="ink-tools" role="toolbar" aria-label="Handwriting">
        <span className="ink-hint">Write with Apple Pencil{count ? "" : " near the passage"}</span>
        <button type="button" onClick={() => { strokes.current.pop(); setCount(strokes.current.length); draw(); }} disabled={!count}>Undo</button>
        <button type="button" onClick={() => { strokes.current = []; setCount(0); draw(); }} disabled={!count}>Clear</button>
        <button type="button" onClick={onCancel}>Cancel</button>
        <button type="button" className="strong" data-testid="ink-done" onClick={finish}>Done</button>
      </div>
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
