// Books web reader: keeps the app itself available with no connection.
// Books and audiobooks are kept by the page in IndexedDB, not here; the API
// is never cached, so what the server says is always fresh.
//
// Browsers only run service workers on HTTPS or localhost. On a plain-HTTP
// address the app still works, but needs the server to load.

const SHELL = "books-shell-v1";
const COVERS = "books-covers-v1";
const scope = new URL("./", self.location.href);

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL);
      // The build writes the list of its files, so every screen works
      // offline, including ones not opened yet.
      let files = [];
      try {
        const response = await fetch(new URL("precache.json", scope), { cache: "no-store" });
        if (response.ok) files = await response.json();
      } catch {
        // No list (a development build): files are cached as they are used.
      }
      await cache.add(new Request(scope.href, { cache: "reload" }));
      await Promise.all(
        files.map((file) => cache.add(new Request(new URL(file, scope).href, { cache: "reload" })).catch(() => {})),
      );
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL);
      let files = null;
      try {
        const response = await fetch(new URL("precache.json", scope), { cache: "no-store" });
        if (response.ok) files = new Set((await response.json()).map((file) => new URL(file, scope).href));
      } catch {
        // Offline: keep what is there.
      }
      if (files) {
        // Drop the files of older builds.
        for (const request of await cache.keys()) {
          if (request.url !== scope.href && !files.has(request.url)) await cache.delete(request);
        }
      }
      await self.clients.claim();
    })(),
  );
});

/** A cover's address without the sign-in token, so a new token finds the same picture. */
function coverKey(url) {
  const key = new URL(url);
  key.searchParams.delete("access_token");
  return key.href;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;
  const path = url.pathname.slice(scope.pathname.length);

  if (path.startsWith("api/")) {
    // Covers: show the kept picture at once and refresh it in the background.
    if (/^api\/works\/[^/]+\/cover$/.test(path)) {
      event.respondWith(
        (async () => {
          const cache = await caches.open(COVERS);
          const key = coverKey(request.url);
          const kept = await cache.match(key);
          const fresh = fetch(request)
            .then((response) => {
              if (response.ok) void cache.put(key, response.clone());
              return response;
            })
            .catch(() => null);
          if (kept) {
            event.waitUntil(fresh);
            return kept;
          }
          return (await fresh) ?? Response.error();
        })(),
      );
    }
    return;
  }
  if (path.startsWith("admin")) return;

  // The page itself: the newest when the server answers, the kept one when not.
  if (request.mode === "navigate" || path === "" || path === "index.html") {
    event.respondWith(
      (async () => {
        const cache = await caches.open(SHELL);
        try {
          const response = await fetch(request);
          if (response.ok) void cache.put(scope.href, response.clone());
          return response;
        } catch {
          return (await cache.match(scope.href)) ?? Response.error();
        }
      })(),
    );
    return;
  }

  // Built files have their contents in their names, so a kept copy is always right.
  event.respondWith(
    (async () => {
      const cache = await caches.open(SHELL);
      const kept = await cache.match(request.url);
      if (kept) return kept;
      const response = await fetch(request);
      if (response.ok && response.type === "basic") void cache.put(request.url, response.clone());
      return response;
    })(),
  );
});
