importScripts('./cache-manifest.js');

const CACHE = globalThis.HTML_TO_EPUB_CACHE;
if (!CACHE) {
  throw new Error('Missing cache manifest.');
}

const ALL_ASSETS = [...CACHE.shellAssets, ...CACHE.heavyAssets];
const HEAVY_ASSET_SET = new Set(CACHE.heavyAssets.map((asset) => new URL(asset, self.registration.scope).href));
const SHELL_ASSET_SET = new Set(CACHE.shellAssets.map((asset) => new URL(asset, self.registration.scope).href));

function resolveAsset(asset) {
  return new URL(asset, self.registration.scope).href;
}

function isManagedRequest(request) {
  const href = new URL(request.url).href;
  return SHELL_ASSET_SET.has(href) || HEAVY_ASSET_SET.has(href);
}

async function cacheAsset(cache, asset) {
  try {
    const request = resolveAsset(asset);
    const response = await fetch(request, { cache: 'no-store' });
    if (response && response.ok) {
      await cache.put(request, response.clone());
      return { asset, ok: true };
    }
    return { asset, ok: false };
  } catch {
    return { asset, ok: false };
  }
}

async function staleWhileRevalidate(event, cache, request) {
  const cached = await cache.match(request, { ignoreSearch: true });
  const update = fetch(request, { cache: 'no-store' })
    .then((response) => {
      if (response && response.ok) {
        return cache.put(request, response.clone()).then(() => response);
      }
      return response;
    })
    .catch(() => null);
  if (cached) {
    event.waitUntil(update);
    return cached;
  }
  const fresh = await update;
  if (fresh) return fresh;
  return cache.match(resolveAsset('./index.html'));
}

async function networkFirst(cache, request) {
  try {
    const fresh = await fetch(request, { cache: 'no-store' });
    if (fresh && fresh.ok) {
      await cache.put(request, fresh.clone());
    }
    return fresh;
  } catch {
    const cached = await cache.match(request, { ignoreSearch: true });
    if (cached) return cached;
    return cache.match(resolveAsset('./index.html'));
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE.name);
    await Promise.allSettled(ALL_ASSETS.map((asset) => cacheAsset(cache, asset)));
    self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key !== CACHE.name).map((key) => caches.delete(key)));
    const cache = await caches.open(CACHE.name);
    const allowed = new Set(ALL_ASSETS.map(resolveAsset));
    const requests = await cache.keys();
    await Promise.all(requests.map(async (request) => {
      if (!allowed.has(request.url)) {
        await cache.delete(request);
      }
    }));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  if (!isManagedRequest(event.request)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE.name);
    const href = new URL(event.request.url).href;
    if (SHELL_ASSET_SET.has(href)) {
      return networkFirst(cache, event.request);
    }
    if (HEAVY_ASSET_SET.has(href)) {
      return staleWhileRevalidate(event, cache, event.request);
    }
    return cache.match(resolveAsset('./index.html'));
  })());
});
