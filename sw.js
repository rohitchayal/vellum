const CACHE = "vellum-shell-v1798671893715";

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(["/", "/index.html", "/favicon.ico", "/favicon-32.png", "/apple-touch-icon.png", "/icon-192.png", "/manifest.webmanifest"])));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  // Old versions' caches go, so nothing of an earlier app shell can be served again.
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((key) => key.startsWith("vellum-shell-") && key !== CACHE).map((key) => caches.delete(key))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api")) return;
  const add = url.pathname === "/add";
  event.respondWith(caches.open(CACHE).then(async (cache) => {
    // /add must not be cached under its query string (that would stale-cache a sign-in page or pollute the cache).
    // Offline, the navigation still gets the app shell so the route can run.
    if (add) {
      try {
        return await fetch(event.request);
      } catch (error) {
        const shell = (await cache.match("/index.html")) || (await cache.match("/"));
        if (shell) return shell;
        throw error;
      }
    }
    const cached = await cache.match(event.request);
    if (cached && url.pathname.startsWith("/dict/")) return cached;
    // Pages and other unhashed files skip the browser's HTTP cache (an old index.html there would keep an old app).
    const fresh = event.request.mode === "navigate" || !url.pathname.startsWith("/assets/");
    try {
      const response = await fetch(fresh ? new Request(event.request, { cache: "no-cache" }) : event.request);
      if (response.ok) cache.put(event.request, response.clone());
      return response;
    } catch (error) {
      if (cached) return cached;
      throw error;
    }
  }));
});
