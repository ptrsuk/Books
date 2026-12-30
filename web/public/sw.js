// Burrow web reader: keeps the app itself available with no connection.
// Books and audiobooks are kept by the page in IndexedDB, not here; the API
// is never cached, so what the server says is always fresh. The one thing
// read from the page's storage here is a large kept audiobook, which is
// handed to the player a stretch at a time (see "kept/" below).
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

// ---------------------------------------------------------------- kept/
// A file the page keeps in pieces (src/offline/store.ts), played from
// "kept/<database>/<edition>/<part>". The player asks for a range; only the
// pieces that hold it are read, one at a time, so a file bigger than the
// device's memory still plays.

function settled(made) {
  return new Promise((resolve, reject) => {
    made.onsuccess = () => resolve(made.result);
    made.onerror = () => reject(made.error);
  });
}

function openKept(name) {
  return new Promise((resolve, reject) => {
    const opening = indexedDB.open(name);
    // Never made by the page: there is nothing kept. Do not leave an empty database behind.
    opening.onupgradeneeded = () => opening.transaction.abort();
    opening.onsuccess = () => resolve(opening.result);
    opening.onerror = () => reject(opening.error);
  });
}

async function keptFile(path, range) {
  const [name, edition, part] = path.split("/").map(decodeURIComponent);
  const missing = () => new Response("Not kept on this device.", { status: 404 });
  let db;
  try {
    db = await openKept(name);
  } catch {
    return missing();
  }
  const read = (key) => settled(db.transaction("files").objectStore("files").get(key));
  let head;
  try {
    head = await read(`${edition}/${part}`);
  } catch {
    head = undefined;
  }
  if (!head || typeof head.pieces !== "number") {
    db.close();
    return missing();
  }
  let start = 0;
  let end = head.size - 1;
  const asked = /^bytes=(\d*)-(\d*)$/.exec(range ?? "");
  if (asked && (asked[1] || asked[2])) {
    if (asked[1]) {
      start = Number(asked[1]);
      if (asked[2]) end = Math.min(end, Number(asked[2]));
    } else {
      // "bytes=-500": the last 500.
      start = Math.max(0, head.size - Number(asked[2]));
    }
    if (start > end || start >= head.size) {
      db.close();
      return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${head.size}` } });
    }
  }
  // The first piece asked for is looked at before answering, so a file the browser has
  // cleared is refused outright. (An answer that fails part-way shows up in Safari and
  // Firefox as an error in the page, or as a player that never starts.)
  const pieceKey = (index) => `${edition}/${part}#${String(index).padStart(6, "0")}`;
  try {
    if (!(await settled(db.transaction("files").objectStore("files").count(pieceKey(Math.floor(start / head.pieceSize)))))) throw new Error("gone");
  } catch {
    db.close();
    return missing();
  }
  let at = start;
  const body = new ReadableStream({
    async pull(controller) {
      if (at > end) {
        db.close();
        return controller.close();
      }
      const index = Math.floor(at / head.pieceSize);
      let piece;
      try {
        piece = await read(pieceKey(index));
      } catch {
        piece = undefined;
      }
      if (!piece) {
        db.close();
        return controller.error(new Error("A piece of the kept file is gone."));
      }
      const from = at - index * head.pieceSize;
      const to = Math.min(piece.byteLength, end - index * head.pieceSize + 1);
      controller.enqueue(new Uint8Array(piece, from, to - from));
      at += to - from;
    },
    cancel() {
      db.close();
    },
  });
  const headers = {
    "Content-Type": head.type || "application/octet-stream",
    "Content-Length": String(end - start + 1),
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
  };
  if (asked) headers["Content-Range"] = `bytes ${start}-${end}/${head.size}`;
  return new Response(body, { status: asked ? 206 : 200, headers });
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
  if (path.startsWith("kept/")) {
    event.respondWith(keptFile(path.slice("kept/".length), request.headers.get("Range")));
    return;
  }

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

  // The icons and the manifest keep their names when they change: the newest when
  // the server answers, the kept one when not.
  if (!path.startsWith("assets/")) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(SHELL);
        const plain = url.origin + url.pathname;
        try {
          const response = await fetch(request);
          if (response.ok && response.type === "basic") void cache.put(plain, response.clone());
          return response;
        } catch {
          return (await cache.match(plain)) ?? Response.error();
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
