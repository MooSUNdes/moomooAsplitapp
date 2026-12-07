const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Run the actual update controller with deterministic browser events and clock.
// No Service Worker, Firebase, browser storage, or network is used by these tests.
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const start = html.indexOf('// ===== App update controller =====');
const end = html.indexOf('// ===== End app update controller =====');
assert.ok(start >= 0 && end > start, 'The application update controller must be present');
const source = html.slice(start, end);

function emitter(extra = {}) {
  const listeners = new Map();
  return Object.assign({
    addEventListener(name, listener) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(listener);
    },
    removeEventListener(name, listener) { listeners.get(name)?.delete(listener); },
    fire(name, data = {}) {
      const event = { type: name, target: this, ...data };
      for (const listener of [...(listeners.get(name) || [])]) listener.call(this, event);
      this['on' + name]?.call(this, event);
    },
  }, extra);
}

function worker(state = 'installed') {
  return emitter({ state, messages: [], postMessage(message) { this.messages.push(message); } });
}

async function flush() { for (let i = 0; i < 20; i++) await Promise.resolve(); }

async function setup(options = {}) {
  let now = 100000, nextTimer = 1, modal = false, reloads = 0, cacheDeletes = 0;
  const timers = new Map(), nodes = new Map(), toasts = [], registers = [], updates = [];
  const state = { savingExpense: false };
  function node(selector) {
    if (!nodes.has(selector)) {
      const classes = new Set(selector === '#update-banner' ? ['hidden'] : []);
      nodes.set(selector, emitter({
        textContent: '', innerHTML: '', disabled: false, dataset: {}, style: {},
        classList: {
          add: (...values) => values.forEach(value => classes.add(value)),
          remove: (...values) => values.forEach(value => classes.delete(value)),
          contains: value => classes.has(value),
          toggle(value, force) {
            const enabled = force ?? !classes.has(value);
            if (enabled) classes.add(value); else classes.delete(value);
            return enabled;
          },
        },
        setAttribute(name, value) { this[name] = value; },
        removeAttribute(name) { delete this[name]; },
      }));
    }
    return nodes.get(selector);
  }
  const active = options.active !== undefined ? options.active
    : options.controlled === false ? null : worker('activated');
  const reg = emitter({
    active, waiting: options.waiting || null, installing: options.installing || null,
    async update() {
      updates.push(now);
      if (h.updateAction) return h.updateAction();
      return reg;
    },
  });
  const serviceWorker = emitter({
    controller: options.controlled === false ? null : active,
    async register(url, config) {
      registers.push({ url, config });
      return h.registerAction ? h.registerAction() : reg;
    },
    async getRegistration() { return options.noExistingRegistration ? undefined : reg; },
    ready: Promise.resolve(reg),
  });
  const navigator = { onLine: options.online !== false, serviceWorker };
  const document = emitter({
    readyState: 'complete', visibilityState: 'visible', hidden: false,
    querySelector(selector) {
      if (selector === '.modal.show') return modal ? node('#test-modal') : null;
      return node(selector);
    },
    querySelectorAll(selector) { return selector === '.modal.show' && modal ? [node('#test-modal')] : []; },
    getElementById: id => node('#' + id),
  });
  const window = emitter({ location: { reload() { reloads++; } } });
  function setTimer(fn, delay = 0, interval = false) {
    const id = nextTimer++;
    timers.set(id, { fn, at: now + delay, delay, interval });
    return id;
  }
  const ctx = vm.createContext({
    navigator, document, window, state, $: node, $$: selector => document.querySelectorAll(selector),
    toast: message => toasts.push(String(message)), console,
    Date: class extends Date { static now() { return now; } },
    setTimeout: (fn, delay) => setTimer(fn, delay), clearTimeout: id => timers.delete(id),
    setInterval: (fn, delay) => setTimer(fn, delay, true), clearInterval: id => timers.delete(id),
    caches: { async keys() { return ['splitapp-working']; }, async delete() { cacheDeletes++; } },
  });
  Object.assign(window, {
    setTimeout: ctx.setTimeout, clearTimeout: ctx.clearTimeout,
    setInterval: ctx.setInterval, clearInterval: ctx.clearInterval,
  });
  const h = {
    ctx, state, navigator, document, window, serviceWorker, reg, registers, updates, nodes, node, toasts,
    updateAction: options.updateAction, registerAction: options.registerAction,
    get reloads() { return reloads; }, get cacheDeletes() { return cacheDeletes; },
    get bannerVisible() { return !node('#update-banner').classList.contains('hidden'); },
    get allCopy() { return [...nodes.values()].map(n => n.textContent).concat(toasts).join(' '); },
    set modal(value) { modal = value; },
    async click(id) { node('#' + id).fire('click'); await flush(); },
    async fire(target, event, data) { target.fire(event, data); await flush(); },
    async visibility(value) {
      document.visibilityState = value; document.hidden = value !== 'visible';
      await this.fire(document, 'visibilitychange');
    },
    async advance(ms) {
      const until = now + ms;
      let count = 0;
      while (true) {
        const pending = [...timers].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
        if (!pending) break;
        assert.ok(count++ < 1000, 'Timer loop must remain bounded');
        const [id, timer] = pending;
        now = timer.at;
        if (timer.interval) timer.at += timer.delay; else timers.delete(id);
        timer.fn(); await flush();
      }
      now = until; await flush();
    },
    async installed(nextWorker) {
      nextWorker.state = 'installed'; reg.installing = null; reg.waiting = nextWorker;
      await this.fire(nextWorker, 'statechange');
    },
    async controllerChanged(nextWorker = worker('activated')) {
      serviceWorker.controller = nextWorker; reg.active = nextWorker; reg.waiting = null;
      await this.fire(serviceWorker, 'controllerchange');
    },
  };
  vm.runInContext(source + '\ninitAppUpdates();', ctx, { filename: 'index.html:update-controller' });
  await flush();
  return h;
}

