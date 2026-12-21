import { demoAnswer } from "./answers";
/**
 * Demo mode: a zero-server, browser-only Vellum for static hosting (GitHub Pages).
 * On when built with VITE_DEMO=1, or when the address has ?demo=1.
 * Everything stays in this browser, in its own database ("vellum-demo") and file folder, and no /api call leaves the page.
 */
const params = typeof location !== "undefined" ? new URLSearchParams(location.search) : new URLSearchParams();
export const DEMO = import.meta.env.VITE_DEMO === "1" || params.get("demo") === "1";

export const DEMO_DB = "vellum-demo";
export const DEMO_FILES = "books-demo";

export const DEMO_AI_NOTE = "Demo mode: connect your own Gemini API key when you self-host for live AI answers.";

/** Where the demo is hosted (GitHub Pages may serve it from a sub-folder such as /vellum/). */
const root = (() => {
  if (typeof location === "undefined") return "/";
  const base = new URL(document.querySelector("base")?.href || "./", location.href);
  return base.pathname.endsWith("/") ? base.pathname : base.pathname.replace(/[^/]*$/, "");
})();

const APP_ROUTE = /^\/(read|vault|inbox|settings|page|pages|watch|shortcut|add|login)(\/|$)/;

/** The app path of an address, without the hosting folder. */
export function stripRoot(pathname: string): string {
  if (root === "/" || !pathname.startsWith(root)) return pathname;
  const rest = pathname.slice(root.length - 1);
  return rest.startsWith("/") ? rest : "/" + rest;
}

function withRoot(url: unknown): unknown {
  if (typeof url !== "string" || root === "/" || !url.startsWith("/") || url.startsWith("//")) return url;
  return root.slice(0, -1) + url;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function sse(text: string): Response {
  const body = "data: " + JSON.stringify({ delta: text }) + "\n\n" + "data: " + JSON.stringify({ done: true }) + "\n\n";
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

/** Answer every /api call locally, so the demo never needs a server and never shows a sign-in. */
function installApiStub() {
  const original = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw, location.href);
    if (url.origin !== location.origin) return original(input, init);
    const path = stripRoot(url.pathname);
    if (path.startsWith("/dict/")) return original(withRoot(path) as string, init);
    if (!path.startsWith("/api/")) return original(input, init);
    if (path === "/api/health") return json({ ok: true, companion: true, demo: true });
    if (path === "/api/sync/status") return json({ enabled: false });
    if (path === "/api/companion") {
      let body: { intent?: string; selectedText?: string; question?: string; bookTitle?: string } = {};
      try { body = JSON.parse(String(init?.body || "{}")); } catch { /* no body */ }
      return sse(demoAnswer(body));
    }
    if (path === "/api/ocr") return json({ text: "Gossip travels faster than facts #ideas" });
    if (path === "/api/version") return json({ version: null });
    if (path === "/api/page-jobs") return json({ jobs: [] });
    if (path === "/api/mail/status") return json({ enabled: false });
    if (path === "/api/vectors/status") return json({ enabled: false });
    if (path === "/api/capture/tokens") return json({ tokens: [] });
    if (path.startsWith("/api/files/")) {
      if (path.endsWith("/book.epub")) return original(withRoot("/demo/pride-and-prejudice.epub") as string, init);
      return new Response(null, { status: 404 });
    }
    if (path === "/api/article" || path === "/api/add" || path === "/api/peek") {
      return json({ message: "Demo mode: saving web links needs a self-hosted Vellum server. The sample article is already in the Library." }, 400);
    }
    return json({ ok: true, demo: true });
  };
}

/**
 * Static hosting has no server rewrites, so in demo mode the app route lives in the query:
 * /vellum/?/vault is the Vault. The address bar always loads a real file (index.html).
 */
function toQueryRoute(url: unknown): unknown {
  if (typeof url !== "string" || !url.startsWith("/") || url.startsWith("//")) return url;
  const hashAt = url.indexOf("#");
  const hash = hashAt >= 0 ? url.slice(hashAt) : "";
  const bare = hashAt >= 0 ? url.slice(0, hashAt) : url;
  const q = bare.indexOf("?");
  const path = q >= 0 ? bare.slice(0, q) : bare;
  const query = q >= 0 ? bare.slice(q + 1) : "";
  if (path === "/" && !query) return root + hash;
  return root + "?/" + path.slice(1).replace(/&/g, "~and~") + (query ? "&" + query.replace(/&/g, "~and~") : "") + hash;
}

/** The app path and query, read from the demo's query route when there is one. */
export function demoRoute(): { pathname: string; search: string } {
  const search = location.search;
  if (search.startsWith("?/")) {
    const raw = search.slice(2);
    const amp = raw.indexOf("&");
    const path = (amp >= 0 ? raw.slice(0, amp) : raw).replace(/~and~/g, "&");
    const query = amp >= 0 ? raw.slice(amp + 1).replace(/~and~/g, "&") : "";
    return { pathname: "/" + path, search: query ? "?" + query : "" };
  }
  return { pathname: stripRoot(location.pathname) || "/", search };
}

function installPathShim() {
  const push = history.pushState.bind(history);
  const replace = history.replaceState.bind(history);
  history.pushState = (data, unused, url) => push(data, unused, toQueryRoute(url) as string);
  history.replaceState = (data, unused, url) => replace(data, unused, toQueryRoute(url) as string);
  // A direct link to a nested path (served by 404.html as the app, or by a host that falls back to index.html).
  const here = stripRoot(location.pathname);
  if (!location.search.startsWith("?/") && here !== "/" && APP_ROUTE.test(here)) {
    replace(null, "", toQueryRoute(here + location.search) as string);
  }
  const fix = (img: HTMLImageElement) => {
    const src = img.getAttribute("src") || "";
    if (src.startsWith("/") && !src.startsWith("//")) img.setAttribute("src", root + src.slice(1));
  };
  const scan = (node: Node) => {
    if (node instanceof HTMLImageElement) fix(node);
    if (node instanceof Element) node.querySelectorAll("img").forEach(fix);
  };
  new MutationObserver((records) => { for (const r of records) r.addedNodes.forEach(scan); }).observe(document.documentElement, { childList: true, subtree: true });
  document.querySelectorAll("img").forEach(fix);
}

export const demoRoot = root;

if (DEMO && typeof window !== "undefined") {
  installPathShim();
  installApiStub();
}
