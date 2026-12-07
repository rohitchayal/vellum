import { isIPad } from "../device";

/** How a swipe turns the page on a touch screen: a paper curl (like Apple Books) or a flat slide. Kept per device. */
export type TurnStyle = "curl" | "slide";

const KEY = "vellum:page-turn";
let cached: TurnStyle | null = null;

/** Curl is the default on iPad (v42) and phones (v43); other screens slide. */
export function defaultTurnStyle(): TurnStyle {
  if (isIPad()) return "curl";
  return typeof window !== "undefined" && Boolean(window.matchMedia?.("(pointer: coarse)").matches) ? "curl" : "slide";
}

export function turnStyle(): TurnStyle {
  if (cached) return cached;
  let stored: string | null = null;
  try { stored = localStorage.getItem(KEY); } catch { /* private mode */ }
  cached = stored === "curl" || stored === "slide" ? stored : defaultTurnStyle();
  return cached;
}

export function setTurnStyle(style: TurnStyle) {
  cached = style;
  try { localStorage.setItem(KEY, style); } catch { /* private mode */ }
}