test('an update already waiting when the app reopens is shown immediately', async () => {
  const next = worker(), h = await setup({ waiting: next });
  assert.equal(h.bannerVisible, true);
  assert.equal(h.reloads, 0);
  assert.equal(next.messages.length, 0);
});

test('an already downloaded update remains visible while offline', async () => {
  const next = worker(), h = await setup({ waiting: next, online: false });
  assert.equal(h.bannerVisible, true);
  assert.equal(h.updates.length, 0);
  assert.equal(h.reloads, 0);
});

test('offline registration failure still discovers a previously downloaded update', async () => {
  const next = worker(), h = await setup({ waiting: next, online: false,
    registerAction: () => Promise.reject(new Error('offline')) });
  assert.equal(h.bannerVisible, true);
  assert.equal(h.updates.length, 0);
  assert.equal(h.reloads, 0);
});

test('failed registration without an existing worker can be retried when online', async () => {
  const h = await setup({ noExistingRegistration: true,
    registerAction: () => Promise.reject(new Error('offline')) });
  assert.equal(h.updates.length, 0);
  h.registerAction = null;
  await h.fire(h.window, 'online');
  assert.equal(h.registers.length, 2);
  assert.equal(h.updates.length, 1);
});

test('an update already installing at startup is observed until it is ready', async () => {
  const next = worker('installing'), h = await setup({ installing: next });
  assert.equal(h.bannerVisible, false);
  await h.installed(next);
  assert.equal(h.bannerVisible, true);
  assert.equal(h.reloads, 0);
});

test('a worker that finished installation before its listener was attached is still shown', async () => {
  const h = await setup({ installing: worker('installed') });
  assert.equal(h.bannerVisible, true);
  assert.equal(h.reloads, 0);
});

test('a future updatefound event shows the update after download completes', async () => {
  const h = await setup(), next = worker('installing');
  h.reg.installing = next;
  await h.fire(h.reg, 'updatefound');
  assert.equal(h.bannerVisible, false);
  await h.installed(next);
  assert.equal(h.bannerVisible, true);
});

