import { DEMO } from "./demo/demo";
import { watchServiceWorkerUpdates } from "./swUpdate";
import { updateStatusStrip, watchStatusSurface } from "./display";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/newsreader/wght.css";
import "@fontsource-variable/outfit/wght.css";
import "@fontsource-variable/newsreader/wght-italic.css";
import { App } from "./App";
import "./app.css";
import { bootChrome } from "./display";
import { watchViewport } from "./shell/sheet";
import { watchForUpdates } from "./update";
import { openLibraryOnLaunch } from "./launch";
import { watchSignedOut } from "./signedOut";

watchSignedOut();

openLibraryOnLaunch();
bootChrome();
watchViewport();

// updateViaCache "none": the browser always asks the server for sw.js itself (never its HTTP cache).
if ("serviceWorker" in navigator && !DEMO) navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).catch(() => undefined);
watchServiceWorkerUpdates();
watchStatusSurface();
updateStatusStrip();
window.addEventListener("resize", updateStatusStrip);
watchForUpdates();

if ("PerformanceObserver" in window) {
  try {
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const duration = Math.round((entry as PerformanceEventTiming).duration || 0);
        const previous = window.__vellumPerf?.inpMs || 0;
        if (duration > previous) window.__vellumPerf = { ...(window.__vellumPerf || {}), inpMs: duration };
      }
    });
    observer.observe({ type: "event", buffered: true, durationThreshold: 16 } as PerformanceObserverInit);
  } catch { /* event timing is not available in every engine */ }
}

async function boot() {
  if (DEMO) {
    const { seedDemo } = await import("./demo/seed");
    const guideId = await seedDemo().catch(() => null);
    // A fresh demo opened at its root starts inside the Welcome guide.
    const { demoRoute } = await import("./demo/demo");
    if (guideId && demoRoute().pathname === "/") history.replaceState({}, "", "/read/" + guideId);
  }
  render();
}
function render() {
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
}
void boot();
