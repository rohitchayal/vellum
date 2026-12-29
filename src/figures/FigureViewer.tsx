import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { encodeStroke, simplify, strokePath, type InkPoint } from "../../shared/ink";
import { boxHeight, COLOURS, distanceTo, FIG_W, MARKER, penWidth, strokesMarkup, type FigureColour, type FigureStroke, type FigureTool } from "../../shared/figures";
import { notePen, penSeen } from "../ink/Ink";
import { isIPhone } from "../device";

export type FigureTarget = { id: string; src: string; w: number; h: number; strokes: FigureStroke[]; label?: string };
type Mode = FigureTool | "eraser";

const MIN_SCALE = 1;
const MAX_SCALE = 6;

/**
 * A figure, full screen, to draw on. Pen (pressure), marker, eraser, undo/redo, clear.
 * A Pencil (or a mouse) always draws; fingers move and zoom. On a device that has never seen a pen
 * (an iPhone), Draw mode lets one finger draw; two fingers still move and zoom.
 * Strokes are in figure units (0..1000 across), so they sit on the picture at any size.
 */
export function FigureViewer({ target, onDone }: { target: FigureTarget; onDone: (strokes: FigureStroke[]) => void }) {
  const [strokes, setStrokes] = useState<FigureStroke[]>(target.strokes);
  const [undo, setUndo] = useState<FigureStroke[][]>([]);
  const [redo, setRedo] = useState<FigureStroke[][]>([]);
  const [mode, setMode] = useState<Mode>("pen");
  const [colour, setColour] = useState<FigureColour>("ink");
  const [pen, setPen] = useState(penSeen);
  // A laptop (a mouse or trackpad, no touch screen): the pointer always draws; there is no Draw mode.
  const [mouseOnly] = useState(() => typeof window !== "undefined" && !(navigator.maxTouchPoints > 0) && window.matchMedia?.("(pointer: fine)").matches);
  const [drawMode, setDrawMode] = useState(false);
  const [view, setView] = useState({ scale: 1, x: 0, y: 0 });
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [flash, setFlash] = useState("");
  const stageRef = useRef<HTMLDivElement>(null);
  const surfaceRef = useRef<SVGSVGElement>(null);
  const liveRef = useRef<SVGPathElement>(null);
  const live = useRef<{ id: number; points: InkPoint[]; erasing: boolean } | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number; type: string }>());
  const gesture = useRef<{ dist: number; cx: number; cy: number; view: typeof view } | null>(null);
  const lastTap = useRef({ t: 0, x: 0, y: 0 });
  const frame = useRef(0);
  const strokesRef = useRef(strokes);
  strokesRef.current = strokes;
  const viewRef = useRef(view);
  viewRef.current = view;
  const bh = boxHeight(target.w, target.h);
  const viewOnly = isIPhone();
  const fingersDraw = !viewOnly && !pen && drawMode;

  // Fit the picture to the screen (contain), leaving room for the bars.
  useLayoutEffect(() => {
    const fit = () => {
      const stage = stageRef.current;
      if (!stage) return;
      const room = stage.getBoundingClientRect();
      const aspect = target.h > 0 && target.w > 0 ? target.h / target.w : 1;
      let w = Math.max(80, room.width - 24);
      let h = w * aspect;
      if (h > room.height - 24) { h = Math.max(80, room.height - 24); w = h / aspect; }
      setBox({ w: Math.round(w), h: Math.round(h) });
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [target.w, target.h]);

  const commit = useCallback((next: FigureStroke[]) => {
    if (isIPhone()) return;
    const was = strokesRef.current;
    setUndo((stack) => [...stack.slice(-99), was]);
    setRedo([]);
    // Strokes can end faster than React renders (a quick Pencil): keep the ref current at once.
    strokesRef.current = next;
    setStrokes(next);
  }, []);

  const finish = useCallback(() => onDone(strokesRef.current), [onDone]);

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); finish(); }
      if (!isIPhone() && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (event.shiftKey) doRedo(); else doUndo();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });

  function doUndo() {
    if (!undo.length) return;
    setRedo((stack) => [...stack, strokes]);
    setStrokes(undo[undo.length - 1]);
    setUndo(undo.slice(0, -1));
  }
  function doRedo() {
    if (!redo.length) return;
    setUndo((stack) => [...stack, strokes]);
    setStrokes(redo[redo.length - 1]);
    setRedo(redo.slice(0, -1));
  }
  function clearAll() {
    if (!strokes.length) return;
    commit([]);
    setFlash("Cleared · Undo brings it back");
    window.setTimeout(() => setFlash(""), 2600);
  }

  /** Screen point to figure units. */
  function toFigure(clientX: number, clientY: number): [number, number] {
    const rect = surfaceRef.current!.getBoundingClientRect();
    return [((clientX - rect.left) / rect.width) * FIG_W, ((clientY - rect.top) / rect.height) * bh];
  }

  function drawLive() {
    frame.current = 0;
    const path = liveRef.current;
    const stroke = live.current;
    if (!path || !stroke || stroke.erasing) return;
    path.setAttribute("d", strokePath(stroke.points));
    path.setAttribute("stroke-width", String(penWidth(stroke.points, mode === "marker" ? "marker" : "pen")));
  }

  function eraseAt(clientX: number, clientY: number) {
    const [x, y] = toFigure(clientX, clientY);
    const reach = 14 / Math.max(0.5, viewRef.current.scale) * (FIG_W / Math.max(1, box.w)) + 4;
    const keep = strokesRef.current.filter((stroke) => distanceTo(stroke, x, y) > reach + (stroke.t === "marker" ? 11 : 2));
    if (keep.length !== strokesRef.current.length) {
      // One undo step per eraser gesture: the first removal records the history.
      if (!live.current?.points.length) { const was = strokesRef.current; setUndo((stack) => [...stack.slice(-99), was]); setRedo([]); live.current!.points.push([x, y, 0]); }
      strokesRef.current = keep;
      setStrokes(keep);
    }
  }

  function clamp(next: { scale: number; x: number; y: number }) {
    const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, next.scale));
    const limitX = (box.w * (scale - 1)) / 2 + 40;
    const limitY = (box.h * (scale - 1)) / 2 + 40;
    return { scale, x: scale === 1 ? 0 : Math.max(-limitX, Math.min(limitX, next.x)), y: scale === 1 ? 0 : Math.max(-limitY, Math.min(limitY, next.y)) };
  }

  function startsStroke(event: React.PointerEvent) {
    if (viewOnly) return false;
    if (event.pointerType === "pen") return true;
    if (event.pointerType === "mouse") return event.button === 0;
    return fingersDraw && pointers.current.size === 1;
  }

  function onPointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (!viewOnly && event.pointerType === "pen" && !pen) { notePen(); setPen(true); }
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY, type: event.pointerType });
    try { event.currentTarget.setPointerCapture?.(event.pointerId); } catch { /* a synthetic or ended pointer */ }
    const touches = [...pointers.current.values()].filter((p) => p.type === "touch");
    if (touches.length >= 2) {
      // Two fingers: move and zoom. A finger stroke just begun is dropped.
      if (live.current && event.pointerType === "touch") { live.current = null; liveRef.current?.setAttribute("d", ""); }
      const [a, b] = touches;
      gesture.current = { dist: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, view: viewRef.current };
      return;
    }
    if (!live.current && startsStroke(event)) {
      event.preventDefault();
      const erasing = mode === "eraser" || (event.pointerType === "pen" && event.button === 5);
      live.current = { id: event.pointerId, points: [], erasing };
      if (erasing) { live.current.points = []; eraseAt(event.clientX, event.clientY); return; }
      const [x, y] = toFigure(event.clientX, event.clientY);
      live.current.points.push([x, y, event.pointerType === "pen" ? event.pressure || 0.5 : 0.5]);
      drawLive();
      return;
    }
    if (event.pointerType === "touch") {
      // One finger, not drawing: double tap zooms; a drag moves a zoomed figure.
      const now = performance.now();
      if (now - lastTap.current.t < 320 && Math.hypot(event.clientX - lastTap.current.x, event.clientY - lastTap.current.y) < 30) {
        zoomAt(event.clientX, event.clientY, viewRef.current.scale > 1.2 ? 1 : 2.5);
        lastTap.current.t = 0;
      } else lastTap.current = { t: now, x: event.clientX, y: event.clientY };
      gesture.current = { dist: 0, cx: event.clientX, cy: event.clientY, view: viewRef.current };
    }
  }

  function onPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    if (!pointers.current.has(event.pointerId)) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY, type: event.pointerType });
    const stroke = live.current;
    if (stroke && stroke.id === event.pointerId) {
      event.preventDefault();
      const samples = (event.nativeEvent.getCoalescedEvents?.() || []) as PointerEvent[];
      for (const sample of samples.length ? samples : [event.nativeEvent]) {
        if (stroke.erasing) { eraseAt(sample.clientX, sample.clientY); continue; }
        const [x, y] = toFigure(sample.clientX, sample.clientY);
        stroke.points.push([x, y, event.pointerType === "pen" ? sample.pressure || 0.5 : 0.5]);
      }
      if (!frame.current) frame.current = requestAnimationFrame(drawLive);
      return;
    }
    const start = gesture.current;
    if (!start) return;
    const touches = [...pointers.current.values()].filter((p) => p.type === "touch");
    if (touches.length >= 2 && start.dist > 0) {
      const [a, b] = touches;
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const cx = (a.x + b.x) / 2;
      const cy = (a.y + b.y) / 2;
      const scale = start.view.scale * (dist / start.dist);
      setView(clamp({ scale, x: start.view.x + (cx - start.cx), y: start.view.y + (cy - start.cy) }));
    } else if (touches.length === 1 && start.view.scale > 1) {
      setView(clamp({ scale: start.view.scale, x: start.view.x + (event.clientX - start.cx), y: start.view.y + (event.clientY - start.cy) }));
    }
  }

  function onPointerUp(event: React.PointerEvent<HTMLDivElement>) {
    pointers.current.delete(event.pointerId);
    const stroke = live.current;
    if (stroke && stroke.id === event.pointerId) {
      live.current = null;
      if (frame.current) { cancelAnimationFrame(frame.current); frame.current = 0; }
      liveRef.current?.setAttribute("d", "");
      if (!stroke.erasing && stroke.points.length && event.type !== "pointercancel") {
        const points = simplify(stroke.points, 1.5);
        commit([...strokesRef.current, { p: encodeStroke(points), t: mode === "marker" ? "marker" : "pen", c: colour }]);
      }
      return;
    }
    if (pointers.current.size === 0) gesture.current = null;
    else {
      const rest = [...pointers.current.values()][0];
      gesture.current = { dist: 0, cx: rest.x, cy: rest.y, view: viewRef.current };
    }
  }

  function zoomAt(clientX: number, clientY: number, scale: number) {
    const stage = stageRef.current!.getBoundingClientRect();
    const cx = clientX - (stage.left + stage.width / 2);
    const cy = clientY - (stage.top + stage.height / 2);
    const now = viewRef.current;
    const k = scale / now.scale;
    setView(clamp({ scale, x: cx - (cx - now.x) * k, y: cy - (cy - now.y) * k }));
  }

  function onWheel(event: React.WheelEvent) {
    if (!event.ctrlKey && !event.metaKey && viewRef.current.scale === 1) return;
    const scale = viewRef.current.scale * Math.exp(-event.deltaY / 300);
    if (event.ctrlKey || event.metaKey) zoomAt(event.clientX, event.clientY, scale);
    else setView(clamp({ ...viewRef.current, x: viewRef.current.x - event.deltaX, y: viewRef.current.y - event.deltaY }));
  }

  const committed = useMemo(() => strokesMarkup(strokes), [strokes]);
  const liveColour = mode === "marker" ? MARKER : COLOURS[colour];
  const hint = viewOnly ? "Pinch to zoom" : pen ? "Pencil draws · fingers move and zoom" : mouseOnly ? "Draw with the mouse · ⌘/Ctrl + scroll to zoom" : drawMode ? "Finger draws · two fingers move and zoom" : "Tap Draw to write with a finger · pinch to zoom";

  return (
    <div className="figview" data-testid="figure-viewer" role="dialog" aria-label={viewOnly ? "Figure" : "Draw on figure"} data-mode={mode} data-draw={fingersDraw ? "1" : "0"}>
      <div className="figview-top">
        <span className="figview-title">{target.label || "Figure"}</span>
        <span className="figview-hint" data-testid="figure-hint">{hint}</span>
        {!viewOnly && !pen && !mouseOnly ? (
          <button type="button" className={`figview-draw${drawMode ? " on" : ""}`} data-testid="figure-draw" aria-pressed={drawMode} onClick={() => setDrawMode(!drawMode)}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20l4-1 10-10-3-3L5 16l-1 4z" /><path d="M13.5 6.5l3 3" /></svg>
            <span>{drawMode ? "Drawing" : "Draw"}</span>
          </button>
        ) : null}
        <button type="button" className="figview-done" data-testid="figure-done" onClick={finish}>Done</button>
      </div>
      <div
        className="figview-stage"
        ref={stageRef}
        data-testid="figure-stage"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onWheel={onWheel}
        onContextMenu={(event) => event.preventDefault()}
      >
        <div className="figview-paper" style={{ width: box.w, height: box.h, transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }} data-scale={view.scale.toFixed(2)} data-testid="figure-paper">
          <img src={target.src} alt="" draggable={false} />
          <svg ref={surfaceRef} className="figview-ink" data-testid="figure-ink" data-strokes={strokes.length} viewBox={`0 0 ${FIG_W} ${bh}`} preserveAspectRatio="none">
            <g dangerouslySetInnerHTML={{ __html: committed }} />
            <path ref={liveRef} d="" fill="none" stroke={liveColour} strokeLinecap="round" strokeLinejoin="round" opacity={mode === "marker" ? 0.45 : 1} />
          </svg>
        </div>
      </div>
      {flash ? <div className="figview-flash" role="status" data-testid="figure-flash">{flash}</div> : null}
      {!viewOnly ? <div className="figview-tools" role="toolbar" aria-label="Drawing tools">
        <div className="figview-group">
          <Tool label="Pen" id="pen" on={mode === "pen"} onClick={() => setMode("pen")} icon={<path d="M4 20l4-1 10-10-3-3L5 16l-1 4z" />} />
          <Tool label="Marker" id="marker" on={mode === "marker"} onClick={() => setMode("marker")} icon={<><path d="M7 17l-3 3h6l1-1" /><path d="M9 15l7-11 4 3-8 10z" /></>} />
          <Tool label="Eraser" id="eraser" on={mode === "eraser"} onClick={() => setMode("eraser")} icon={<><path d="M16 4l5 5-9 9H7l-3-3z" /><path d="M10 20h10" /></>} />
        </div>
        <div className="figview-group figview-colours" aria-label="Colour">
          {(Object.keys(COLOURS) as FigureColour[]).map((name) => (
            <button key={name} type="button" className={`figview-colour${colour === name ? " on" : ""}`} data-testid={`figure-colour-${name}`} aria-label={name === "ink" ? "Black ink" : name === "red" ? "Red" : "Blue"} aria-pressed={colour === name} onClick={() => { setColour(name); if (mode === "eraser") setMode("pen"); }}>
              <span style={{ background: COLOURS[name] }} />
            </button>
          ))}
        </div>
        <div className="figview-group">
          <Tool label="Undo" id="undo" disabled={!undo.length} onClick={doUndo} icon={<path d="M9 14L4 9l5-5M4 9h10a6 6 0 010 12h-3" />} />
          <Tool label="Redo" id="redo" disabled={!redo.length} onClick={doRedo} icon={<path d="M15 14l5-5-5-5M20 9H10a6 6 0 000 12h3" />} />
          <Tool label="Clear" id="clear" disabled={!strokes.length} onClick={clearAll} icon={<><path d="M5 7h14M10 11v6M14 11v6" /><path d="M6 7l1 13h10l1-13M9 7V4h6v3" /></>} />
        </div>
      </div> : null}
    </div>
  );
}

function Tool({ label, id, on, disabled, onClick, icon }: { label: string; id: string; on?: boolean; disabled?: boolean; onClick: () => void; icon: React.ReactNode }) {
  return (
    <button type="button" className={`figview-tool${on ? " on" : ""}`} data-testid={`figure-${id}`} aria-label={label} title={label} aria-pressed={on === undefined ? undefined : on} disabled={disabled} onClick={onClick}>
      <svg viewBox="0 0 24 24" aria-hidden="true">{icon}</svg>
    </button>
  );
}
