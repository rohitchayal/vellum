import { DEMO, demoRoute } from "./demo/demo";
import { watchServiceWorkerUpdates } from "./swUpdate";
import { updateStatusStrip, watchStatusSurface } from "./display";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/newsreader/wght.css";
import "@fontsource-variable/outfit/wght.css";
import "@fontsource-variable/newsreader/wght-italic.css";
import { App } from "./App";
import "./app.css";
import "./notes/note-card.css";
import { watchNoteInk } from "./notes/comments";
import { attachPalmGuard } from "./ink/palm";
import "./vault/suggested-tags.css";
import { bootChrome } from "./display";
import { watchViewport } from "./shell/sheet";
import { watchForUpdates } from "./update";
import { openLibraryOnLaunch } from "./launch";
import { watchSignedOut } from "./signedOut";

watchSignedOut();

openLibraryOnLaunch();
bootChrome();
watchViewport();
watchNoteInk();
attachPalmGuard(document);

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

function render() {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

async function boot() {
  if (DEMO) {
    try {
      const { seedDemoFast, seedDemoBook } = await import("./demo/seed");
      // Fast phase (<30ms, zero network): seed the Welcome guide so first paint is never blank.
      const guideId = await Promise.race([
        seedDemoFast().catch(() => null),
        new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 1500)),
      ]);
      // Only redirect from "/" to the Welcome guide on the initial demo entry (or after Reset).
      let landed = false;
      try { landed = sessionStorage.getItem("vellum-demo-landed") === "1"; } catch { /* private mode */ }
      if (guideId && !landed && demoRoute().pathname === "/") {
        try { sessionStorage.setItem("vellum-demo-landed", "1"); } catch { /* ignore */ }
        history.replaceState({}, "", "/read/" + guideId);
      }
      // Import Pride and Prejudice in the background so React renders immediately.
      void seedDemoBook().catch(() => undefined);
    } catch { /* render anyway */ }
  }
  render();
}
void boot();
