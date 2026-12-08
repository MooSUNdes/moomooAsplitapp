const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { harness, baseExpense, group } = require('./harness.cjs');

function renderDates(dates, expandedMonths = [], expandedDates = []) {
  const records = dates.map((date, i) => baseExpense({ id: String(i), date }));
  const h = harness(group(records), undefined, { now: '2026-12-08T12:00:00' });
  h.api.state.expandedMonths = new Set(expandedMonths);
  h.api.state.expandedDates = new Set(expandedDates);
  h.api.renderExpenses();
  return h.node('#expense-list').innerHTML;
}

test('legacy undated expenses show readable month, day and card labels alongside dated expenses', () => {
  const html = renderDates(['2026-12-08', ''], ['無月份'], ['無日期']);
  assert.match(html, />無月份</);
  assert.match(html, />無日期</);
  assert.doesNotMatch(html, /NaN|undefined/);
});

test('invalid month and day text do not leak through date labels or standalone cards', () => {
  const grouped = renderDates(['2026-14-32', '2026-12-08'], ['無月份'], ['無日期']);
  assert.match(grouped, />無月份</);
  assert.match(grouped, />無日期</);
  for (const invalid of ['unknown', '2026-12-xx', '2026-00-05', '2026-02-29']) {
    const card = renderDates([invalid]);
    assert.match(card, />無日期</);
    assert.doesNotMatch(card, /NaN|undefined/);
  }
});

test('ordinary dates retain local relative labels, cross-year headings and short card dates', () => {
  const html = renderDates(['2026-12-08', '2026-12-07', '2025-10-02'], ['2026-12', '2025-10'], ['2025-10-02']);
  for (const label of ['12 月 · 本月', '12/8 · 今天', '12/7 · 昨天', '2025 年 10 月', '2025/10/2', '10/2']) {
    assert.ok(html.includes('>' + label + '<'), label);
  }
  assert.match(renderDates(['2024-02-29']), />2\/29</);
});

function legacyLedger() {
  const dates = ['2026-12-08', '2026-11-30', 'x', 123, { legacy: true }, '2026-12-32', '', null];
  return group(dates.map((date, i) => baseExpense({ id: 'entry' + i, title: '支出' + i, date })));
}

test('all undated and malformed entries share one expandable group and remain in all-time totals', () => {
  const original = legacyLedger();
  const h = harness(original, undefined, { now: '2026-12-08T12:00:00' });
  h.api.state.expandedMonths.add('無月份');
  h.api.state.expandedDates.add('無日期');
  h.api.renderExpenses();
  assert.equal(h.node('#sum-count').textContent, 1);
  assert.equal(h.node('#sum-total').textContent, h.api.fmt(100, 'TWD'));
  h.api.state.statsScope = 'all';
  for (const sort of ['date-desc', 'date-asc', 'amount-desc', 'amount-asc']) {
    h.api.state.sort = sort;
    h.api.renderExpenses();
    const html = h.node('#expense-list').innerHTML;
    if (sort.startsWith('date')) {
      assert.equal(html.match(/data-month="無月份"/g)?.length, 1);
      assert.equal(html.match(/data-date="無日期"/g)?.length, 1);
    }
    for (let i = 2; i < original.expenses.length; i++) assert.ok(html.includes('>支出' + i + '<'));
    assert.equal(h.node('#sum-count').textContent, original.expenses.length);
    assert.equal(h.node('#sum-total').textContent, h.api.fmt(800, 'TWD'));
  }
  assert.deepEqual(h.api.state.group, original);
  assert.deepEqual(h.currentGroup(), original);
});

test('tapping the settlement source opens the exact original expense with a non-text date', () => {
  const original = legacyLedger();
  const h = harness(original);
  const source = { dataset: { id: 'entry3' } };
  h.selectors.set('#settlement-list .src-expense-btn', [source]);
  h.api.state.currentTab = 'settle';
  h.api.state.expandedPair = 'B->A';
  h.api.renderSettle();
  assert.match(h.node('#settlement-list').innerHTML, /data-id="entry3"/);
  source.onclick();
  assert.equal(h.api.state.currentTab, 'expenses');
  assert.equal(h.api.state.expandedExpense, 'entry3');
  assert.ok(h.api.state.expandedMonths.has('無月份'));
  assert.ok(h.api.state.expandedDates.has('無日期'));
  assert.match(h.node('#expense-list').innerHTML, /data-id="entry3" class="expense-edit/);
  assert.deepEqual(h.api.state.group, original);
  assert.deepEqual(h.currentGroup(), original);
});

test('selecting a different month in the statistics control ignores malformed dates', () => {
  const original = legacyLedger();
  const h = harness(original, undefined, { now: '2026-12-08T12:00:00' });
  // The shared harness stops before DOM wiring. Install the actual select handler.
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const binding = html.match(/\$\('#stats-scope'\)\.onchange\s*=[\s\S]*?\n    };/);
  assert.ok(binding);
  vm.runInContext(binding[0], h.ctx);
  h.api.renderExpenses();
  for (const month of ['2026-11', '2026-12']) {
    h.node('#stats-scope').onchange({ target: { value: month } });
    assert.deepEqual([...h.api.state.expandedDates], [month === '2026-11' ? '2026-11-30' : '2026-12-08']);
    assert.equal(h.node('#sum-count').textContent, 1);
  }
  h.node('#stats-scope').onchange({ target: { value: 'all' } });
  assert.equal(h.node('#sum-count').textContent, original.expenses.length);
  assert.deepEqual(h.api.state.group, original);
});
