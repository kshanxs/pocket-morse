// Pocket Morse service worker: makes the app work offline after the first visit.
// - The page itself: network first, so a new deploy shows up on the next load,
//   falling back to the cached copy when offline.
// - Built assets (content-hashed) and icons: cache first.
// - Google Fonts: served from cache, refreshed in the background.
const CACHE = 'pocket-morse-v1';
const SHELL = ['./', './manifest.webmanifest', './icons/icon-192.png', './icons/apple-touch-icon.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await cache.addAll(SHELL);
      // Cache the scripts and styles the current page needs, so the very first
      // visit is enough to work offline.
      try {
        const html = await (await fetch('./', { cache: 'no-cache' })).text();
        const assets = [...html.matchAll(/(?:src|href)="(\.?\/?assets\/[^"]+)"/g)].map((m) => m[1]);
        await cache.addAll([...new Set(assets)]);
      } catch {
        /* offline during install: assets get cached on use instead */
      }
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
      await self.clients.claim();
    })()
  );
});

// index-AbC123.js -> "index-": a new build replaces the old file of the same name.
const stem = (path) => path.replace(/[-.][\w-]{6,}\.(\w+)$/, '.$1');

async function putAsset(cache, request, response) {
  const url = new URL(request.url);
  if (url.pathname.includes('/assets/')) {
    for (const old of await cache.keys()) {
      const o = new URL(old.url);
      if (o.pathname !== url.pathname && o.pathname.includes('/assets/') && stem(o.pathname) === stem(url.pathname)) {
        await cache.delete(old);
      }
    }
  }
  await cache.put(request, response);
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        try {
          const fresh = await fetch(request);
          if (fresh.ok) cache.put('./', fresh.clone());
          return fresh;
        } catch {
          return (await cache.match('./')) || Response.error();
        }
      })()
    );
    return;
  }

  if (url.origin === self.location.origin) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        const hit = await cache.match(request);
        if (hit) return hit;
        const res = await fetch(request);
        if (res.ok) await putAsset(cache, request, res.clone());
        return res;
      })()
    );
    return;
  }

  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        const hit = await cache.match(request);
        const refresh = fetch(request)
          .then((res) => {
            if (res.ok || res.type === 'opaque') cache.put(request, res.clone());
            return res;
          })
          .catch(() => hit);
        return hit || refresh;
      })()
    );
  }
});
