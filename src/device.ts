import { detectIPad } from "../shared/device";

let cached: boolean | null = null;

/** Is this an iPad (where margin mode is offered)? Read once per page load. */
export function isIPad(): boolean {
  if (cached !== null) return cached;
  try {
    cached = detectIPad({
      userAgent: navigator.userAgent,
      platform: navigator.platform || "",
      maxTouchPoints: navigator.maxTouchPoints || 0,
      coarse: typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches,
    });
  } catch {
    cached = false;
  }
  return cached;
}