test('opening an already loaded page starts registration and explicitly checks for an update', async () => {
  const h = await setup();
  assert.equal(h.registers.length, 1);
  assert.equal(h.registers[0].url, 'sw.js');
  assert.equal(h.registers[0].config.updateViaCache, 'none');
  assert.equal(h.updates.length, 1);
});

test('returning to a visible app checks again after the throttle period', async () => {
  const h = await setup();
  await h.visibility('hidden');
  await h.advance(31000);
  assert.equal(h.updates.length, 1);
  await h.visibility('visible');
  assert.equal(h.updates.length, 2);
});

test('rapid resume events are coalesced by the check throttle', async () => {
  const h = await setup();
  await h.advance(31000);
  await h.fire(h.window, 'pageshow', { persisted: true });
  await h.fire(h.window, 'focus');
  await h.visibility('visible');
  assert.equal(h.updates.length, 2);
});

test('an online event checks immediately instead of waiting for the throttle', async () => {
  const h = await setup();
  h.navigator.onLine = false;
  h.navigator.onLine = true;
  await h.fire(h.window, 'online');
  assert.equal(h.updates.length, 2);
});

test('visible app periodically checks without requiring a manual button', async () => {
  const h = await setup();
  await h.advance(60000);
  assert.equal(h.updates.length, 2);
});

test('periodic checks pause in the background and offline', async () => {
  const h = await setup();
  await h.visibility('hidden');
  await h.advance(60000);
  assert.equal(h.updates.length, 1);
  h.navigator.onLine = false;
  await h.visibility('visible');
  await h.advance(60000);
  assert.equal(h.updates.length, 1);
});

test('concurrent automatic and manual requests share the in-flight check', async () => {
  let complete;
  const pending = new Promise(resolve => { complete = resolve; });
  const h = await setup({ updateAction: () => pending });
  await h.fire(h.window, 'online');
  await h.fire(h.window, 'focus');
  await h.click('check-update-btn');
  assert.equal(h.updates.length, 1);
  assert.equal(h.node('#check-update-btn').disabled, true);
  complete(); await flush();
  assert.equal(h.reloads, 0);
  assert.equal(h.node('#check-update-btn').disabled, false);
  assert.match(h.toasts.at(-1), /最新|沒有可用的新版本/);
});

test('manual check joining an automatic check receives its eventual failure result', async () => {
  let fail;
  const pending = new Promise((resolve, reject) => { fail = reject; });
  const h = await setup({ updateAction: () => pending });
  await h.click('check-update-btn');
  assert.equal(h.updates.length, 1);
  assert.equal(h.node('#check-update-btn').disabled, true);
  fail(new Error('network unavailable')); await flush();
  assert.equal(h.node('#check-update-btn').disabled, false);
  assert.match(h.toasts.at(-1), /無法|失敗/);
  assert.equal(h.reloads, 0);
  assert.equal(h.cacheDeletes, 0);
});

test('manual check finds a waiting update without automatically applying it', async () => {
  const h = await setup(), next = worker();
  h.reg.waiting = next;
  await h.click('check-update-btn');
  assert.equal(h.bannerVisible, true);
  assert.equal(next.messages.length, 0);
  assert.equal(h.reloads, 0);
  assert.equal(h.cacheDeletes, 0);
});

test('manual checks do not mistake a slow installation for the latest version', async () => {
  const h = await setup(), next = worker('installing');
  h.reg.installing = next;
  await h.fire(h.reg, 'updatefound');
  await h.click('check-update-btn');
  await h.advance(1500);
  assert.match(h.allCopy, /下載/);
  assert.doesNotMatch(h.toasts.join(' '), /已是最新版/);
  assert.equal(h.reloads, 0);
  assert.equal(h.cacheDeletes, 0);
  await h.installed(next);
  assert.equal(h.bannerVisible, true);
});

test('checking an up-to-date app preserves caches and does not reload', async () => {
  const h = await setup();
  await h.click('check-update-btn');
  await h.advance(2000);
  assert.equal(h.reloads, 0);
  assert.equal(h.cacheDeletes, 0);
  assert.match(h.allCopy, /最新|沒有可用的新版本/);
});

