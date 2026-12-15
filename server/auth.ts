import { createHmac, timingSafeEqual } from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";

/**
 * Optional password gate for a hosted Vellum. Off unless VELLUM_PASSWORD is set, so local runs and tests are unchanged.
 * A login page sets a signed, HttpOnly cookie (not HTTP basic auth, which iOS Safari and service workers handle badly).
 * API and asset requests without a session get a plain 401; page loads get the login page, also with a 401 so the
 * service worker never caches it as the app shell.
 */
const PASSWORD = (process.env.VELLUM_PASSWORD || "").trim();
const COOKIE = "vellum_session";
const MAX_AGE = 60 * 60 * 24 * 90;
/** Renew the cookie when fewer than this many seconds are left (it is checked on every request, including sync). */
const RENEW_BELOW = 60 * 60 * 24 * 60;
/** Files the browser fetches without cookies (install manifest, icons) or before any login. */
const OPEN = new Set([
  "/login",
  "/manifest.webmanifest",
  "/sw.js",
  "/api/health", // no data in it; lets a signed-out app tell "signed out" from "AI not configured" // no secrets in it; an installed app must always be able to learn of a new version
  "/favicon.ico",
  "/favicon-32.png",
  "/apple-touch-icon.png",
  "/icon-192.png",
  "/icon-512.png",
  "/icon-512-maskable.png",
]);

export const authEnabled = PASSWORD.length > 0;

function escapeAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

/**
 * After sign-in, only a same-app /add handoff is a valid return path (query string included).
 * Anything else, including an open-redirect attempt, goes to the Library.
 */
export function safeNext(raw: unknown): string {
  if (typeof raw !== "string" || !raw.startsWith("/add") || raw.startsWith("//") || raw.includes("\\") || /[\0\r\n]/.test(raw)) return "/";
  try {
    const url = new URL(raw, "https://vellum.invalid");
    if (url.pathname !== "/add") return "/";
    if (url.search.length > 4200) return "/";
    return url.pathname + url.search;
  } catch {
    return "/";
  }
}

export function requestedNext(c: Context, form?: Record<string, unknown>): string {
  if (form) {
    const fromForm = safeNext(form.next);
    if (fromForm !== "/") return fromForm;
  }
  const url = new URL(c.req.url);
  const fromQuery = safeNext(url.searchParams.get("next"));
  if (fromQuery !== "/") return fromQuery;
  if (url.pathname === "/add") return safeNext(url.pathname + url.search);
  return "/";
}

function sign(value: string): string {
  return createHmac("sha256", `vellum-session:${PASSWORD}`).update(value).digest("base64url");
}

function same(a: string, b: string): boolean {
  const left = createHmac("sha256", "cmp").update(a).digest();
  const right = createHmac("sha256", "cmp").update(b).digest();
  return timingSafeEqual(left, right);
}

function valid(token: string | undefined): boolean {
  if (!token) return false;
  const [expires, mac] = token.split(".");
  if (!expires || !mac || !same(mac, sign(expires))) return false;
  return Number(expires) > Date.now();
}

function secure(c: Context): boolean {
  return c.req.header("x-forwarded-proto") === "https" || new URL(c.req.url).protocol === "https:";
}

function issue(c: Context) {
  const expires = String(Date.now() + MAX_AGE * 1000);
  setCookie(c, COOKIE, `${expires}.${sign(expires)}`, { httpOnly: true, secure: secure(c), sameSite: "Lax", path: "/", maxAge: MAX_AGE });
}

const failures = new Map<string, number[]>();
function tooManyFailures(ip: string): boolean {
  const now = Date.now();
  const recent = (failures.get(ip) || []).filter((time) => now - time < 10 * 60_000);
  failures.set(ip, recent);
  return recent.length >= 8;
}

function page(error?: string, next = "/"): string {
  const nextField = next && next !== "/" ? `<input type="hidden" name="next" value="${escapeAttr(next)}">` : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#efeae3"><meta name="robots" content="noindex"><title>Vellum</title>
<style>
*{box-sizing:border-box}html,body{height:100%;margin:0}
body{display:grid;place-items:center;background:#efeae3;color:#2a2622;font:17px/1.5 ui-serif,Georgia,"Times New Roman",serif;padding:env(safe-area-inset-top) 24px env(safe-area-inset-bottom)}
main{width:100%;max-width:340px;text-align:center}
h1{font-weight:500;font-size:34px;letter-spacing:.01em;margin:0 0 6px}
p{margin:0 0 28px;color:#7a7168;font-size:15px}
input{width:100%;font:inherit;font-size:17px;padding:13px 16px;border:1px solid #d8d0c5;border-radius:12px;background:#faf7f2;color:inherit;text-align:center;outline:none}
input:focus{border-color:#8a7f72}
button{width:100%;margin-top:12px;font:inherit;font-size:17px;padding:13px 16px;border:0;border-radius:12px;background:#2a2622;color:#faf7f2;cursor:pointer}
.err{margin:14px 0 0;color:#a2432f;font-size:14px}
img.app-mark{width:72px;height:72px;border-radius:22%;display:block;margin:0 auto 18px;box-shadow:0 1px 2px rgba(42,38,34,.08)}
</style></head><body><main><img class="app-mark" src="/icon-192.png" width="72" height="72" alt=""><h1>Vellum</h1><p>Private preview</p>
<form method="post" action="/login">${nextField}<input type="password" name="password" placeholder="Password" autocomplete="current-password" autofocus required><button type="submit">Open</button>${error ? `<div class="err">${error}</div>` : ""}</form></main></body></html>`;
}

export const gate: MiddlewareHandler = async (c, next) => {
  if (!authEnabled) return next();
  const path = new URL(c.req.url).pathname;
  if (path === "/login" && c.req.method === "POST") {
    const ip = c.req.header("x-forwarded-for") || "local";
    const form = await c.req.parseBody().catch(() => ({} as Record<string, unknown>));
    const next = requestedNext(c, form);
    if (tooManyFailures(ip)) return c.html(page("Too many attempts. Try again in a few minutes.", next), 429);
    if (typeof form.password === "string" && same(form.password, PASSWORD)) {
      issue(c);
      return c.redirect(next, 303);
    }
    failures.set(ip, [...(failures.get(ip) || []), Date.now()]);
    return c.html(page("That is not the password.", next), 401);
  }
  if (path === "/logout") {
    deleteCookie(c, COOKIE, { path: "/" });
    return c.redirect("/login", 303);
  }
  const token = getCookie(c, COOKIE);
  if (valid(token)) {
    // Sliding session: a device that is used keeps its login; one left alone for 90 days has to sign in again (the data is unaffected).
    if (Number(token!.split(".")[0]) - Date.now() < RENEW_BELOW * 1000) issue(c);
    return next();
  }
  if (path === "/login") return c.html(page(undefined, requestedNext(c)), 200);
  if (OPEN.has(path)) return next();
  // The iOS Shortcut: no session cookie; the route itself checks a per-device capture key (Bearer).
  if (path === "/api/capture" && c.req.method === "POST") return next();
  // Email to Vellum: no cookie; each door checks its own signature or secret, and stays shut until configured.
  if ((path === "/api/mail/agentmail" || path === "/api/mail/in") && c.req.method === "POST") return next();
  const wantsPage = c.req.method === "GET" && (c.req.header("accept") || "").includes("text/html");
  return wantsPage ? c.html(page(undefined, requestedNext(c)), 401) : c.json({ message: "Sign in required." }, 401);
};
