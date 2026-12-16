import { useEffect, useState, useSyncExternalStore } from "react";
import { chromeVars, fontFaces, THEMES, type ThemeName } from "./reader/prefs";

/**
 * In-app brightness, Kindle style, only while the reader is open (not the library,
 * Vault, or Highlights list). The web cannot change the screen's backlight, so this
 * only ever dims: a black layer over the reader, with pointer-events off so taps,
 * selection and Apple Pencil go straight through. 100% = no layer; 0% = 90% black,
 * well below the device's own minimum. An optional warm layer (multiply) takes the
 * blue out. Kept per device in localStorage.
 */
export type Display = { brightness: number; warmth: number };
const KEY = "vellum.display";
export const DIM_MAX = 0.9;
const DEFAULT: Display = { brightness: 100, warmth: 0 };

function read(): Display {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || "null") as Partial<Display> | null;
    return { brightness: clamp(raw?.brightness ?? 100), warmth: clamp(raw?.warmth ?? 0) };
  } catch {
    return DEFAULT;
  }
}
const clamp = (value: number) => Math.min(100, Math.max(0, Math.round(Number(value) || 0)));

let current = typeof localStorage === "undefined" ? DEFAULT : read();
const listeners = new Set<() => void>();
let saveTimer = 0;

export function setDisplay(next: Partial<Display>) {
  current = { brightness: clamp(next.brightness ?? current.brightness), warmth: clamp(next.warmth ?? current.warmth) };
  listeners.forEach((listener) => listener());
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => localStorage.setItem(KEY, JSON.stringify(current)), 200);
}

export function useDisplay(): Display {
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener); }, () => current, () => current);
}

/** Overlay opacity for a brightness setting. */
export function dimOf(brightness: number): number {
  return Math.round((1 - clamp(brightness) / 100) * DIM_MAX * 1000) / 1000;
}

export function Dimmer() {
  const { brightness, warmth } = useDisplay();
  const dim = dimOf(brightness);
  const warm = Math.round((warmth / 100) * 0.42 * 1000) / 1000;
  return (
    <>
      <div className="dimmer warm" data-testid="warmth" aria-hidden="true" style={{ opacity: warm, display: warm ? "block" : "none" }} />
      <div className="dimmer" data-testid="dimmer" aria-hidden="true" data-level={dim} style={{ opacity: dim, display: dim ? "block" : "none" }} />
    </>
  );
}

/** Follows the system light/dark setting. */
export function useSystemDark(): boolean {
  const query = typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  const [dark, setDark] = useState(Boolean(query?.matches));
  useEffect(() => {
    if (!query) return;
    const onChange = () => setDark(query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, [query]);
  return dark;
}

const THEME_KEY = "vellum.theme";

/** Paint the chrome in a theme: CSS variables on <html>, the browser's theme colour, and a cached copy for the next launch. */
export function applyChromeTheme(name: ThemeName, grain = false) {
  const root = document.documentElement;
  root.dataset.theme = name;
  if (grain) root.dataset.grain = "1"; else delete root.dataset.grain;
  for (const [key, value] of Object.entries(chromeVars(name))) root.style.setProperty(key, value);
  root.style.colorScheme = THEMES[name].night ? "dark" : "light";
  // Status bar (iOS home-screen app): drive every candidate together — one theme-color tag (replaced, not edited),
  // the html/body background and the colour scheme. iOS 27 samples a fixed strip at the top of the page live (.status-frost).
  // The surface under the clock: --status-surface (app background, or the reader page / PDF desk colour while reading).
  const surface = resolveSurface() || THEMES[name].bg;
  document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => meta.remove());
  const meta = document.createElement("meta");
  meta.name = "theme-color";
  meta.content = surface;
  document.head.appendChild(meta);
  root.style.backgroundColor = "var(--status-surface)";
  document.body.style.backgroundColor = "var(--status-surface)";
  syncStatusSurface();
  try { localStorage.setItem(THEME_KEY, name); } catch { /* private mode */ }
}

/** --status-surface as a real colour (custom properties come back unresolved from getPropertyValue). */
function resolveSurface(): string {
  const probe = document.createElement("div");
  probe.style.cssText = "position:absolute;width:0;height:0;visibility:hidden;background:var(--status-surface)";
  document.body.appendChild(probe);
  const colour = getComputedStyle(probe).backgroundColor;
  probe.remove();
  return colour;
}

/**
 * Keep the theme-color tag equal to the current surface colour. Called on theme changes and when the reader or PDF reader
 * opens or closes (those change --status-surface through :has()).
 */
export function syncStatusSurface() {
  const root = document.documentElement;
  const surface = resolveSurface();
  if (!surface) return;
  const current = document.querySelector('meta[name="theme-color"]');
  if (current && current.getAttribute("content") === surface && !current.hasAttribute("media")) return;
  document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => meta.remove());
  const meta = document.createElement("meta");
  meta.name = "theme-color";
  meta.content = surface;
  document.head.appendChild(meta);
}

/**
 * The status strip is only for the installed home-screen app when the top safe-area inset is above 0. Elsewhere (laptop,
 * desktop, Android, browser tabs) it stays hidden so it never covers content.
 */
export function updateStatusStrip() {
  const standalone = Boolean(window.matchMedia?.("(display-mode: standalone)").matches) || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  const probe = document.createElement("div");
  probe.style.cssText = "position:absolute;visibility:hidden;height:env(safe-area-inset-top)";
  document.body.appendChild(probe);
  const inset = probe.getBoundingClientRect().height;
  probe.remove();
  document.documentElement.classList.toggle("status-strip", standalone && inset > 0);
}

let watching = false;
/** Watch the DOM for the reader opening/closing and theme attribute changes. */
export function watchStatusSurface() {
  if (watching || typeof MutationObserver === "undefined") return;
  watching = true;
  let queued = false;
  const observer = new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; syncStatusSurface(); });
  });
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "style"] });
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-theme", "class"] });
}

/** Before React renders: last theme (no light flash at night) and the reading fonts for panel previews. */
export function bootChrome() {
  let name: ThemeName = "light";
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved && saved in THEMES) name = saved as ThemeName;
  } catch { /* ignore */ }
  applyChromeTheme(name);
  const style = document.createElement("style");
  style.id = "vellum-fonts";
  style.textContent = fontFaces();
  document.head.appendChild(style);
}
