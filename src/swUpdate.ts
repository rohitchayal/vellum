/**
 * Updates apply on their own. The service worker takes over at once (skipWaiting + clients.claim in sw.js); when a new one
 * takes control, the page reloads once so it runs the new app. It never reloads while someone is typing or an edit is not
 * saved yet: it waits until the edit is done, or until the app goes to the background or comes back to the front.
 */
const RELOAD_KEY = "vellum-sw-reloaded";

function typing(): boolean {
  let el = document.activeElement as HTMLElement | null;
  // A reader can also be typing inside a same-origin frame.
  while (el instanceof HTMLIFrameElement) {
    try {
      const inner = el.contentDocument?.activeElement as HTMLElement | null | undefined;
      if (!inner) break;
      el = inner;
    } catch { break; }
  }
  if (!el) return false;
  const view = el.ownerDocument.defaultView || window;
  return el instanceof view.HTMLTextAreaElement || (el instanceof view.HTMLInputElement && !["checkbox", "radio", "button", "range"].includes(el.type)) || el.isContentEditable;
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
    // Keep open note cards too: handwriting may not put focus in a text field.
    const noteOpen = Boolean(document.querySelector('.pop.note-card, [data-testid="vault-note-sheet"]'));
    if (typing() || unsaved() || noteOpen) return;
    let last = 0;
    let stored = false;
    try { last = Number(sessionStorage.getItem(RELOAD_KEY) || 0); } catch { /* private mode */ }
    // Loop guard: at most one automatic reload per minute.
    if (Date.now() - last < 60_000) { pending = false; return; }
    try {
      sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
      stored = true;
    } catch { /* private mode */ }
    // Without a persistent guard, leave the update to the user's reload button.
    if (!stored) { pending = false; return; }
    reloaded = true;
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
