import { detectIPad } from "../shared/device";

/** Phones on which Vellum shows existing handwriting in the Vault but never creates new handwriting. */
export function isIPhone(): boolean {
  if (typeof navigator === "undefined") return false;
  return /iPhone|iPod/i.test(navigator.userAgent || "") || /iPhone|iPod/i.test(navigator.platform || "");
}

let cached: boolean | null = null;

/** Is this an iPad (where margin mode and the slim rail are offered)? Read once per page load. */
export function isIPad(): boolean {
  if (cached !== null) return cached;
  try {
    const mm = typeof matchMedia === "function" ? matchMedia.bind(window) : null;
    cached = detectIPad({
      userAgent: navigator.userAgent,
      platform: navigator.platform || "",
      maxTouchPoints: navigator.maxTouchPoints || 0,
      coarse: Boolean(mm && mm("(pointer: coarse)").matches),
      anyCoarse: Boolean(mm && mm("(any-pointer: coarse)").matches),
      hasTouch: typeof window !== "undefined" && "ontouchstart" in window,
      standalone: Boolean((navigator as Navigator & { standalone?: boolean }).standalone),
    });
  } catch {
    cached = false;
  }
  return cached;
}
