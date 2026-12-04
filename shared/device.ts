/** What the page can tell about the device it runs on. */
export type DeviceSignals = { userAgent: string; platform: string; maxTouchPoints: number; coarse: boolean };

/**
 * True on an iPad. iPadOS Safari normally sends a Mac ("Macintosh", platform MacIntel) user agent,
 * so an iPad is either a UA that says iPad, or a Mac that has a touch screen (a real Mac has
 * maxTouchPoints 0 and a fine pointer). iPhones, Android, and desktops/laptops are not iPads.
 */
export function detectIPad(s: DeviceSignals): boolean {
  const ua = s.userAgent || "";
  if (/iPad/.test(ua)) return true;
  if (/iPhone|iPod|Android/i.test(ua)) return false;
  const mac = /Macintosh|Mac OS X/.test(ua) || s.platform === "MacIntel";
  return mac && (s.maxTouchPoints > 1 || s.coarse);
}
