const CACHE = "vellum-shell-v39";

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(["/", "/index.html", "/favicon.ico", "/favicon-32.png", "/apple-touch-icon.png", "/icon-192.png", "/manifest.webmanifest"])));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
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
    try {
      const response = await fetch(event.request);
      if (response.ok) cache.put(event.request, response.clone());
      return response;
    } catch (error) {
      if (cached) return cached;
      throw error;
    }
  }));
});
