import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type PointerEvent as ReactPointerEvent, type CSSProperties } from "react";
import { decodeStroke, encodeStroke, inkBounds, simplify, strokePath, strokeWidth, type Ink, type InkPoint } from "../../shared/ink";
import { mergeNoteInk, type NoteInk } from "../../shared/noteInk";
import { isIPad } from "../device";
import { notePen } from "../ink/Ink";
import { getHighlight } from "../storage/db";
import { COMMENT_CHANGED, closeNoteInk, noteOcrStatus, rememberNoteInk, saveNoteInk, transcribeNoteInk, type CommentChange } from "./comments";
import { Dictation } from "./Dictation";

/** Original handwriting, cropped to its strokes and scaled down only when wider than the card. */
export function NoteInkDrawing({ ink, live, overlay = false }: { ink: Pick<Ink, "strokes"> & { text?: string }; live?: InkPoint[] | null; overlay?: boolean }) {
  const strokes = ink.strokes.map(decodeStroke);
  if (live?.length) strokes.push(live);
  const paths = strokes.map((stroke, i) => <path key={i} d={strokePath(stroke)} strokeWidth={strokeWidth(stroke)} />);
  if (overlay) return <svg className="note-ink-live" aria-hidden="true">{paths}</svg>;
  const points = strokes.flat();
  if (!points.length) return null;
  const pad = 5;
  const x = Math.min(...points.map((p) => p[0])) - pad;
  const y = Math.min(...points.map((p) => p[1])) - pad;
  const w = Math.max(...points.map((p) => p[0])) - x + pad;
  const h = Math.max(...points.map((p) => p[1])) - y + pad;
  return (
    <svg className="note-ink-drawing" viewBox={`${x} ${y} ${w} ${h}`} width={w} height={h} style={{ aspectRatio: `${w} / ${h}` }} role="img" aria-label={ink.text ? `Handwritten: ${ink.text}` : "Handwritten note"}>
      {paths}
    </svg>
  );
}

export function useNoteOcrStatus(id: string) {
  const [, force] = useState(0);
  useEffect(() => {
    const on = (event: Event) => { if ((event as CustomEvent).detail?.id === id) force((n) => n + 1); };
    window.addEventListener("vellum:note-ocr", on);
    return () => window.removeEventListener("vellum:note-ocr", on);
  }, [id]);
  return noteOcrStatus(id);
}

/** Saved comment handwriting, shown below the typed comment. */
export function SavedNoteInk({ id, blocks }: { id: string; blocks?: NoteInk[] }) {
  const status = useNoteOcrStatus(id);
  if (!blocks?.length) return null;
  const pending = blocks.some((b) => !b.transcribed);
  return (
    <div className="note-ink-saved" data-testid="note-ink">
      {blocks.map((b) => <NoteInkDrawing key={b.id} ink={b} />)}
      {pending ? (
        <div className="note-ink-status" role="status">
          {status === "reading" ? "Reading handwriting…" :
            blocks.some((b) => b.closed && !b.transcribed) ? <>Handwriting kept (not transcribed). <button type="button" onClick={(event) => { event.stopPropagation(); void transcribeNoteInk(id); }}>Try again</button></> :
            null}
        </div>
      ) : null}
    </div>
  );
}

type Active = {
  id: string;
  pointer?: number;
  points: InkPoint[];
  block: NoteInk;
  /** Drawn over an empty text field; moves below the text when the note closes. */
  overlay: boolean;
  /** Offset from the lower surface when the Pencil started above it. */
  mapped: { x: number; y: number } | null;
  originX: number;
  originY: number;
};

function makeBlock(previous: NoteInk, strokes: string[]): NoteInk {
  const b = inkBounds({ strokes });
  return { ...previous, w: Math.ceil((b?.x || 0) + (b?.w || 0) + 4), h: Math.ceil((b?.y || 0) + (b?.h || 0) + 4), strokes, updatedAt: Date.now() };
}

const pendingClose = new Map<string, ReturnType<typeof setTimeout>>();

