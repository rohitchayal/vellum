/**
 * Updates apply on their own. The service worker takes over at once (skipWaiting + clients.claim in sw.js); when a new one
 * takes control, the page reloads once so it runs the new app. It never reloads while someone is typing or an edit is not
 * saved yet: it waits until the edit is done, or until the app goes to the background or comes back to the front.
 */
const RELOAD_KEY = "vellum-sw-reloaded";

function typing(): boolean {
  const el = document.activeElement as HTMLElement | null;
  if (!el) return false;
  return el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !["checkbox", "radio", "button", "range"].includes(el.type)) || el.isContentEditable;
}

/** The watch page marks unsaved block edits on <html data-unsaved>. */
function unsaved(): boolean {
  return document.documentElement.dataset.unsaved === "1";
}

export function watchServiceWorkerUpdates() {
  if (!("serviceWorker" in navigator)) return;
  const sw = navigator.serviceWorker;
  const hadController = Boolean(sw.controller);
  let pending = false;
  let reloaded = false;

  const tryReload = () => {
    if (!pending || reloaded) return;
    if (document.visibilityState === "visible" && (typing() || unsaved())) return;
    let last = 0;
    try { last = Number(sessionStorage.getItem(RELOAD_KEY) || 0); } catch { /* private mode */ }
    // Loop guard: at most one automatic reload per minute.
    if (Date.now() - last < 60_000) { pending = false; return; }
    reloaded = true;
    try { sessionStorage.setItem(RELOAD_KEY, String(Date.now())); } catch { /* ignore */ }
    window.location.reload();
  };

  sw.addEventListener("controllerchange", () => {
    // The first install (no controller before) is not an update.
    if (!hadController) return;
    pending = true;
    tryReload();
  });

  const check = () => { void sw.getRegistration().then((reg) => reg?.update()).catch(() => undefined); tryReload(); };
  document.addEventListener("visibilitychange", check);
  window.addEventListener("pageshow", check);
  document.addEventListener("focusout", () => window.setTimeout(tryReload, 800));
  window.setInterval(() => { if (pending) tryReload(); }, 2000);
  window.setTimeout(check, 1500);
}
