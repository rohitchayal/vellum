import { DEMO, demoRoute } from "./demo/demo";
/**
 * Launching the installed app opens the Library. iOS "Add to Home Screen" saves the address of the page that was open
 * (the manifest's start_url is ignored), so an icon added while reading an article or book would reopen that page every
 * time. A fresh launch (the app session has not been seen before) that lands on a plain /read/<id> address is sent to
 * "/" instead. Deep links with a query (?hl=, the share and add links) and reloads inside a session are left alone.
 */
export function openLibraryOnLaunch(): boolean {
  if (typeof window === "undefined") return false;
  const standalone = Boolean(window.matchMedia?.("(display-mode: standalone)").matches) || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  if (!standalone) return false;
  let seen = false;
  try {
    seen = sessionStorage.getItem("vellum:launched") === "1";
    sessionStorage.setItem("vellum:launched", "1");
  } catch { /* private mode: treat every load as a launch only at the app's own address */ }
  if (seen) return false;
  if (!/^\/read\/[^/]+\/?$/.test((DEMO ? demoRoute().pathname : window.location.pathname)) || (DEMO ? demoRoute().search : window.location.search)) return false;
  window.history.replaceState({}, "", "/");
  return true;
}
