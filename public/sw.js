/*
 * SlotCar Arena service worker: makes the game load and play offline (solo).
 *
 * The precache list and build version below are filled in at build time by
 * the swPrecache Vite plugin (scripts/sw-precache.ts), which lists every file
 * in dist/ and hashes their contents together with this file. Any change to
 * the build or to this worker therefore gives a new cache name, and old
 * caches are deleted on activate. CACHE_SCHEMA is a manual override: bump it
 * to force every client onto a fresh cache without changing anything else.
 *
 * Unbuilt (dev) copies keep the empty list and fall back to runtime caching.
 */
const CACHE_PREFIX = 'slotcar-arena';
const CACHE_SCHEMA = 'v1';
const BUILD_VERSION = /*__PRECACHE_VERSION__*/ 'dev';
const PRECACHE_URLS = /*__PRECACHE_MANIFEST__*/ [];

const CACHE_NAME = `${CACHE_PREFIX}-${CACHE_SCHEMA}-${BUILD_VERSION}`;
const scopeUrl = (path) => new URL(path, self.registration.scope).href;
// Everything cached is our own static output, so Vary is irrelevant; honouring
// it breaks offline loads (e.g. `Vary: Origin` vs Vite's crossorigin <script>).
const MATCH = { ignoreVary: true };

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      // `cache: 'reload'` bypasses the HTTP cache so a stale copy is never precached.
      await cache.addAll(PRECACHE_URLS.map((path) => new Request(scopeUrl(path), { cache: 'reload' })));
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((name) => name.startsWith(`${CACHE_PREFIX}-`) && name !== CACHE_NAME)
          .map((name) => caches.delete(name)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  // Only same-origin GETs inside our scope; PeerJS, CDNs etc. go straight to the network.
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (!url.href.startsWith(self.registration.scope)) return;

  if (request.mode === 'navigate') {
    event.respondWith(networkFirst(request));
  } else {
    event.respondWith(cacheFirst(request));
  }
});

/** Navigations: fresh index.html when online, cached shell when offline. */
async function networkFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const response = await fetch(request);
    if (response.ok && response.type === 'basic') {
      cache.put(request, response.clone());
    }
    return response;
  } catch (err) {
    const cached =
      (await cache.match(request, { ...MATCH, ignoreSearch: true })) ||
      (await cache.match(scopeUrl('./'), MATCH)) ||
      (await cache.match(scopeUrl('index.html'), MATCH));
    if (cached) return cached;
    throw err;
  }
}

/** Hashed assets, icons, manifest: never change under a given cache name. */
async function cacheFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request, MATCH);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok && response.type === 'basic') {
    cache.put(request, response.clone());
  }
  return response;
}
