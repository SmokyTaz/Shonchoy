/* global self, caches */
/*
 * Shonchoy service worker: keeps the app itself (the page, its scripts and
 * styles) on the device so the till opens without a connection.
 *
 * It never stores or answers API calls, sign-in, or Firebase traffic: shop data
 * comes from Firestore's own offline copy, and sales made offline wait in the
 * sale outbox (services/saleOutbox.ts) until the server accepts them.
 *
 * Each time the page loads online, the stored copy is brought up to date with
 * the deployed version and files no longer used are removed.
 */
const SHELL_CACHE = 'shonchoy-shell-v1';
const SHELL_URL = '/';
const ASSET_PATTERN = /\/?assets\/[A-Za-z0-9._-]+\.(?:js|css|woff2?|svg|png|webp|ico)/g;
const MAX_ASSETS = 150;

// A built script names its sibling chunks as "./Name-hash.js".
const SIBLING_PATTERN = /["'`]\.\/([A-Za-z0-9._-]+\.(?:js|css))["'`]/g;

/**
 * Asset paths named in a page or script, as absolute paths. Inside a script
 * served from /assets/, "./x.js" means /assets/x.js.
 */
function assetPaths(text, fromAssets = false) {
  const found = new Set();
  for (const match of String(text).match(ASSET_PATTERN) || []) {
    found.add(match.startsWith('/') ? match : `/${match}`);
  }
  if (fromAssets) {
    for (const match of String(text).matchAll(SIBLING_PATTERN)) found.add(`/assets/${match[1]}`);
  }
  return [...found];
}


/** Requests this worker may answer from its copy. Everything else passes through. */
function shouldHandle(request) {
  if (request.method !== 'GET') return false;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return false;
  if (url.pathname.startsWith('/api/') || url.pathname === '/api') return false;
  if (url.pathname.startsWith('/__/')) return false; // Firebase auth helper paths
  if (request.mode === 'navigate') return true;
  return url.pathname.startsWith('/assets/') || url.pathname === '/manifest.webmanifest' || url.pathname === '/icon.svg';
}

/**
 * Stores the current page and every file it needs, including the screens it
 * loads later, then drops stored files the current version no longer uses.
 */
async function refreshShell(pageResponse) {
  const cache = await caches.open(SHELL_CACHE);
  const page = pageResponse || (await fetch(SHELL_URL, { cache: 'no-store', credentials: 'same-origin' }));
  if (!page.ok || !(page.headers.get('content-type') || '').includes('text/html')) return false;
  const html = await page.clone().text();

  const wanted = new Set(['/manifest.webmanifest', '/icon.svg']);
  const queue = assetPaths(html);
  // One level down: the entry script names the screens it loads on demand.
  for (const path of queue.slice()) {
    wanted.add(path);
    if (!path.endsWith('.js')) continue;
    try {
      const script = await fetch(path, { credentials: 'same-origin' });
      if (!script.ok) continue;
      await cache.put(path, script.clone());
      for (const nested of assetPaths(await script.text(), path.startsWith('/assets/'))) wanted.add(nested);
    } catch {
      // Offline part-way through: keep what we have.
    }
  }

  const list = [...wanted].slice(0, MAX_ASSETS);
  await Promise.allSettled(
    list.map(async (path) => {
      if (await cache.match(path)) return;
      const response = await fetch(path, { credentials: 'same-origin' });
      if (response.ok) await cache.put(path, response);
    })
  );
  await cache.put(SHELL_URL, page);

  for (const request of await cache.keys()) {
    const path = new URL(request.url).pathname;
    if (path !== SHELL_URL && !wanted.has(path)) await cache.delete(request);
  }
  return true;
}

async function handleNavigation(event) {
  try {
    const response = await fetch(event.request);
    if (response.ok && (response.headers.get('content-type') || '').includes('text/html')) {
      event.waitUntil(refreshShell(response.clone()).catch(() => false));
    }
    return response;
  } catch (error) {
    const cached = await caches.match(SHELL_URL, { cacheName: SHELL_CACHE });
    if (cached) return cached;
    throw error;
  }
}

async function handleAsset(request) {
  // Hashed file names never change content, so a stored copy is always right.
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(request, { ignoreSearch: true });
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok && new URL(request.url).pathname.startsWith('/assets/')) {
    await cache.put(request, response.clone());
  }
  return response;
}

if (typeof self !== 'undefined' && typeof self.addEventListener === 'function') {
  self.addEventListener('install', (event) => {
    event.waitUntil(refreshShell().catch(() => false).then(() => self.skipWaiting()));
  });

  self.addEventListener('activate', (event) => {
    event.waitUntil(
      (async () => {
        for (const name of await caches.keys()) {
          if (name.startsWith('shonchoy-') && name !== SHELL_CACHE) await caches.delete(name);
        }
        await self.clients.claim();
      })()
    );
  });

  self.addEventListener('fetch', (event) => {
    if (!shouldHandle(event.request)) return;
    if (event.request.mode === 'navigate') {
      event.respondWith(handleNavigation(event));
    } else {
      event.respondWith(handleAsset(event.request));
    }
  });
}

// Exposed for tests (tests/service-worker.test.mjs runs this file in a sandbox).
if (typeof self !== 'undefined') {
  self.__shonchoySw = { assetPaths, shouldHandle, refreshShell, handleNavigation, handleAsset, SHELL_CACHE };
}
