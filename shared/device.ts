/** What the page can tell about the device it runs on. */
export type DeviceSignals = {
  userAgent: string;
  platform: string;
  maxTouchPoints: number;
  coarse: boolean;
  /** True when any input is touch/coarse (remains true on iPad even with Magic Keyboard / trackpad attached). */
  anyCoarse?: boolean;
  /** True when touch events exist on window ("ontouchstart" in window). Real Macs have false. */
  hasTouch?: boolean;
  /** Apple iOS/iPadOS Home-Screen PWA flag (navigator.standalone === true). Never set on macOS. */
  standalone?: boolean;
};

/**
 * True on an iPad. iPadOS Safari normally sends a Mac ("Macintosh", platform MacIntel) user agent,
 * and with a Magic Keyboard or Apple Pencil attached (pointer: coarse) can be false while
 * (any-pointer: coarse), maxTouchPoints > 0, ontouchstart, or navigator.standalone remain true.
 * Real Macs have maxTouchPoints 0, fine pointers only, no ontouchstart, and no navigator.standalone.
 */
export function detectIPad(s: DeviceSignals): boolean {
  const ua = s.userAgent || "";
  if (/iPad/.test(ua)) return true;
  if (/iPhone|iPod|Android/i.test(ua)) return false;
  const mac = /Macintosh|Mac OS X/i.test(ua) || s.platform === "MacIntel";
  return mac && (s.maxTouchPoints > 0 || s.coarse || Boolean(s.anyCoarse) || Boolean(s.hasTouch) || Boolean(s.standalone));
}
