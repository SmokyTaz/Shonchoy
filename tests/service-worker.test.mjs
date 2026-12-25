import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
const ORIGIN = 'https://shop.example.test';

// Minimal Cache Storage keyed by path, enough to exercise public/sw.js.
function fakeCaches() {
  const stores = new Map();
  const key = (req) => new URL(typeof req === 'string' ? req : req.url, ORIGIN).pathname;
  const open = async (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const map = stores.get(name);
    return {
      match: async (req) => map.get(key(req))?.clone(),
      put: async (req, res) => { map.set(key(req), res); },
      delete: async (req) => map.delete(key(req)),
      keys: async () => [...map.keys()].map((p) => ({ url: ORIGIN + p })),
    };
  };
  return {
    stores,
    open,
    keys: async () => [...stores.keys()],
    delete: async (name) => stores.delete(name),
    match: async (req, opts) => (await open(opts.cacheName)).match(req),
  };
}

function load({ site, online = () => true }) {
  const listeners = {};
  const caches = fakeCaches();
  const fetchLog = [];
  const fetch = async (input) => {
    const path = new URL(typeof input === 'string' ? input : input.url, ORIGIN).pathname;
    fetchLog.push(path);
    if (!online()) throw new TypeError('Failed to fetch');
    const file = site[path];
    if (!file) return new Response('missing', { status: 404 });
    return new Response(file.body, { status: 200, headers: { 'content-type': file.type } });
  };
  const self = {
    location: { href: `${ORIGIN}/sw.js`, origin: ORIGIN },
    addEventListener: (type, fn) => { listeners[type] = fn; },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  vm.runInNewContext(source, { self, caches, fetch, URL, Response, Promise, Set, Map, String, console });
  return { sw: self.__shonchoySw, listeners, caches, fetchLog };
}

const html = (entry, css) =>
  `<!doctype html><html><head><link rel="stylesheet" href="/assets/${css}"><script type="module" src="/assets/${entry}"></script></head><body></body></html>`;

function siteV1() {
  return {
    '/': { type: 'text/html; charset=utf-8', body: html('index-v1.js', 'index-v1.css') },
    '/assets/index-v1.js': { type: 'text/javascript', body: 'import("./InvoicesView-a1.js");const m=["assets/Reports-b2.js"];' },
    '/assets/index-v1.css': { type: 'text/css', body: 'body{}' },
    '/assets/InvoicesView-a1.js': { type: 'text/javascript', body: 'export{}' },
    '/assets/Reports-b2.js': { type: 'text/javascript', body: 'export{}' },
    '/manifest.webmanifest': { type: 'application/manifest+json', body: '{}' },
    '/icon.svg': { type: 'image/svg+xml', body: '<svg/>' },
  };
}

function request(path, mode = 'no-cors', method = 'GET', origin = ORIGIN) {
  return { url: origin + path, mode, method };
}

async function dispatchFetch(listeners, req) {
  let responded;
  const pending = [];
  listeners.fetch({
    request: req,
    respondWith: (p) => { responded = p; },
    waitUntil: (p) => pending.push(p),
  });
  const response = responded ? await responded : undefined;
  await Promise.all(pending);
  return response;
}

test('asset paths are read from the page and scripts, relative or absolute', () => {
  const { sw } = load({ site: {} });
  assert.deepEqual(
    [...sw.assetPaths('<script src="/assets/a-1.js"></script> "assets/b_2.css" url(assets/f.woff2) /assets/x.map')].sort(),
    ['/assets/a-1.js', '/assets/b_2.css', '/assets/f.woff2']
  );
  assert.deepEqual([...sw.assetPaths('import("./Inv-9.js")', true)], ['/assets/Inv-9.js']);
  assert.deepEqual([...sw.assetPaths('import("./Inv-9.js")', false)], []);
});

test('API, sign-in, other sites and non-GET requests are never answered from the copy', () => {
  const { sw } = load({ site: {} });
  assert.equal(sw.shouldHandle(request('/api/v1/ledger/sales', 'cors', 'GET')), false);
  assert.equal(sw.shouldHandle(request('/api/v1/staff/me', 'cors')), false);
  assert.equal(sw.shouldHandle(request('/__/auth/handler', 'navigate')), false);
  assert.equal(sw.shouldHandle(request('/assets/index-v1.js', 'cors', 'POST')), false);
  assert.equal(sw.shouldHandle(request('/v1/projects', 'cors', 'GET', 'https://firestore.googleapis.com')), false);
  assert.equal(sw.shouldHandle(request('/some-file.json')), false);
  assert.equal(sw.shouldHandle(request('/assets/index-v1.js')), true);
  assert.equal(sw.shouldHandle(request('/invoices', 'navigate')), true);
});

test('install stores the page, its files and the screens it loads later', async () => {
  const { listeners, caches } = load({ site: siteV1() });
  let done;
  listeners.install({ waitUntil: (p) => { done = p; } });
  await done;
  const stored = [...caches.stores.get('shonchoy-shell-v1').keys()].sort();
  assert.deepEqual(stored, [
    '/',
    '/assets/InvoicesView-a1.js',
    '/assets/Reports-b2.js',
    '/assets/index-v1.css',
    '/assets/index-v1.js',
    '/icon.svg',
    '/manifest.webmanifest',
  ]);
});

test('offline, every page opens the stored app; online, the network wins', async () => {
  let online = true;
  const { listeners } = load({ site: siteV1(), online: () => online });
  let done;
  listeners.install({ waitUntil: (p) => { done = p; } });
  await done;

  online = false;
  const page = await dispatchFetch(listeners, request('/payments', 'navigate'));
  assert.match(await page.text(), /index-v1\.js/);
  const script = await dispatchFetch(listeners, request('/assets/InvoicesView-a1.js', 'cors'));
  assert.equal(await script.text(), 'export{}');
  // The worker does not intercept API calls, so they fail like any offline call.
  assert.equal(await dispatchFetch(listeners, request('/api/v1/ledger/sales', 'cors', 'POST')), undefined);
});

test('a new deploy replaces the stored copy and drops files no longer used', async () => {
  const site = siteV1();
  const { listeners, caches } = load({ site });
  let done;
  listeners.install({ waitUntil: (p) => { done = p; } });
  await done;

  site['/'] = { type: 'text/html', body: html('index-v2.js', 'index-v1.css') };
  site['/assets/index-v2.js'] = { type: 'text/javascript', body: 'import("./InvoicesView-a1.js")' };
  await dispatchFetch(listeners, request('/', 'navigate'));

  const stored = [...caches.stores.get('shonchoy-shell-v1').keys()].sort();
  assert.ok(stored.includes('/assets/index-v2.js'));
  assert.ok(!stored.includes('/assets/index-v1.js'), 'old entry script removed');
  assert.ok(!stored.includes('/assets/Reports-b2.js'), 'screen no longer shipped is removed');
});

test('an error page from the network never replaces the stored app', async () => {
  const site = siteV1();
  const { listeners, caches } = load({ site });
  let done;
  listeners.install({ waitUntil: (p) => { done = p; } });
  await done;
  site['/'] = { type: 'application/json', body: '{"error":"down"}' };
  await dispatchFetch(listeners, request('/', 'navigate'));
  const page = await caches.stores.get('shonchoy-shell-v1').get('/').text();
  assert.match(page, /index-v1\.js/);
});

test('activation removes stores left by older versions of this worker only', async () => {
  const { listeners, caches } = load({ site: siteV1() });
  await caches.open('shonchoy-shell-v0');
  await caches.open('someone-else');
  let done;
  listeners.activate({ waitUntil: (p) => { done = p; } });
  await done;
  assert.deepEqual([...caches.stores.keys()].sort(), ['someone-else']);
});
