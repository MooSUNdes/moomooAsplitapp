const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Run the real worker with memory-only Cache Storage and fetch implementations.
const source = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
function worker({ precacheError = false, networkError = false, status = 200, cached = {} } = {}) {
  const handlers = {}, writes = [], deleted = [], precached = [], lookups = [], pendingWrites = [];
  const stored = new Map(Object.entries(cached).map(([key, body]) => [key, new Response(body)]));
  let claims = 0;
  const match = async key => {
    const normalized = typeof key === 'string' ? key : key.url;
    lookups.push(normalized);
    return stored.get(normalized)?.clone();
  };
  const cache = {
    async addAll(assets) {
      if (precacheError) throw new Error('required asset unavailable');
      precached.push(...assets);
    },
    match,
    put(key, response) {
      const write = (async () => {
        const body = await response.text();
        writes.push({ key, status: response.status, body });
        stored.set(key, new Response(body, { status: response.status }));
      })();
      pendingWrites.push(write);
      return write;
    },
  };
  const context = vm.createContext({
    URL, Response,
    location: { origin: 'https://example.test' },
    self: {
      addEventListener(name, callback) { handlers[name] = callback; },
      clients: { async claim() { claims++; } },
      skipWaiting() {},
    },
    caches: {
      async open() { return cache; },
      async keys() { return ['splitapp-old', context.workerConfig.cacheName, 'another-app-v1']; },
      async delete(key) { deleted.push(key); return true; },
      match,
    },
    async fetch() {
      if (networkError) throw new Error('offline');
      return new Response(status === 200 ? '<h1>current app</h1>' : '<h1>server error</h1>', { status });
    },
  });
  vm.runInContext(`${source}\nglobalThis.workerConfig = { cacheName: CACHE_NAME, coreAssets: CORE_ASSETS };`, context);
  async function lifecycle(name) {
    let completion;
    handlers[name]({ waitUntil(promise) { completion = promise; } });
    assert.ok(completion, `${name} must extend worker lifetime until completion`);
    return completion;
  }
  async function navigate() {
    let response;
    handlers.fetch({
      request: { url: 'https://example.test/app/?g=fixture', mode: 'navigate', destination: 'document' },
      respondWith(promise) { response = promise; },
      waitUntil(promise) { pendingWrites.push(promise); },
    });
    assert.ok(response, 'navigation must receive a response');
    const result = await response;
    await new Promise(resolve => setImmediate(resolve));
    await Promise.all(pendingWrites);
    return result;
  }
  return { lifecycle, navigate, writes, deleted, precached, lookups, claims: () => claims, config: context.workerConfig };
}

test('worker install fails when a required precache asset cannot be downloaded', async () => {
  const h = worker({ precacheError: true });
  await assert.rejects(h.lifecycle('install'), /required asset unavailable/);
  assert.deepEqual(h.deleted, []);
  assert.equal(h.claims(), 0);
});

test('successful worker install precaches the app and seasonal assets', async () => {
  const h = worker();
  await h.lifecycle('install');
  assert.ok(h.precached.includes('./index.html'));
  assert.ok(h.precached.includes('./festive.js'));
  assert.ok(h.precached.includes('./festive.css'));
  assert.ok(h.precached.includes('./snowflake.svg'));
});

test('activation removes only obsolete splitapp caches', async () => {
  const h = worker();
  await h.lifecycle('activate');
  assert.deepEqual(h.deleted, ['splitapp-old']);
  assert.equal(h.claims(), 1);
});

test('HTTP 503 returns the cached app without replacing it with an error page', async () => {
  const h = worker({ status: 503, cached: { './': '<h1>last working app</h1>' } });
  const response = await h.navigate();
  assert.equal(response.status, 200);
  assert.equal(await response.text(), '<h1>last working app</h1>');
  assert.deepEqual(h.writes, []);
});

test('a rejected network request returns the cached app', async () => {
  const h = worker({ networkError: true, cached: { './': '<h1>offline app</h1>' } });
  const response = await h.navigate();
  assert.equal(response.status, 200);
  assert.equal(await response.text(), '<h1>offline app</h1>');
  assert.deepEqual(h.writes, []);
});

test('navigation falls back to the cached index when the root cache is absent', async () => {
  const h = worker({ networkError: true, cached: { './index.html': '<h1>cached index</h1>' } });
  const response = await h.navigate();
  assert.equal(await response.text(), '<h1>cached index</h1>');
  assert.deepEqual(h.lookups, ['./', './index.html']);
  assert.deepEqual(h.writes, []);
});

test('navigation without network or cached HTML returns an explicit error response', async () => {
  const h = worker({ networkError: true });
  const response = await h.navigate();
  assert.ok(response instanceof Response);
  assert.equal(response.type, 'error');
  assert.equal(response.status, 0);
  assert.deepEqual(h.writes, []);
});

test('successful navigation returns and caches the current HTML', async () => {
  const h = worker({ cached: { './': '<h1>previous app</h1>' } });
  const response = await h.navigate();
  assert.equal(response.status, 200);
  assert.equal(await response.text(), '<h1>current app</h1>');
  assert.deepEqual(h.writes, [{ key: './', status: 200, body: '<h1>current app</h1>' }]);
});
