import { useEffect, useRef, useState } from "react";
import { COLOURS, type FigureColour } from "../../shared/figures";
import type { MarginTools } from "./controller";

/**
 * Margin mode's pen controls. Collapsed, a 44px floating circle sits over the page and does not take
 * layout space, so the bottom of the page stays writable. Tap it to open the full pen bar.
 */
export function MarginToolbar({ tools, onTools, canUndo, canRedo, onPage, showDraw, hint, onUndo, onRedo, onClear, onText, textLocked }: {
  tools: MarginTools;
  onTools: (next: MarginTools) => void;
  canUndo: boolean;
  canRedo: boolean;
  /** Notes on the page on screen (Clear page needs one). */
  onPage: number;
  showDraw: boolean;
  hint: string;
  onUndo: () => void;
  onRedo: () => void;
  onClear: () => void;
  /** Margin mode's text for this book (size and spacing; locked once it has notes). */
  onText?: () => void;
  textLocked?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const set = (patch: Partial<MarginTools>) => onTools({ ...tools, ...patch });
  const colour = tools.colour === "ink" ? "var(--read)" : COLOURS[tools.colour];

  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", onDown, true);
    const docs = [...document.querySelectorAll("iframe")].map((frame) => frame.contentDocument).filter((doc): doc is Document => Boolean(doc));
    for (const doc of docs) doc.addEventListener("pointerdown", onDown, true);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      for (const doc of docs) doc.removeEventListener("pointerdown", onDown, true);
    };
  }, [open]);

  const pick = (patch: Partial<MarginTools>) => {
    set(patch);
    setOpen(false);
  };

  return (
    <div ref={root} className={`margin-tools${open ? " open" : ""}`} role="toolbar" aria-label="Margin pen" data-testid="margin-tools" data-tool={tools.tool} data-draw={tools.draw ? "1" : "0"} data-open={open ? "1" : "0"}>
      {!open ? (
        <button type="button" className="margin-fab" data-testid="margin-fab" aria-label="Margin tools" aria-expanded="false" onClick={() => setOpen(true)}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            {tools.tool === "marker" ? <><path d="M7 17l-3 3h6l1-1" /><path d="M9 15l7-11 4 3-8 10z" /></>
              : tools.tool === "eraser" ? <><path d="M16 4l5 5-9 9H7l-3-3z" /><path d="M10 20h10" /></>
              : <path d="M4 20l4-1 10-10-3-3L5 16l-1 4z" />}
          </svg>
          <span className="margin-fab-colour" style={{ background: colour }} />
        </button>
      ) : (
        <>
          <span className="margin-hint" data-testid="margin-hint">{hint}</span>
          <div className="figview-tools margin-bar">
            <button type="button" className="margin-collapse" data-testid="margin-collapse" aria-label="Collapse margin tools" onClick={() => setOpen(false)}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
            </button>
            {onText ? (
              <div className="figview-group">
                <button type="button" className="margin-text-btn" data-testid="margin-text" aria-label={textLocked ? "Margin text (locked by your notes)" : "Margin text size and spacing"} onClick={onText}>
                  <span style={{ fontFamily: "Newsreader, Georgia, serif", fontSize: 17 }}>Aa</span>{textLocked ? <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2"><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 018 0v3" /></svg> : null}
                </button>
              </div>
            ) : null}
            {showDraw ? (
              <div className="figview-group">
                <button type="button" className={`figview-draw${tools.draw ? " on" : ""}`} data-testid="margin-draw" aria-pressed={tools.draw} aria-label={tools.draw ? "Drawing with a finger or the mouse (tap to stop)" : "Draw with a finger or the mouse"} onClick={() => pick({ draw: !tools.draw })}>
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 11.5V5.2a1.6 1.6 0 013.2 0v5.6" /><path d="M12.2 10.2V8.6a1.6 1.6 0 013.2 0v2.2" /><path d="M15.4 10.9a1.6 1.6 0 013.2 0v3.4a6 6 0 01-6 6h-.9a5.2 5.2 0 01-4.3-2.3L5 14.6a1.5 1.5 0 012.3-1.9L9 14.4" /></svg>
                  <span>{tools.draw ? "Drawing" : "Draw"}</span>
                </button>
              </div>
            ) : null}
            <div className="figview-group">
              <Tool label="Pen" id="pen" on={tools.tool === "pen"} onClick={() => pick({ tool: "pen" })} icon={<path d="M4 20l4-1 10-10-3-3L5 16l-1 4z" />} />
              <Tool label="Marker" id="marker" on={tools.tool === "marker"} onClick={() => pick({ tool: "marker" })} icon={<><path d="M7 17l-3 3h6l1-1" /><path d="M9 15l7-11 4 3-8 10z" /></>} />
              <Tool label="Eraser" id="eraser" on={tools.tool === "eraser"} onClick={() => pick({ tool: "eraser" })} icon={<><path d="M16 4l5 5-9 9H7l-3-3z" /><path d="M10 20h10" /></>} />
            </div>
            <div className="figview-group figview-colours" aria-label="Colour">
              {(Object.keys(COLOURS) as FigureColour[]).map((name) => (
                <button key={name} type="button" className={`figview-colour${tools.colour === name ? " on" : ""}`} data-testid={`margin-colour-${name}`} aria-label={name === "ink" ? "Ink" : name === "red" ? "Red" : "Blue"} aria-pressed={tools.colour === name}
                  onClick={() => pick({ colour: name, tool: tools.tool === "eraser" ? "pen" : tools.tool })}>
                  <span className={name === "ink" ? "ink-swatch" : undefined} style={{ background: name === "ink" ? undefined : COLOURS[name] }} />
                </button>
              ))}
            </div>
            <div className="figview-group">
              <Tool label="Undo" id="undo" disabled={!canUndo} onClick={() => { onUndo(); setOpen(false); }} icon={<path d="M9 14L4 9l5-5M4 9h10a6 6 0 010 12h-3" />} />
              <Tool label="Redo" id="redo" disabled={!canRedo} onClick={() => { onRedo(); setOpen(false); }} icon={<path d="M15 14l5-5-5-5M20 9H10a6 6 0 000 12h3" />} />
              <Tool label="Clear page" id="clear" disabled={!onPage} onClick={() => { onClear(); setOpen(false); }} icon={<><path d="M5 7h14M10 11v6M14 11v6" /><path d="M6 7l1 13h10l1-13M9 7V4h6v3" /></>} />
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function Tool({ label, id, on, disabled, onClick, icon }: { label: string; id: string; on?: boolean; disabled?: boolean; onClick: () => void; icon: React.ReactNode }) {
  return (
    <button type="button" className={`figview-tool${on ? " on" : ""}`} data-testid={`margin-${id}`} aria-label={label} title={label} aria-pressed={on === undefined ? undefined : on} disabled={disabled} onClick={onClick}>
      <svg viewBox="0 0 24 24" aria-hidden="true">{icon}</svg>
    </button>
  );
}
