const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

function bootHarness() {
  const begin = html.indexOf('// ===== App boot guard =====');
  const end = html.indexOf('// ===== End app boot guard =====');
  assert.ok(begin >= 0 && end > begin, 'A classic-script guard must handle failures before the application module can run');
  const source = html.slice(begin, end);
  const listeners = new Map(), timers = new Map();
  let nextTimer = 1, reloads = 0;
  const panel = { hidden: true }, splash = { hidden: false }, button = { onclick: null };
  const mainScript = { matches: selector => selector === 'script[type="module"]' };
  const document = {
    getElementById(id) { return { 'app-boot-error': panel, 'splash-screen': splash, 'app-boot-retry': button }[id] || null; },
    querySelector(selector) { return selector === 'script[type="module"]' ? mainScript : null; },
  };
  const location = { href: 'https://example.test/app/?g=test', reload() { reloads++; } };
  const window = {
    location,
    addEventListener(name, fn) { if (!listeners.has(name)) listeners.set(name, []); listeners.get(name).push(fn); },
    removeEventListener(name, fn) { listeners.set(name, (listeners.get(name) || []).filter(item => item !== fn)); },
  };
  const context = vm.createContext({
    document, window, location, URL,
    setTimeout(fn) { const id = nextTimer++; timers.set(id, fn); return id; },
    clearTimeout(id) { timers.delete(id); },
    localStorage: new Proxy({}, { get() { throw new Error('Boot recovery must not access account storage'); } }),
    caches: new Proxy({}, { get() { throw new Error('Boot recovery must not clear app caches'); } }),
  });
  vm.runInContext(source, context);
  return {
    panel, splash, button, mainScript, window, location,
    get reloads() { return reloads; },
    fire(name, event = {}) { for (const fn of listeners.get(name) || []) fn(event); },
    expire() { for (const [id, fn] of [...timers]) { timers.delete(id); fn(); } },
  };
}

test('a failed application dependency reveals recovery instead of leaving the splash indefinitely', () => {
  const h = bootHarness();
  h.fire('error', { target: h.mainScript });
  assert.equal(h.panel.hidden, false);
  assert.equal(h.splash.hidden, true);
  assert.equal(h.reloads, 0);
});

test('a stalled module shows recovery and retry only reloads the page', () => {
  const h = bootHarness();
  h.expire();
  assert.equal(h.panel.hidden, false);
  h.button.onclick();
  assert.equal(h.reloads, 1);
});

test('startup execution errors reveal recovery without treating unrelated image failures as fatal', () => {
  const h = bootHarness();
  h.fire('error', { target: { matches: () => false } });
  assert.equal(h.panel.hidden, true);
  h.fire('error', { target: h.window, filename: h.location.href, error: new Error('startup failed') });
  assert.equal(h.panel.hidden, false);
});

test('a successful boot clears the timeout and later runtime errors never show the boot screen', () => {
  const h = bootHarness();
  h.fire('splitapp:ready');
  h.expire();
  h.fire('error', { target: h.mainScript });
  h.fire('error', { target: h.window, filename: h.location.href, error: new Error('later error') });
  assert.equal(h.panel.hidden, true);
  assert.equal(h.splash.hidden, false);
  assert.equal(h.reloads, 0);
});

test('a slow but successful boot dismisses the timeout recovery panel', () => {
  const h = bootHarness();
  h.expire();
  assert.equal(h.panel.hidden, false);
  h.fire('splitapp:ready');
  assert.equal(h.panel.hidden, true);
});

async function readManifest(pageUrl) {
  const start = html.indexOf('// PWA manifest');
  const end = html.indexOf('// ===== 安裝教學', start);
  assert.ok(start >= 0 && end > start);
  let manifestBlob;
  class ManifestURL extends URL {
    static createObjectURL(blob) { manifestBlob = blob; return 'blob:https://example.test/manifest-id'; }
  }
  const context = vm.createContext({
    URL: ManifestURL, Blob, location: new URL(pageUrl),
    document: { createElement() { return {}; }, head: { appendChild() {} } },
  });
  vm.runInContext(html.slice(start, end), context);
  assert.ok(manifestBlob);
  return JSON.parse(await manifestBlob.text());
}

test('PWA start URL and scope resolve from its blob manifest and stay stable across entry URLs', async () => {
  for (const page of ['https://example.test/app/?g=first', 'https://example.test/app/index.html?g=second']) {
    const manifest = await readManifest(page);
    assert.equal(new URL(manifest.start_url, 'blob:https://example.test/id').href, 'https://example.test/app/');
    assert.equal(new URL(manifest.scope, 'blob:https://example.test/id').href, 'https://example.test/app/');
  }
});

test('manifest PNG size declarations match the packaged icon', async () => {
  const manifest = await readManifest('https://example.test/app/');
  for (const icon of manifest.icons) {
    const png = fs.readFileSync(path.join(root, path.basename(new URL(icon.src).pathname)));
    const actualSize = png.readUInt32BE(16) + 'x' + png.readUInt32BE(20);
    assert.ok(icon.sizes.split(/\s+/).includes(actualSize), `${icon.src} declares ${icon.sizes}, actual PNG is ${actualSize}`);
  }
});