export function NoteComposer({ id, value, ink, card, children, onInkStart }: {
  id: string;
  value: string;
  ink?: NoteInk[];
  card: boolean;
  children: ReactNode;
  onInkStart?: () => void;
}) {
  const pencil = isIPad();
  const root = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const textArea = useRef<HTMLDivElement>(null);
  const lower = useRef<HTMLDivElement>(null);
  const [blocks, setBlocks] = useState<NoteInk[]>(ink || []);
  const blocksRef = useRef(blocks);
  const active = useRef<Active | null>(null);
  const [, redraw] = useState(0);
  const [error, setError] = useState("");
  const chain = useRef<Promise<void>>(Promise.resolve());
  const valueRef = useRef(value);
  valueRef.current = value;

  function merge(next: NoteInk[] | undefined) {
    const merged = mergeNoteInk(blocksRef.current, next);
    blocksRef.current = merged;
    setBlocks(merged);
  }

  useEffect(() => { if (ink?.length) merge(ink); }, [ink]);
  useEffect(() => {
    let alive = true;
    const on = (event: Event) => {
      const item = (event as CustomEvent<CommentChange>).detail.item;
      if (item.id === id && item.noteInk) merge(item.noteInk);
    };
    window.addEventListener(COMMENT_CHANGED, on);
    void getHighlight(id).then((row) => { if (alive && row?.noteInk) merge(row.noteInk); });
    return () => { alive = false; window.removeEventListener(COMMENT_CHANGED, on); };
  }, [id]);

  function persist(block: NoteInk) {
    merge([block]);
    chain.current = chain.current.then(async () => {
      try {
        await saveNoteInk(id, block);
        setError("");
      } catch {
        setError("Handwriting couldn't be saved yet. It will be saved again automatically.");
      }
    });
  }

  function finishStroke() {
    const a = active.current;
    if (!a || a.pointer === undefined) return;
    const points = a.points;
    a.pointer = undefined;
    a.points = [];
    if (points.length) {
      a.block = makeBlock(a.block, [...a.block.strokes, encodeStroke(simplify(points))]);
      persist(a.block);
    }
    redraw((n) => n + 1);
  }

  function closeWriting() {
    finishStroke();
    const ids = blocksRef.current.filter((b) => !b.closed).map((b) => b.id);
    active.current = null;
    if (!ids.length) return;
    const saved = chain.current;
    return saved.then(() => closeNoteInk(id, ids));
  }

  function down(event: ReactPointerEvent<HTMLDivElement>) {
    if (!pencil || event.pointerType !== "pen") return;
    const target = event.target as Element;
    if (target.closest("button, a, .note-dictation-status")) return;
    event.preventDefault();
    event.stopPropagation();
    if (active.current?.pointer !== undefined) return;
    notePen();
    const focused = document.activeElement as HTMLElement | null;
    if (focused && root.current?.contains(focused) && focused.matches("textarea, input")) focused.blur();
    onInkStart?.();

    let a = active.current;
    if (a && blocksRef.current.find((b) => b.id === a!.id)?.closed) a = null;
    if (!a) {
      const overlay = !valueRef.current.trim() && blocksRef.current.length === 0;
      const blockId = crypto.randomUUID();
      a = { id: blockId, points: [], overlay, mapped: null, block: { id: blockId, w: 0, h: 0, strokes: [], createdAt: Date.now() }, originX: 0, originY: 0 };
      active.current = a;
    }
    if (a.overlay && valueRef.current.trim()) {
      // Typed or dictated text arrived: the earlier writing is shown below it.
      a.overlay = false;
    }

    const surface = a.overlay ? textArea.current : lower.current;
    const fallback = scroll.current;
    if (!surface && !fallback) return;
    const container = fallback!.getBoundingClientRect();

    if (a.overlay && surface) {
      const rect = surface.getBoundingClientRect();
      a.originX = rect.left;
      a.originY = rect.top;
    } else {
      const rect = surface?.getBoundingClientRect();
      const inside = rect && event.clientY >= rect.top - 4 && event.clientY <= rect.bottom + 4;
      if (!a.mapped && !inside) {
        // Started over existing text or ink: write the new stroke in the area below everything.
        const bounds = inkBounds(a.block);
        a.mapped = { x: 0, y: event.clientY - (bounds ? bounds.y + bounds.h + 12 : 12) - (rect?.top ?? container.bottom) };
      }
      if (a.mapped) {
        a.originX = rect?.left ?? container.left;
        a.originY = (rect?.top ?? container.bottom) + a.mapped.y;
      } else {
        a.originX = rect!.left;
        a.originY = rect!.top;
      }
    }

    a.pointer = event.pointerId;
    a.points = [[event.clientX - a.originX, event.clientY - a.originY, event.pressure || 0.5]];
    try { root.current?.setPointerCapture(event.pointerId); } catch { /* synthetic or finished pointer */ }
    redraw((n) => n + 1);
  }

  function move(event: ReactPointerEvent<HTMLDivElement>) {
    const a = active.current;
    if (!a || a.pointer !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    const samples = event.nativeEvent.getCoalescedEvents?.() || [];
    for (const sample of samples.length ? samples : [event.nativeEvent]) {
      a.points.push([sample.clientX - a.originX, sample.clientY - a.originY, sample.pressure || 0.5]);
    }
    redraw((n) => n + 1);
  }

  function up(event: ReactPointerEvent<HTMLDivElement>) {
    const a = active.current;
    if (!a || a.pointer !== event.pointerId) return;
    event.stopPropagation();
    finishStroke();
  }

  const a = active.current;
  const overlay = Boolean(a?.overlay && !value.trim());

  useLayoutEffect(() => {
    const container = scroll.current;
    if (!container || !card) return;
    const ta = container.querySelector("textarea");
    if (!ta) return;
    if (blocks.length && !overlay) {
      ta.style.height = "auto";
      ta.style.height = `${Math.max(64, ta.scrollHeight)}px`;
    }
  }, [blocks.length, value, card, overlay]);

  const latest = useRef({ finishStroke, closeWriting });
  latest.current = { finishStroke, closeWriting };

  useEffect(() => {
    const node = root.current;
    if (!node) return;
    // Prevent iPad Scribble from turning Pencil writing into text. Finger touches keep their normal behavior.
    const touch = (event: TouchEvent) => {
      if (!pencil) return;
      const touches = Array.from(event.changedTouches) as (Touch & { touchType?: string })[];
      const target = event.target as Element | null;
      if (target?.closest("button")) return;
      if (touches.some((t) => t.touchType === "stylus") && event.cancelable) event.preventDefault();
    };
    const mouse = (event: MouseEvent) => {
      if (active.current?.pointer !== undefined) event.preventDefault();
    };
    node.addEventListener("touchstart", touch, { passive: false });
    node.addEventListener("touchmove", touch, { passive: false });
    node.addEventListener("mousedown", mouse);
    const hide = () => {
      const a = active.current;
      if (!a) return;
      latest.current.finishStroke();
      if (a.block.strokes.length) rememberNoteInk(id, a.block);
    };
    const visibility = () => { if (document.visibilityState === "hidden") hide(); };
    window.addEventListener("pagehide", hide);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      node.removeEventListener("touchstart", touch);
      node.removeEventListener("touchmove", touch);
      node.removeEventListener("mousedown", mouse);
      window.removeEventListener("pagehide", hide);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [id, pencil]);

  useEffect(() => {
    const pending = pendingClose.get(id);
    if (pending) { clearTimeout(pending); pendingClose.delete(id); }
    return () => {
      latest.current.finishStroke();
      const ids = blocksRef.current.filter((b) => !b.closed).map((b) => b.id);
      if (!ids.length) return;
      const saved = chain.current;
      // React's development remount should not close a note that is still open.
      const t = setTimeout(() => {
        pendingClose.delete(id);
        void saved.then(() => closeNoteInk(id, ids));
      }, 0);
      pendingClose.set(id, t);
    };
  }, [id]);

  // Leaving the expanded card (for example with Return) also finishes its handwriting.
  const wasCard = useRef(card);
  useEffect(() => {
    if (wasCard.current && !card) void latest.current.closeWriting();
    wasCard.current = card;
  }, [card]);

  const previous = overlay ? [] : blocks.filter((b) => b.id !== a?.id);
  const showLower = pencil && !overlay && (blocks.length > 0 || Boolean(value.trim()));
  const activeBounds = a && !overlay ? (() => {
    const pts = [...a.block.strokes.flatMap(decodeStroke), ...a.points];
    return pts.length ? Math.max(...pts.map((p) => p[1])) : 0;
  })() : 0;

  return (
    <div
      ref={root}
      className={`pop-composer note-composer${card ? " in-card" : " compact"}${blocks.length && !overlay ? " has-ink" : ""}${overlay ? " writing-overlay" : ""}`}
      data-testid="note-composer"
      onPointerDownCapture={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onLostPointerCapture={up}
    >
      <div className="note-field-scroll" ref={scroll}>
        <div className="note-text-area" ref={textArea}>
          {children}
          {overlay && a ? <NoteInkDrawing overlay ink={{ strokes: a.block.strokes }} live={a.points} /> : null}
        </div>
        {previous.length ? (
          <div className="note-ink-below" data-testid="note-ink">
            {previous.map((b) => <div className="note-ink-block" key={b.id}><NoteInkDrawing ink={b} /></div>)}
            <NoteInkStatus id={id} blocks={blocks} />
          </div>
        ) : null}
        {showLower ? (
          <div className={`note-ink-new${previous.length ? " after-ink" : ""}`} ref={lower} data-testid="note-ink-new" style={{ minHeight: Math.max(card ? 120 : 72, activeBounds + 24) }}>
            {a ? <NoteInkDrawing overlay ink={{ strokes: a.block.strokes }} live={a.points} /> : null}
          </div>
        ) : null}
      </div>
      <Dictation id={id} onStart={onInkStart} />
      {error ? <div className="note-save-error" role="alert">{error}</div> : null}
    </div>
  );
}

function NoteInkStatus({ id, blocks }: { id: string; blocks: NoteInk[] }) {
  const status = useNoteOcrStatus(id);
  if (!blocks.some((b) => b.closed && !b.transcribed)) return null;
  return <div className="note-ink-status" role="status">
    {status === "reading" ? "Reading handwriting…" : <>Handwriting kept (not transcribed). <button type="button" onPointerDown={(event) => event.preventDefault()} onClick={() => void transcribeNoteInk(id)}>Try again</button></>}
  </div>;
}
