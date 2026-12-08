const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { harness, group, clone, GROUP_ID } = require('./harness.cjs');

for (const [label, error, privateDetails] of [
  ['Safari runtime error', new TypeError('e.hasOwnProperty is not a function'), /hasOwnProperty|not a function/],
  ['localized SDK diagnostic', new Error('診斷紀錄：無法剖析暫存物件（traceToken SAVE_ITEM_42）'), /診斷紀錄|暫存物件|traceToken|SAVE_ITEM_42/],
]) {
  test(`a failed custom split hides the ${label} and can be saved by retrying the same form`, async () => {
    const h = harness(group([], ['A', 'B', 'C']));
    const before = clone(h.currentGroup());
    const shares = { A: 8010, B: 10000, C: 6020 };
    h.transactionPlans.push({ before() { throw error; } });
    await h.save({ title: '十二月房租', cost: 24030, custom: true, parts: Object.keys(shares), shares });

    const message = h.toasts.at(-1);
    assert.doesNotMatch(message, privateDetails);
    assert.match(message, /儲存|寫入|重試|再試/);
    assert.deepEqual(h.currentGroup(), before);
    assert.equal(h.committed().length, 0);
    assert.equal(h.node('#modal-expense').classList.contains('show'), true);
    assert.equal(h.node('#modal-expense-ok').disabled, false);
    assert.equal(h.node('#ex-cost').value, '24030');
    assert.equal(h.node('#ex-title').value, '十二月房租');

    await h.settle(h.api.saveExpense());
    assert.equal(h.expenses().length, 1);
    assert.deepEqual(h.expenses()[0].shares, shares);
    assert.equal(h.expenses()[0].cost, 24030);
  });
}

for (const [label, error, privateDetails] of [
  ['permission denial', new Error('permission_denied'), /permission_denied/i],
  ['unrecognized read error', new Error('snapshot decoder failed at decodeGroup:54'), /snapshot|decoder|decodeGroup/],
]) {
  test(`group subscription ${label} gives a readable loading message`, () => {
    const h = harness();
    let cancel;
    h.ctx.onValue = (_path, _snapshot, onCancel) => {
      cancel = onCancel;
      return () => {};
    };
    h.api.loadGroup(GROUP_ID);
    cancel(error);

    const message = h.toasts.at(-1);
    assert.doesNotMatch(message, privateDetails);
    assert.doesNotMatch(message, /儲存|寫入/);
    assert.match(message, /群組|帳本|載入|讀取/);
    assert.equal(h.writes.length, 0);
  });
}

test('a rejected currency change still explains the existing expenses', async () => {
  const h = harness();
  const before = clone(h.currentGroup());
  assert.equal(await h.api.saveField('meta/currency', 'VND'), false);
  const message = h.toasts.at(-1);
  assert.match(message, /支出|帳目/);
  assert.match(message, /幣別|貨幣/);
  assert.deepEqual(h.currentGroup(), before);
});

test('recent groups and the switcher show readable labels for old saved currencies', () => {
  const h = harness();
  for (const [currency, expected] of [[{}, '幣別不明'], ['VND', '越南盾'], ['USD', 'USD']]) {
    h.storage.set('splitapp.knownGroups', JSON.stringify([{ id: GROUP_ID, name: '聚餐', currency }]));
    vm.runInContext('renderHome(); openSwitcher();', h.ctx);
    for (const selector of ['#home-recent-list', '#switcher-list']) {
      assert.ok(h.node(selector).innerHTML.includes(expected));
      assert.doesNotMatch(h.node(selector).innerHTML, /\[object Object\]/);
    }
  }
});

test('a late error from a superseded read of the same group does not notify the user', () => {
  const h = harness();
  const cancellations = [];
  h.ctx.onValue = (_path, _snapshot, onCancel) => {
    cancellations.push(onCancel);
    return () => {};
  };
  h.api.loadGroup(GROUP_ID);
  h.api.loadGroup(GROUP_ID);
  cancellations[0](new Error('permission_denied'));
  assert.equal(h.toasts.length, 0);
});
