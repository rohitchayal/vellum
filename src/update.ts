import { APP_VERSION } from "./version";

/**
 * An installed app (home-screen PWA) is often resumed rather than reopened, so it can keep running an old version for
 * days. When it comes back to the front, ask the server which version it runs; a newer one shows a quiet pill that
 * reloads into it (the HTML is never cached, so a reload always gets the new app).
 */
let lastCheck = 0;
let shown = false;

export async function checkForUpdate(force = false): Promise<number | null> {
  const now = Date.now();
  if (!force && now - lastCheck < 30_000) return null;
  lastCheck = now;
  try {
    void navigator.serviceWorker?.getRegistration().then((reg) => reg?.update()).catch(() => undefined);
    const response = await fetch("/api/version", { cache: "no-store", credentials: "same-origin" });
    if (!response.ok) return null;
    const { version } = (await response.json()) as { version?: number };
    if (typeof version === "number" && version > APP_VERSION) showUpdated(version);
    return typeof version === "number" ? version : null;
  } catch {
    return null;
  }
}

function showUpdated(version: number) {
  if (shown) return;
  shown = true;
  const pill = document.createElement("button");
  pill.type = "button";
  pill.className = "update-pill";
  pill.dataset.testid = "update-pill";
  pill.textContent = `Vellum ${version} is ready · Tap to reload`;
  pill.addEventListener("click", () => window.location.reload());
  document.body.appendChild(pill);
}

export function watchForUpdates() {
  const check = () => { if (document.visibilityState === "visible") void checkForUpdate(); };
  document.addEventListener("visibilitychange", check);
  window.addEventListener("focus", check);
  window.addEventListener("pageshow", (event) => { if (event.persisted) void checkForUpdate(true); });
  window.setTimeout(() => void checkForUpdate(true), 4000);
}
