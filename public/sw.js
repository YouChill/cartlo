/// <reference lib="webworker" />

// Bumped from cartlo-v1 to force eviction of the old cache, which may contain
// authenticated navigation responses (private shopping lists, settings, etc.).
const CACHE_NAME = 'cartlo-v2';

// Only pre-cache non-sensitive, public static assets. Never '/' itself, which
// renders the current user's private shopping list.
const STATIC_ASSETS = ['/manifest.webmanifest'];

// Static start screen without any user data (app/shell/page.tsx). Navigations
// to '/' get it from the cache; it then loads the live page.
const SHELL_URL = '/shell';

// A second navigation to '/' this soon means the shell could not hand over to
// the live page (e.g. a new version was deployed) or the user hit reload — go
// to the network instead of serving the shell in a loop.
const SHELL_COOLDOWN_MS = 10000;
let shellServedAt = 0;

/** Cache the shell together with the scripts and styles it references. */
async function cacheShell() {
  const response = await fetch(SHELL_URL, { cache: 'no-store' });
  if (!response.ok || response.redirected) return;

  const html = await response.clone().text();
  const assets = new Set(html.match(/\/_next\/static\/[^"'\\\s<>)]+/g));
  const cache = await caches.open(CACHE_NAME);
  await Promise.all(
    [...assets].map(async (url) => {
      if (!(await cache.match(url))) await cache.add(url);
    }),
  );
  // Last, so a cached shell always has its assets
  await cache.put(SHELL_URL, response);
}

async function openApp(event) {
  const shell = await caches.match(SHELL_URL, { ignoreVary: true });
  const isRepeat = Date.now() - shellServedAt < SHELL_COOLDOWN_MS;

  if (!shell || isRepeat) {
    try {
      return await fetch(event.request);
    } catch (error) {
      if (shell) return shell;
      throw error;
    }
  }

  shellServedAt = Date.now();
  return shell;
}

// Install: cache static assets only
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(STATIC_ASSETS))
      .then(() => cacheShell().catch(() => {})),
  );
  self.skipWaiting();
});

// Activate: delete every cache except the current one (evicts cartlo-v1)
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      ),
  );
  self.clients.claim();
});

// Fetch: cache-first ONLY for public, immutable static assets, plus the static
// shell for navigations to '/'. Other navigations and every other request go straight to the network and are never
// cached — the Cache API is shared per-origin across accounts, so caching an
// authenticated page would leak one user's data to the next.
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  if (request.method !== 'GET') return;
  if (url.hostname !== self.location.hostname) return;

  if (request.mode === 'navigate' && url.pathname === '/' && !url.search) {
    event.respondWith(openApp(event));
    // Pick up a newly deployed shell for the next start
    event.waitUntil(cacheShell().catch(() => {}));
    return;
  }

  const isStaticAsset =
    url.pathname.startsWith('/_next/static/') ||
    url.pathname.startsWith('/icons/') ||
    url.pathname === '/manifest.webmanifest';

  if (!isStaticAsset) {
    // Let the browser handle navigations and dynamic/authenticated requests
    // over the network. Nothing is cached, nothing is served from cache.
    return;
  }

  event.respondWith(
    caches.match(request).then(
      (cached) =>
        cached ||
        fetch(request).then((response) => {
          // Only cache successful, basic (same-origin) responses.
          if (response.ok && response.type === 'basic') {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
          }
          return response;
        }),
    ),
  );
});