test('failed manual checks preserve the current page and caches', async () => {
  const h = await setup();
  h.updateAction = () => Promise.reject(new Error('network unavailable'));
  await h.click('check-update-btn');
  await h.advance(2000);
  assert.equal(h.reloads, 0);
  assert.equal(h.cacheDeletes, 0);
  assert.doesNotMatch(h.toasts.join(' '), /已是最新版/);
  assert.ok(h.toasts.length > 0);
});

test('only explicit banner acceptance activates the waiting update and reloads once', async () => {
  const next = worker(), h = await setup({ waiting: next });
  assert.equal(next.messages.length, 0);
  await h.click('update-banner-btn');
  assert.equal(next.messages.length, 1);
  assert.equal(next.messages[0].type, 'SKIP_WAITING');
  assert.equal(h.reloads, 0);
  await h.controllerChanged(next);
  await h.controllerChanged(next);
  assert.equal(h.reloads, 1);
});

test('first install claiming the page never interrupts the user with a reload', async () => {
  const h = await setup({ controlled: false });
  await h.controllerChanged();
  assert.equal(h.reloads, 0);
});

test('explicitly accepting an existing waiting update reloads even on an uncontrolled page', async () => {
  const next = worker(), h = await setup({ controlled: false, active: worker('activated'), waiting: next });
  assert.equal(h.bannerVisible, true);
  await h.click('update-banner-btn');
  assert.equal(next.messages.length, 1);
  await h.controllerChanged(next);
  assert.equal(h.reloads, 1);
});

test('first-ever install briefly waiting before activation is not advertised as an update', async () => {
  const next = worker(), h = await setup({ controlled: false, active: null, waiting: next });
  assert.equal(h.bannerVisible, false);
  assert.equal(h.reloads, 0);
  await h.controllerChanged(next);
  assert.equal(h.bannerVisible, false);
  assert.equal(h.reloads, 0);
});

test('an uncontrolled page observes an installing update when the registration has an older active worker', async () => {
  const next = worker('installing');
  const h = await setup({ controlled: false, active: worker('activated'), installing: next });
  assert.equal(h.bannerVisible, false);
  await h.installed(next);
  assert.equal(h.bannerVisible, true);
  assert.equal(h.reloads, 0);
});

test('an update accepted by another tab offers reload instead of interrupting this page', async () => {
  const h = await setup();
  await h.controllerChanged();
  assert.equal(h.reloads, 0);
  assert.equal(h.bannerVisible, true);
  await h.click('update-banner-btn');
  assert.equal(h.reloads, 1);
});

test('an uncontrolled page can reload after another tab activates its advertised waiting update', async () => {
  const next = worker(), h = await setup({ controlled: false, active: worker('activated'), waiting: next });
  assert.equal(h.bannerVisible, true);
  next.state = 'activated';
  await h.controllerChanged(next);
  assert.equal(h.reloads, 0);
  assert.equal(h.bannerVisible, true);
  await h.click('update-banner-btn');
  assert.equal(h.reloads, 1);
  assert.equal(next.messages.length, 0);
});

test('an open editing modal protects drafts from accepting an update', async () => {
  const next = worker(), h = await setup({ waiting: next });
  h.modal = true;
  await h.click('update-banner-btn');
  assert.equal(next.messages.length, 0);
  assert.equal(h.reloads, 0);
  h.modal = false;
  await h.click('update-banner-btn');
  assert.equal(next.messages.length, 1);
});

test('an expense save in progress prevents update activation', async () => {
  const next = worker(), h = await setup({ waiting: next });
  h.state.savingExpense = true;
  await h.click('update-banner-btn');
  assert.equal(next.messages.length, 0);
  assert.equal(h.reloads, 0);
});

test('a draft opened during activation delays reload until explicitly accepted again', async () => {
  const next = worker(), h = await setup({ waiting: next });
  await h.click('update-banner-btn');
  h.modal = true;
  await h.controllerChanged(next);
  assert.equal(h.reloads, 0);
  assert.equal(h.bannerVisible, true);
  h.modal = false;
  await h.click('update-banner-btn');
  assert.equal(h.reloads, 1);
});
