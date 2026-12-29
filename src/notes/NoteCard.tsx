import { useEffect, useRef, useState, type CSSProperties } from "react";

export type NoteView = { width: number; height: number; visible: number; top: number; keyboard: number };

export function noteCardBounds(view: NoteView) {
  const keyboardOpen = view.keyboard > 80;
  const wide = view.width > 600;
  const gap = keyboardOpen || view.visible < 500 ? 10 : wide ? 44 : 36;
  const bottom = view.keyboard + gap;
  const top = view.top + 12;
  const max = Math.max(120, Math.floor(view.height - bottom - top));
  const min = Math.min(260, max);
  return { min, max, bottom, defaultHeight: Math.round(view.height / 2) };
}

export function clampNoteHeight(height: number, view: NoteView): number {
  const { min, max } = noteCardBounds(view);
  return Math.round(Math.min(max, Math.max(min, height)));
}

function readView(): NoteView {
  if (typeof window === "undefined") return { width: 390, height: 844, visible: 844, top: 0, keyboard: 0 };
  const vv = window.visualViewport;
  const height = window.innerHeight;
  const visible = vv?.height || height;
  const top = Math.max(0, vv?.offsetTop || 0);
  return { width: window.innerWidth, height, visible, top, keyboard: Math.max(0, height - visible - top) };
}

export function isDesktopNote(): boolean {
  if (typeof window === "undefined") return false;
  return window.innerWidth > 600 && !window.matchMedia("(pointer: coarse)").matches;
}

/** The card opens at half the screen; dragging its top-right grip changes its height. */
export function useNoteCard(active: boolean) {
  const [view, setView] = useState(readView);
  const [chosen, setChosen] = useState<number | null>(null);
  const drag = useRef<{ id: number; y: number; height: number } | null>(null);

  useEffect(() => {
    if (!active) { setChosen(null); drag.current = null; return; }
    const update = () => setView(readView());
    update();
    const vv = window.visualViewport;
    window.addEventListener("resize", update);
    window.addEventListener("orientationchange", update);
    vv?.addEventListener("resize", update);
    vv?.addEventListener("scroll", update);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("orientationchange", update);
      vv?.removeEventListener("resize", update);
      vv?.removeEventListener("scroll", update);
    };
  }, [active]);

  const bounds = noteCardBounds(view);
  const height = clampNoteHeight(chosen ?? bounds.defaultHeight, view);
  const current = useRef({ view, height });
  current.current = { view, height };

  const end = (id: number) => { if (drag.current?.id === id) drag.current = null; };
  const grip = (
    <div
      className="note-resize"
      data-testid="note-resize"
      data-drag=""
      role="separator"
      aria-orientation="horizontal"
      aria-label="Resize note card"
      aria-valuemin={bounds.min}
      aria-valuemax={bounds.max}
      aria-valuenow={height}
      tabIndex={0}
      title="Drag to resize"
      onPointerDown={(event) => {
        event.stopPropagation();
        if (event.pointerType === "mouse" && event.button !== 0) return;
        event.preventDefault();
        drag.current = { id: event.pointerId, y: event.clientY, height: current.current.height };
        try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* pointer ended */ }
      }}
      onPointerMove={(event) => {
        const d = drag.current;
        if (!d || d.id !== event.pointerId) return;
        event.preventDefault();
        event.stopPropagation();
        setChosen(clampNoteHeight(d.height + d.y - event.clientY, current.current.view));
      }}
      onPointerUp={(event) => { event.stopPropagation(); end(event.pointerId); }}
      onPointerCancel={(event) => end(event.pointerId)}
      onLostPointerCapture={(event) => end(event.pointerId)}
      onKeyDown={(event) => {
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        event.preventDefault();
        event.stopPropagation();
        setChosen(clampNoteHeight(current.current.height + (event.key === "ArrowUp" ? 32 : -32), current.current.view));
      }}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M22 8 8 22"/><path d="M22 14 14 22"/><path d="M22 20 20 22"/></svg>
    </div>
  );
  const style = { "--note-height": `${height}px`, "--note-bottom": `${bounds.bottom}px` } as CSSProperties;
  return { style, grip };
}
