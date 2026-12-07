const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

// Execute the application's actual inline module, stopping before DOM event wiring.
// Firebase and DOM are memory-only doubles. Optional validation can run the SDK's
// offline serializer against raw proposals; no database or network is initialized.
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const moduleSource = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
const boundary = moduleSource.indexOf('// ===== Bind events =====');
if (boundary < 0) throw new Error('Cannot find application event-binding boundary');
const source = moduleSource.slice(0, boundary).replace(/^\s*import .*;\s*$/gm, '');
const clone = value => value === undefined ? undefined : structuredClone(value);
const plain = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const GROUP_ID = 'moo-winnie-abcd';
const baseExpense = (overrides = {}) => ({
  id: 'e1', title: '午餐', cost: 100, date: '2026-12-02', payer: 'A',
  mode: 'equal', parts: ['A', 'B'], whoPaid: ['A'], createdAt: 1, ...overrides,
});
const group = (expenses = [baseExpense()], members = ['A', 'B']) => ({
  meta: { name: '測試群組', currency: 'TWD', creator: 'A' }, members, expenses,
});

function harness(initialGroup = group(), sharedServer, options = {}) {
  const server = sharedServer || { groups: { [GROUP_ID]: clone(initialGroup) } };
  const nodes = new Map(), selectors = new Map(), writes = [], toasts = [];
  const storage = new Map(), transactionPlans = [];
  function node(selector) {
    if (!nodes.has(selector)) {
      const classes = new Set();
      let textContent = '';
      const value = {
        value: '', innerHTML: '', className: '', dataset: {}, style: {}, checked: false,
        disabled: false,
        classList: {
          add(...names) { names.forEach(name => classes.add(name)); },
          remove(...names) { names.forEach(name => classes.delete(name)); },
          contains(name) { return classes.has(name); },
          toggle(name, force) {
            const on = force === undefined ? !classes.has(name) : force;
            if (on) classes.add(name); else classes.delete(name);
            return on;
          },
        },
        focus() {}, select() {}, setAttribute(name, value) { this[name] = value; },
        removeAttribute(name) { delete this[name]; },
        querySelectorAll(s) { return selectors.get(`${selector} ${s}`) || []; },
        querySelector(s) { return node(`${selector} ${s}`); },
      };
      Object.defineProperty(value, 'textContent', {
        get() { return textContent; },
        set(text) { textContent = text; if (selector === '#toast') toasts.push(String(text)); },
      });
      nodes.set(selector, value);
    }
    return nodes.get(selector);
  }
  const get = p => p.split('/').filter(Boolean).reduce((a, k) => a?.[k], server) ?? null;
  function put(p, value) {
    const pieces = p.split('/').filter(Boolean);
    let target = server;
    for (const k of pieces.slice(0, -1)) target = target[k] ??= {};
    if (value === null) delete target[pieces.at(-1)];
    else target[pieces.at(-1)] = clone(value);
  }
  let h;
  const Clock = options.now ? class extends Date {
    constructor(...args) { super(...(args.length ? args : [options.now])); }
    static now() { return new Date(options.now).getTime(); }
  } : Date;
  const ctx = vm.createContext({
    URLSearchParams, URL, Date: Clock, console, crypto: webcrypto,
    Math: Object.assign(Object.create(Math), { random: Math.random }),
    setTimeout() { return 1; }, clearTimeout() {},
    initializeApp() { return {}; }, getDatabase() { return {}; }, ref: (_, p) => p,
    onValue() { return () => {}; },
    async fbSet(p, value) {
      const plan = transactionPlans.shift() || {};
      const record = { kind: 'set', p, value: clone(value), committed: false }; writes.push(record);
      if (plan.fail) throw new Error('network unavailable (simulated)');
      put(p, value); record.committed = true;
    },
    async fbUpdate(p, value) {
      const plan = transactionPlans.shift() || {};
      const record = { kind: 'update', p, value: clone(value), committed: false }; writes.push(record);
      if (plan.fail) throw new Error('network unavailable (simulated)');
      for (const [k, v] of Object.entries(value)) put(`${p}/${k}`, v);
      record.committed = true;
    },
    async fbRemove(p) {
      const plan = transactionPlans.shift() || {};
      const record = { kind: 'remove', p, committed: false }; writes.push(record);
      if (plan.fail) throw new Error('network unavailable (simulated)');
      put(p, null); record.committed = true;
    },
    async runTransaction(p, update) {
      const plan = transactionPlans.shift() || {};
      const record = { kind: 'transaction', p, attempts: [], committed: false };
      writes.push(record);
      if (plan.fail) throw new Error('network unavailable (simulated)');
      if (plan.before) plan.before(h, p);
      let proposed = update(clone(get(p)));
      if (proposed !== undefined) options.validateTransaction?.(proposed, p);
      record.attempts.push(clone(proposed));
      // Firebase retries an accepted proposal if its version became outdated.
      if (proposed !== undefined && plan.retry) {
        plan.retry(h, p);
        proposed = update(clone(get(p)));
        if (proposed !== undefined) options.validateTransaction?.(proposed, p);
        record.attempts.push(clone(proposed));
      }
      record.committed = proposed !== undefined && !plan.abort;
      if (record.committed) put(p, proposed);
      record.value = clone(proposed);
      return { committed: record.committed, snapshot: { val: () => clone(get(p)) } };
    },
    localStorage: {
      getItem: k => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, String(v)), removeItem: k => storage.delete(k),
    },
    location: { pathname: '/index.html', search: '' }, history: { replaceState() {} },
    document: { querySelector: node, querySelectorAll: s => selectors.get(s) || [] },
    window: { scrollTo() {} },
  });
  vm.runInContext(`${source}\nglobalThis.api = {state, getShares, getExpenseDebts,
    getNetSettlement, getOpenSettlement, getPairSources, openEditExpense, openNewExpense, saveExpense,
    handleDebtToggle, editMember, deleteMember, createGroup, renderSettle, genGroupId, ID_CHARS,
    deleteExpense, deleteGroup, saveField, addMember, renderExpenses, loadGroup, fmt, CURRENCIES, todayStr,
    openAvatarPicker};`, ctx,
    { filename: 'index.html:inline-module' });
  const api = ctx.api;
  Object.assign(api.state, { groupId: GROUP_ID, group: clone(initialGroup), currentUser: 'A' });
  function form({ title = '午餐', cost = 100, date = '2026-12-02', payer = 'A',
    custom = false, shares = {}, parts = ['A', 'B'] } = {}) {
    node('#ex-title').value = title; node('#ex-cost').value = String(cost);
    node('#ex-date').value = date; node('#ex-payer').value = payer;
    node('#ex-custom-toggle').checked = custom;
    selectors.set('#ex-parts-chips .chip.selected', parts.map(name => ({ dataset: { name } })));
    selectors.set('.custom-share-input', Object.entries(shares).map(([name, value]) => ({
      dataset: { name }, value: String(value), disabled: false,
    })));
  }
  const currentGroup = () => get(`groups/${GROUP_ID}`);
  const expenses = () => Object.values(currentGroup()?.expenses || {}).filter(Boolean);
  async function settle(result) { await result; await new Promise(resolve => setImmediate(resolve)); }
  h = { api, ctx, server, nodes, node, selectors, writes, toasts, storage, transactionPlans,
    get, put, form, currentGroup, expenses, settle,
    committed: () => writes.filter(write => write.committed),
    forceGroupRandom(...values) {
      let call = 0;
      ctx.crypto = { getRandomValues(bytes) { bytes.fill(values[Math.min(call++, values.length - 1)]); return bytes; } };
    },
    async save(values, edit = false) {
      if (edit) api.openEditExpense(edit === true ? 'e1' : edit); else api.openNewExpense();
      form(values); await settle(api.saveExpense());
    },
    async confirm() { await settle(api.state.pendingConfirm?.onOk()); },
    async rename(oldName, newName) { api.editMember(oldName); await settle(api.state.pendingPrompt?.onOk(newName)); },
  };
  return h;
}

module.exports = { harness, baseExpense, group, clone, plain, GROUP_ID };
