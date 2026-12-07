const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, baseExpense, group, clone } = require('./harness.cjs');

const december = { now: '2026-12-02T12:00:00' };
const totals = h => [h.node('#sum-total').textContent, h.node('#sum-mine').textContent, h.node('#sum-count').textContent];

test('initial statistics count only current-month costs and shares, excluding past and future months', () => {
  const h = harness(group([
    baseExpense({ id: 'past', date: '2026-11-30', cost: 700 }),
    baseExpense({ id: 'current1', date: '2026-12-01', cost: 101 }),
    baseExpense({ id: 'current2', date: '2026-12-31', cost: 299 }),
    baseExpense({ id: 'future', date: '2027-01-01', cost: 900 }),
  ]), undefined, december);
  h.api.renderExpenses();
  assert.equal(h.api.state.statsScope, '2026-12');
  assert.equal(h.node('#stats-scope').value, '2026-12');
  assert.deepEqual(totals(h), [h.api.fmt(400, 'TWD'), h.api.fmt(201, 'TWD'), 2]);
  assert.equal(h.writes.length, 0);
});

test('a month with no entries stays selected at zero instead of silently showing historical spending', () => {
  const h = harness(group([baseExpense({ date: '2026-11-30', cost: 400 })]), undefined, december);
  h.api.renderExpenses();
  assert.equal(h.node('#stats-scope').value, '2026-12');
  assert.match(h.node('#stats-scope').innerHTML, /value="2026-12"/);
  assert.deepEqual(totals(h), [h.api.fmt(0, 'TWD'), h.api.fmt(0, 'TWD'), 0]);
  h.api.state.statsScope = 'all'; h.api.renderExpenses();
  assert.equal(h.node('#stats-scope').value, 'all');
  assert.deepEqual(totals(h), [h.api.fmt(400, 'TWD'), h.api.fmt(200, 'TWD'), 1]);
  h.api.state.statsScope = '2026-11'; h.api.renderExpenses();
  assert.equal(h.node('#stats-scope').value, '2026-11');
  assert.deepEqual(totals(h), [h.api.fmt(400, 'TWD'), h.api.fmt(200, 'TWD'), 1]);
  h.api.state.group.expenses = []; h.api.renderExpenses();
  assert.equal(h.node('#stats-scope').value, '2026-11');
  assert.deepEqual(totals(h), [h.api.fmt(0, 'TWD'), h.api.fmt(0, 'TWD'), 0]);
});

test('clearing the current month does not revert statistics to all-time totals', () => {
  const h = harness(group([
    baseExpense({ id: 'old', date: '2026-11-30', cost: 500 }),
    baseExpense({ id: 'current', date: '2026-12-01', cost: 100 }),
  ]), undefined, december);
  h.api.renderExpenses();
  h.api.state.group.expenses = [h.api.state.group.expenses[0]];
  h.api.renderExpenses();
  assert.equal(h.node('#stats-scope').value, '2026-12');
  assert.deepEqual(totals(h), [h.api.fmt(0, 'TWD'), h.api.fmt(0, 'TWD'), 0]);
});

test('loading another group resets the default correctly across a year boundary', () => {
  const h = harness(group([baseExpense({ date: '2026-12-31', cost: 200 })]), undefined, { now: '2027-01-01T12:00:00' });
  h.api.state.statsScope = 'all';
  h.api.loadGroup('moo-winnie-next');
  h.api.renderExpenses();
  assert.equal(h.api.state.statsScope, '2027-01');
  assert.equal(h.node('#stats-scope').value, '2027-01');
  assert.match(h.node('#stats-scope').innerHTML, /2026年12月/);
  assert.deepEqual(totals(h), [h.api.fmt(0, 'TWD'), h.api.fmt(0, 'TWD'), 0]);
});

test('a completely empty group still offers and selects the current month', () => {
  const h = harness(group([]), undefined, december);
  h.api.renderExpenses();
  assert.equal(h.node('#stats-scope').value, '2026-12');
  assert.match(h.node('#stats-scope').innerHTML, /value="2026-12"/);
  assert.deepEqual(totals(h), [h.api.fmt(0, 'TWD'), h.api.fmt(0, 'TWD'), 0]);
});

test('VND is accepted when creating a group and is stored as its currency', async () => {
  const h = harness(group([]), undefined, december);
  await h.api.createGroup('越南旅行', 'VND', 'A');
  const created = h.get(`groups/${h.api.state.groupId}`);
  assert.equal(created.meta.currency, 'VND');
  assert.equal(created.meta.name, '越南旅行');
  assert.match(h.api.CURRENCIES.VND.label, /越南/);
});

test('VND expense values and integer shares are preserved without currency conversion', async () => {
  const data = group([]); data.meta.currency = 'VND';
  const h = harness(data, undefined, december);
  await h.save({ cost: 150001, date: '2026-12-02' });
  const expense = h.expenses()[0];
  assert.equal(expense.cost, 150001);
  assert.deepEqual(Object.values(h.api.getShares(expense)), [75001, 75000]);
  h.api.state.group = clone(h.currentGroup()); h.api.renderExpenses();
  assert.match(h.node('#sum-total').textContent, /₫/);
  assert.equal(h.node('#sum-total').textContent.replace(/\D/g, ''), '150001');
  assert.equal(h.node('#sum-mine').textContent.replace(/\D/g, ''), '75001');
});

test('choosing VND remains allowed only before a group has expense history', async () => {
  const empty = harness(group([]));
  assert.equal(await empty.api.saveField('meta/currency', 'VND'), true);
  assert.equal(empty.currentGroup().meta.currency, 'VND');
  const existing = harness(); const before = clone(existing.currentGroup());
  assert.equal(await existing.api.saveField('meta/currency', 'VND'), false);
  assert.deepEqual(existing.currentGroup(), before);
});
