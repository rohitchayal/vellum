import { DataSection } from "../sync/DataSection";
import { useEffect, useRef, useState } from "react";
import { setDisplay, useDisplay } from "../display";
import { isIPad } from "../device";
import { setTurnStyle, turnStyle, type TurnStyle } from "./turnStyle";
import type { Settings } from "../storage/db";
import {
  FONTS, FONT_ORDER, MARGINS, MARGIN_ORDER, SIZE_MAX, SIZE_MIN, SPACING, SPACING_ORDER, THEMES, THEME_ORDER,
  clampSize, pickTheme, type ReadingPrefs,
} from "./prefs";

/**
 * Text and display: brightness (in-app dimming), theme, size, font, spacing, margins,
 * justification. Everything applies as you touch it. A sheet from the bottom on phones,
 * a card under the Aa button on iPad and desktop; swipe down, tap outside or Esc to close.
 */
export function SettingsPanel({ settings, prefs, onChange, onClose }: { settings: Settings; prefs: ReadingPrefs; onChange: (next: Settings) => void; onClose: () => void }) {
  const display = useDisplay();
  const panel = useRef<HTMLElement>(null);
  const drag = useRef<{ y: number; id: number; t: number } | null>(null);
  const [dy, setDy] = useState(0);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const set = (patch: Partial<Settings>) => onChange({ ...settings, ...patch });
  // How a swipe turns the page: kept on this device (a phone and an iPad can differ).
  const [turn, setTurn] = useState<TurnStyle>(turnStyle);
  const touchScreen = typeof window !== "undefined" && (isIPad() || Boolean(window.matchMedia?.("(pointer: coarse)").matches) || navigator.maxTouchPoints > 1);
  const size = prefs.fontSize;

  // Swipe down on the handle or the header to dismiss.
  const grab = {
    onPointerDown: (event: React.PointerEvent) => {
      if ((event.target as HTMLElement).closest("button, input")) return;
      drag.current = { y: event.clientY, id: event.pointerId, t: performance.now() };
      try { (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId); } catch { /* synthetic */ }
    },
    onPointerMove: (event: React.PointerEvent) => {
      if (drag.current?.id !== event.pointerId) return;
      setDy(Math.max(0, event.clientY - drag.current.y));
    },
    onPointerUp: (event: React.PointerEvent) => {
      if (drag.current?.id !== event.pointerId) return;
      const moved = event.clientY - drag.current.y;
      const speed = moved / Math.max(1, performance.now() - drag.current.t);
      drag.current = null;
      if (moved > 70 || (moved > 24 && speed > 0.6)) onClose();
      else setDy(0);
    },
    onPointerCancel: () => { drag.current = null; setDy(0); },
  };

  return (
    <>
      <div className="settings-backdrop" data-testid="settings-backdrop" onPointerDown={(event) => { event.preventDefault(); onClose(); }} />
      <section ref={panel} className="settings" data-sheet="" role="dialog" aria-label="Text and display" data-testid="settings" style={dy ? { transform: `translateY(${dy}px)`, transition: "none" } : undefined}>
        <div className="settings-grab" {...grab} data-testid="settings-grab" aria-hidden="true"><i /></div>
        <header className="settings-head" {...grab}>
          <span className="kicker">Text and display</span>
          <button type="button" className="quiet" onClick={onClose}>Done</button>
        </header>

        <div className="set-row">
          <span className="sun small" aria-hidden="true" />
          <input type="range" min={0} max={100} step={1} value={display.brightness} aria-label="Brightness" aria-valuetext={`${display.brightness}%`}
            onChange={(event) => setDisplay({ brightness: Number(event.target.value) })} style={{ "--fill": `${display.brightness}%` } as React.CSSProperties} />
          <span className="sun" aria-hidden="true" />
          <output className="set-value" data-testid="brightness-value">{display.brightness}%</output>
        </div>
        <div className="set-row warm-row">
          <span className="set-label">Warm</span>
          <input type="range" min={0} max={100} step={1} value={display.warmth} aria-label="Warmth" aria-valuetext={`${display.warmth}%`}
            onChange={(event) => setDisplay({ warmth: Number(event.target.value) })} style={{ "--fill": `${display.warmth}%` } as React.CSSProperties} />
          <output className="set-value">{display.warmth ? `${display.warmth}%` : "Off"}</output>
        </div>

        <div className="themes" role="radiogroup" aria-label="Theme">
          {THEME_ORDER.map((id) => {
            const theme = THEMES[id];
            return (
              <button key={id} type="button" role="radio" aria-checked={prefs.theme === id} aria-label={theme.label} className={prefs.theme === id ? "theme on" : "theme"}
                style={{ background: theme.paper, color: theme.read, borderColor: theme.line }} onClick={() => onChange(pickTheme(settings, id))}>
                <span>Aa</span>
                <small>{theme.label}</small>
              </button>
            );
          })}
        </div>
        <label className="set-toggle">
          <span>Paper grain</span>
          <input type="checkbox" role="switch" checked={Boolean(settings.grain)} aria-label="Paper grain" data-testid="grain-toggle"
            onChange={(event) => set({ grain: event.target.checked })} />
        </label>
        <label className="set-toggle">
          <span>Match system (day / night)</span>
          <input type="checkbox" role="switch" checked={Boolean(settings.auto)} aria-label="Match system appearance"
            onChange={(event) => set(event.target.checked
              ? { auto: true, dayTheme: (THEMES[settings.theme]?.night || THEMES[settings.theme]?.dim) ? settings.dayTheme || "light" : settings.theme, nightTheme: (THEMES[settings.theme]?.night || THEMES[settings.theme]?.dim) ? settings.theme : settings.nightTheme || "dark" }
              : { auto: false, theme: prefs.theme })} />
        </label>

        {touchScreen ? (
          <div className="segs one">
            <div className="seg-wrap"><span className="seg-cap" aria-hidden="true">Page turn</span>
            <div className="seg" role="radiogroup" aria-label="Page turn">
              {(["curl", "slide"] as TurnStyle[]).map((id) => (
                <button key={id} type="button" role="radio" aria-checked={turn === id} className={turn === id ? "on" : ""} data-testid={`turn-${id}`}
                  onClick={() => { setTurnStyle(id); setTurn(id); }}>{id === "curl" ? "Curl" : "Slide"}</button>
              ))}
            </div></div>
          </div>
        ) : null}
        {prefs.margin ? <p className="set-locked" data-testid="margin-locked">Margin mode keeps one text size and layout so your handwriting stays where you wrote it. Turn it off to change them.</p> : null}
        <fieldset className="set-lockable" disabled={Boolean(prefs.margin)} data-testid="text-controls">
        <div className="set-row size-row">
          <button type="button" className="step" aria-label="Smaller text" disabled={size <= SIZE_MIN} onClick={() => set({ fontSize: clampSize(size - 1) })}><span style={{ fontSize: 13 }}>A</span></button>
          <input type="range" min={SIZE_MIN} max={SIZE_MAX} step={1} value={size} aria-label="Text size" aria-valuetext={`${size} pixels`}
            onChange={(event) => set({ fontSize: clampSize(Number(event.target.value)) })} style={{ "--fill": `${((size - SIZE_MIN) / (SIZE_MAX - SIZE_MIN)) * 100}%` } as React.CSSProperties} />
          <button type="button" className="step" aria-label="Larger text" disabled={size >= SIZE_MAX} onClick={() => set({ fontSize: clampSize(size + 1) })}><span style={{ fontSize: 22 }}>A</span></button>
          <output className="set-value" data-testid="size-value">{size}</output>
        </div>

        <div className="fonts" role="radiogroup" aria-label="Font">
          {FONT_ORDER.map((id) => (
            <button key={id} type="button" role="radio" aria-checked={prefs.font === id} className={prefs.font === id ? "font on" : "font"} onClick={() => set({ font: id })} style={{ fontFamily: FONTS[id].stack }}>
              <span>{FONTS[id].label}</span>
              <small>{FONTS[id].note}</small>
            </button>
          ))}
        </div>

        <div className="segs">
          <div className="seg-wrap"><span className="seg-cap" aria-hidden="true">Spacing</span>
          <div className="seg" role="radiogroup" aria-label="Line spacing">
            {SPACING_ORDER.map((id) => (
              <button key={id} type="button" role="radio" aria-checked={prefs.spacing === id} aria-label={`${SPACING[id].label} line spacing`} title={SPACING[id].label} className={prefs.spacing === id ? "on" : ""} onClick={() => set({ spacing: id })}>
                <svg viewBox="0 0 20 16" aria-hidden="true">{[0, 1, 2].map((line) => <rect key={line} x="2" width="16" height="1.5" rx=".75" y={1.5 + line * (2.8 + SPACING_ORDER.indexOf(id))} />)}</svg>
              </button>
            ))}
          </div>
          </div>
          <div className="seg-wrap"><span className="seg-cap" aria-hidden="true">Margins</span>
          <div className="seg" role="radiogroup" aria-label="Margins">
            {MARGIN_ORDER.map((id) => (
              <button key={id} type="button" role="radio" aria-checked={prefs.margins === id} aria-label={`${MARGINS[id].label} margins`} title={`${MARGINS[id].label} margins`} className={prefs.margins === id ? "on" : ""} onClick={() => set({ margins: id })}>
                <svg viewBox="0 0 20 16" aria-hidden="true">{[0, 1, 2, 3].map((line) => { const pad = 1 + MARGIN_ORDER.indexOf(id) * 2.5; return <rect key={line} x={pad} width={20 - pad * 2} height="1.6" rx=".8" y={2 + line * 3.4} />; })}</svg>
              </button>
            ))}
          </div>
          </div>
        </div>

        <label className="set-toggle">
          <span>Justify text</span>
          <input type="checkbox" role="switch" checked={prefs.justify} aria-label="Justify text" onChange={(event) => set({ justify: event.target.checked })} />
        </label>
        <label className="set-toggle">
          <span>Hyphenation</span>
          <input type="checkbox" role="switch" checked={prefs.hyphens} aria-label="Hyphenation" onChange={(event) => set({ hyphens: event.target.checked })} />
        </label>
        </fieldset>
        <DataSection />
        <button type="button" className="quiet set-reset" disabled={Boolean(prefs.margin)} onClick={() => onChange({ ...settings, fontSize: 20, font: "newsreader", spacing: "normal", margins: "normal", justify: false, hyphens: true })}>Reset text</button>
      </section>
    </>
  );
}
