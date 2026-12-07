const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, baseExpense, group, clone, plain, GROUP_ID } = require('./harness.cjs');

test('completion of an earlier save leaves a newly opened draft intact', async () => {
  const h = harness(group([]));
  const originalTransaction = h.ctx.runTransaction;
  let release;
  h.ctx.runTransaction = async (...args) => {
    const result = await originalTransaction(...args);
    await new Promise(resolve => { release = resolve; });
    return result;
  };
  h.api.openNewExpense(); h.form({ title: '第一筆' });
  const saving = h.api.saveExpense();
  await new Promise(resolve => setImmediate(resolve));
  h.api.openNewExpense(); h.form({ title: '下一筆草稿' });
  release(); await saving;
  assert.equal(h.node('#modal-expense').classList.contains('show'), true);
  assert.equal(h.node('#ex-title').value, '下一筆草稿');
  assert.equal(h.expenses()[0].title, '第一筆');
});

function unchanged(h, before) { assert.deepEqual(h.currentGroup(), before); }

test('actionable repayments use original amounts and retain both reciprocal directions', () => {
  const expenses = [baseExpense({ parts: ['B'] }), baseExpense({ id: 'e2', payer: 'B', cost: 60, parts: ['A'], whoPaid: ['B'] })];
  const h = harness(group(expenses));
  assert.deepEqual(plain(h.api.getOpenSettlement(expenses)), [
    { from: 'B', to: 'A', amount: 100 }, { from: 'A', to: 'B', amount: 60 },
  ]);
  h.api.renderSettle();
  const html = h.node('#settlement-list').innerHTML;
  assert.match(html, /NT\$ 100/); assert.match(html, /NT\$ 60/);
  assert.doesNotMatch(html, /NT\$ 40/);
});

test('historical debts remain visible after a member was removed by an old client', () => {
  const h = harness(group([baseExpense({ parts: ['Removed'] })], ['A', 'B']));
  h.api.renderSettle();
  assert.match(h.node('#settlement-list').innerHTML, /Removed/);
  assert.match(h.node('#settlement-list').innerHTML, /NT\$ 100/);
});
function noSuccess(h) { assert.equal(h.toasts.some(t => /^已改名|^已移除|^已建立|^已刪除|^已徹底刪除|^空白群組已刪除|^群組已建立|^支出已儲存/.test(t)), false, h.toasts.join('; ')); }

test('integer equal splitting conserves the total across 1600 cases', () => {
  const h = harness();
  for (let cost = 1; cost <= 200; cost++) for (let n = 1; n <= 8; n++) {
    const shares = h.api.getShares(baseExpense({ cost, parts: Array.from({ length: n }, (_, i) => `P${i}`) }));
    assert.equal(Object.values(shares).reduce((a, b) => a + b, 0), cost);
    assert.ok(Object.values(shares).every(Number.isInteger));
  }
});

test('reciprocal debt displays the difference without altering source records', () => {
  const expenses = [baseExpense({ parts: ['B'] }), baseExpense({ id: 'e2', payer: 'B', cost: 60, parts: ['A'], whoPaid: ['B'] })];
  const h = harness(group(expenses));
  assert.deepEqual(plain(h.api.getNetSettlement(expenses, ['A', 'B'])), [{ from: 'B', to: 'A', amount: 40 }]);
  assert.equal(h.committed().length, 0);
});

test('valid new equal and custom expenses retain exact whole-unit totals', async () => {
  const h = harness(group([]));
  await h.save({ cost: 101 });
  await h.save({ cost: 100, custom: true, shares: { A: 30, B: 70 } });
  assert.equal(h.expenses().length, 2);
  assert.deepEqual(h.expenses().map(e => Object.values(h.api.getShares(e)).reduce((a, b) => a + b, 0)), [101, 100]);
  assert.ok(h.expenses().every(e => e.whoPaid.includes('A')));
});

for (const cost of [-1, 0, 1.5, 5000001, Infinity, NaN, 'abc', '100oops']) {
  test(`invalid expense total is rejected: ${String(cost)}`, async () => {
    const h = harness(group([])); const before = clone(h.currentGroup());
    await h.save({ cost }); unchanged(h, before);
    assert.ok(h.toasts.length); assert.equal(h.node('#modal-expense').classList.contains('show'), true);
  });
}

for (const shares of [{ A: -50, B: 150 }, { A: 49.5, B: 50.5 }, { A: Infinity, B: 100 }, { A: 'NaN', B: 100 }, { A: 'oops', B: 100 }, { A: 20, B: 79 }, { A: 50, B: '50oops' }]) {
  test(`invalid custom split is rejected: ${JSON.stringify(shares)}`, async () => {
    const h = harness(group([])); const before = clone(h.currentGroup());
    await h.save({ custom: true, shares }); unchanged(h, before); assert.ok(h.toasts.length);
  });
}

test('zero custom share is allowed without creating an extra debt', async () => {
  const h = harness(group([]));
  await h.save({ custom: true, shares: { A: 0, B: 100 } });
  assert.equal(h.expenses().length, 1);
  assert.deepEqual(plain(h.api.getExpenseDebts(h.expenses()[0])), [{ from: 'B', to: 'A', amount: 100, paid: false }]);
});

for (const fields of [{ cost: 200 }, { payer: 'B' }, { parts: ['B'] }, { custom: true, shares: { A: 20, B: 80 } }]) {
  test(`repaid expense rejects financial edit: ${JSON.stringify(fields)}`, async () => {
    const h = harness(group([baseExpense({ whoPaid: ['A', 'B'] })])); const before = clone(h.currentGroup());
    await h.save(fields, true); unchanged(h, before); assert.ok(h.toasts.length);
  });
}

test('repaid expense still permits title and date corrections and retains unknown fields', async () => {
  const h = harness(group([baseExpense({ whoPaid: ['A', 'B'], externalNote: { keep: true } })]));
  await h.save({ title: '更正項目', date: '2026-11-30' }, true);
  assert.equal(h.expenses()[0].title, '更正項目'); assert.equal(h.expenses()[0].date, '2026-11-30');
  assert.deepEqual(h.expenses()[0].whoPaid, ['A', 'B']); assert.deepEqual(h.expenses()[0].externalNote, { keep: true });
});

test('legacy decimal custom expense can change metadata without rounding or losing repayment', async () => {
  const old = baseExpense({ cost: 100.5, mode: 'custom', shares: { A: 40.25, B: 60.25 }, whoPaid: ['A', 'B'] });
  const h = harness(group([old]));
  await h.save({ title: '歷史更正', cost: old.cost, custom: true, shares: old.shares }, true);
  assert.equal(h.expenses()[0].title, '歷史更正'); assert.equal(h.expenses()[0].cost, 100.5);
  assert.deepEqual(h.expenses()[0].shares, old.shares); assert.deepEqual(h.expenses()[0].whoPaid, old.whoPaid);
});

test('opening a legacy decimal custom expense preserves the displayed exact shares', () => {
  const h = harness(group([baseExpense({ cost: 100.5, mode: 'custom', shares: { A: 40.25, B: 60.25 } })]));
  h.api.openEditExpense('e1');
  assert.match(h.node('#ex-custom-shares').innerHTML, /value="40\.25"/);
  assert.match(h.node('#ex-custom-shares').innerHTML, /value="60\.25"/);
});

test('an unrepaid expense remains editable', async () => {
  const h = harness(); await h.save({ cost: 200 }, true);
  assert.equal(h.expenses()[0].cost, 200);
});

test('an older expense form cannot overwrite another editor', async () => {
  const h = harness(); h.api.openEditExpense('e1'); h.form({ cost: 200 });
  h.expenses()[0].title = '他人剛更新';
  const before = clone(h.currentGroup()); await h.settle(h.api.saveExpense());
  unchanged(h, before); assert.ok(h.toasts.length); assert.equal(h.node('#modal-expense').classList.contains('show'), true);
});

test('repayment arriving after opening an edit blocks financial changes', async () => {
  const h = harness(); h.api.openEditExpense('e1'); h.form({ cost: 200 });
  h.expenses()[0].whoPaid.push('B'); const before = clone(h.currentGroup());
  await h.settle(h.api.saveExpense()); unchanged(h, before);
});

test('metadata edit preserves repayment that arrived after opening the form', async () => {
  const h = harness(); h.api.openEditExpense('e1'); h.form({ title: '文字更正' });
  h.expenses()[0].whoPaid.push('B'); await h.settle(h.api.saveExpense());
  assert.equal(h.expenses()[0].title, '文字更正'); assert.deepEqual(h.expenses()[0].whoPaid, ['A', 'B']);
});

test('deleted expense is never recreated by a stale edit', async () => {
  const h = harness(); h.api.openEditExpense('e1'); h.form({ cost: 200 });
  h.put(`groups/${GROUP_ID}/expenses`, null); const before = clone(h.currentGroup());
  await h.settle(h.api.saveExpense()); unchanged(h, before); assert.ok(h.toasts.length);
});

test('saving into a concurrently deleted group does not recreate it', async () => {
  const h = harness(); h.api.openNewExpense(); h.form(); h.put(`groups/${GROUP_ID}`, null);
  await h.settle(h.api.saveExpense()); assert.equal(h.currentGroup(), null); assert.ok(h.toasts.length);
});

test('save transaction retry preserves an expense added by someone else', async () => {
  const h = harness(group([]));
  h.transactionPlans.push({ retry(h) { h.currentGroup().expenses.push(baseExpense({ id: 'concurrent' })); } });
  await h.save({ title: '我的支出' });
  assert.equal(h.expenses().length, 2); assert.equal(h.expenses().filter(e => e.id === 'concurrent').length, 1);
  assert.equal(h.writes[0].attempts.length, 2);
});

test('save failure leaves the form open and does not mutate data', async () => {
  const h = harness(); const before = clone(h.currentGroup()); h.transactionPlans.push({ fail: true });
  await h.save({ cost: 200 }, true); unchanged(h, before);
  assert.equal(h.node('#modal-expense').classList.contains('show'), true); assert.ok(h.toasts.length); noSuccess(h);
});

test('an uncommitted save is reported as a failure with the form still open', async () => {
  const h = harness(); const before = clone(h.currentGroup()); h.transactionPlans.push({ abort: true });
  await h.save({ cost: 200 }, true); unchanged(h, before);
  assert.equal(h.node('#modal-expense').classList.contains('show'), true); assert.ok(h.toasts.length); noSuccess(h);
});

test('switching groups while an expense form is open cannot write into the new group', async () => {
  const h = harness(); h.api.openEditExpense('e1'); h.form({ cost: 200 });
  h.put('groups/another-group', group()); h.api.state.groupId = 'another-group';
  const before = clone(h.server); await h.settle(h.api.saveExpense()); assert.deepEqual(h.server, before);
});

test('new expense can be appended to a group whose empty expenses field is absent', async () => {
  const h = harness(group([])); h.put(`groups/${GROUP_ID}/expenses`, null);
  await h.save({ cost: 42 }); assert.equal(h.expenses().length, 1); assert.equal(h.expenses()[0].cost, 42);
});

test('save preserves object-valued expense lists and unrelated data', async () => {
  const h = harness(); h.currentGroup().expenses = { first: baseExpense(), empty: null };
  h.currentGroup().meta.extra = 'keep'; await h.save({ title: '第二筆' });
  assert.equal(h.expenses().length, 2); assert.equal(h.expenses().find(e => e.id === 'e1').title, '午餐');
  assert.equal(h.currentGroup().meta.extra, 'keep');
});

test('save rechecks that all selected members still exist on the server', async () => {
  const h = harness(group([])); h.api.openNewExpense(); h.form(); h.currentGroup().members = ['A'];
  const before = clone(h.currentGroup()); await h.settle(h.api.saveExpense()); unchanged(h, before);
});

for (const alreadyPaid of [false, true]) {
  test(`two same-state confirmations are idempotent (${alreadyPaid ? 'cancel' : 'confirm'} repayment)`, async () => {
    const g = group([baseExpense({ whoPaid: alreadyPaid ? ['A', 'B'] : ['A'] })]);
    const server = { groups: { [GROUP_ID]: clone(g) } }, first = harness(g, server), second = harness(g, server);
    first.api.handleDebtToggle('e1', 'B', 'A'); second.api.handleDebtToggle('e1', 'B', 'A');
    await first.confirm(); await second.confirm();
    assert.equal(first.expenses()[0].whoPaid.includes('B'), !alreadyPaid);
    assert.equal(first.expenses()[0].whoPaid.filter(name => name === 'B').length, alreadyPaid ? 0 : 1);
  });
}

test('repayment confirmation rejects a changed debt amount', async () => {
  const h = harness(); h.api.handleDebtToggle('e1', 'B', 'A'); h.expenses()[0].cost = 200;
  const before = clone(h.currentGroup()); await h.confirm(); unchanged(h, before); assert.ok(h.toasts.length);
});

for (const missing of ['A', 'B']) {
  const remaining = missing === 'A' ? 'B' : 'A';
  test(`the remaining party can settle a historical debt when ${missing} was already removed`, async () => {
    const h = harness(group([baseExpense()], [remaining]));
    h.api.state.currentUser = remaining;
    h.api.handleDebtToggle('e1', 'B', 'A');
    assert.ok(h.api.state.pendingConfirm);
    await h.confirm();
    assert.deepEqual(h.expenses()[0].whoPaid, ['A', 'B']);
    assert.equal(h.expenses()[0].cost, 100);
    assert.deepEqual(h.currentGroup().members, [remaining]);
    assert.equal(h.committed().length, 1);
  });

  test(`repayment rejects ${missing} being removed after opening confirmation`, async () => {
    const h = harness(); h.api.state.currentUser = remaining;
    h.api.handleDebtToggle('e1', 'B', 'A');
    h.currentGroup().members = [remaining];
    const before = clone(h.currentGroup());
    await h.confirm();
    unchanged(h, before); assert.equal(h.committed().length, 0); assert.ok(h.toasts.length);
    assert.equal(h.toasts.includes('已記錄還款'), false);
  });

  for (const phase of ['before confirmation', 'during transaction retry']) {
    test(`historical repayment rejects ${missing} reappearing ${phase}`, async () => {
      const h = harness(group([baseExpense()], [remaining]));
      h.api.state.currentUser = remaining;
      h.api.handleDebtToggle('e1', 'B', 'A');
      const before = clone(h.expenses());
      if (phase === 'before confirmation') h.currentGroup().members.push(missing);
      else h.transactionPlans.push({ retry(h) { h.currentGroup().members.push(missing); } });
      await h.confirm();
      assert.deepEqual(h.expenses(), before);
      assert.deepEqual(h.currentGroup().members, [remaining, missing]);
      assert.equal(h.committed().length, 0); assert.ok(h.toasts.length);
      assert.equal(h.toasts.includes('已記錄還款'), false);
    });
  }
}

test('historical-member support does not let an unrelated current member confirm repayment', async () => {
  const h = harness(group([baseExpense()], ['A', 'C']));
  h.api.state.currentUser = 'C';
  const before = clone(h.currentGroup());
  h.api.handleDebtToggle('e1', 'B', 'A'); await h.confirm();
  unchanged(h, before); assert.equal(h.writes.length, 0); assert.ok(h.toasts.length);
});

test('repayment retry retains another debtor confirmation', async () => {
  const h = harness(group([baseExpense({ cost: 300, parts: ['A', 'B', 'C'] })], ['A', 'B', 'C']));
  h.api.handleDebtToggle('e1', 'B', 'A');
  h.transactionPlans.push({ retry(h) { h.expenses()[0].whoPaid.push('C'); } });
  await h.confirm(); assert.deepEqual([...h.expenses()[0].whoPaid].sort(), ['A', 'B', 'C']);
});

test('repayment failure does not change the ledger or report success', async () => {
  const h = harness(); const before = clone(h.currentGroup());
  h.api.handleDebtToggle('e1', 'B', 'A'); h.transactionPlans.push({ fail: true }); await h.confirm();
  unchanged(h, before); assert.ok(h.toasts.length); noSuccess(h);
});

test('repayment supports object-valued expenses and cannot resurrect a deleted group', async () => {
  const h = harness(); h.currentGroup().expenses = { first: baseExpense(), empty: null };
  h.api.handleDebtToggle('e1', 'B', 'A'); await h.confirm(); assert.ok(h.expenses()[0].whoPaid.includes('B'));
  const deleted = harness(); deleted.api.handleDebtToggle('e1', 'B', 'A'); deleted.put(`groups/${GROUP_ID}`, null);
  await deleted.confirm(); assert.equal(deleted.currentGroup(), null); assert.ok(deleted.toasts.length);
});

test('rename uses latest data and transaction retries preserve concurrent expenses and repayments', async () => {
  const h = harness(); h.currentGroup().unknown = { preserve: true };
  h.currentGroup().meta.avatars = { B: '🐮' };
  h.api.editMember('B');
  h.transactionPlans.push({ retry(h) {
    h.expenses()[0].whoPaid.push('B');
    h.currentGroup().expenses.push(baseExpense({ id: 'concurrent', payer: 'B', mode: 'custom', shares: { A: 30, B: 70 }, whoPaid: ['B'], extra: 'keep' }));
  } });
  await h.settle(h.api.state.pendingPrompt.onOk('新B'));
  assert.deepEqual(h.currentGroup().members, ['A', '新B']); assert.equal(h.expenses().length, 2);
  assert.ok(h.expenses()[0].whoPaid.includes('新B')); assert.equal(h.expenses()[1].payer, '新B');
  assert.deepEqual(h.expenses()[1].shares, { A: 30, '新B': 70 }); assert.equal(h.expenses()[1].extra, 'keep');
  assert.deepEqual(h.currentGroup().unknown, { preserve: true }); assert.equal(h.currentGroup().meta.avatars['新B'], '🐮');
});

test('rename tolerates Firebase object-valued member and expense lists with null entries', async () => {
  const h = harness();
  h.currentGroup().members = { 0: 'A', 2: 'B', empty: null };
  h.currentGroup().expenses = { first: baseExpense(), empty: null };
  await h.rename('B', '新B');
  assert.deepEqual(Object.values(h.currentGroup().members).filter(Boolean), ['A', '新B']);
  assert.deepEqual(h.expenses()[0].parts, ['A', '新B']);
});

test('rename checks newest duplicate names and never overwrites them', async () => {
  const h = harness(); h.api.editMember('B'); h.currentGroup().members.push('新B');
  const before = clone(h.currentGroup()); await h.settle(h.api.state.pendingPrompt.onOk('新B'));
  unchanged(h, before); noSuccess(h); assert.ok(h.toasts.length);
});

test('rename failure keeps current identity and does not report success', async () => {
  const h = harness(); h.api.state.currentUser = 'B'; const before = clone(h.currentGroup());
  h.transactionPlans.push({ fail: true }); await h.rename('B', '新B');
  unchanged(h, before); assert.equal(h.api.state.currentUser, 'B'); noSuccess(h); assert.ok(h.toasts.length);
});

test('rename cannot recreate a deleted group', async () => {
  const h = harness(); h.api.editMember('B'); h.put(`groups/${GROUP_ID}`, null);
  await h.settle(h.api.state.pendingPrompt.onOk('新B')); assert.equal(h.currentGroup(), null); noSuccess(h);
});

test('an aborted rename must not announce success or change local identity', async () => {
  const h = harness(); h.api.state.currentUser = 'B'; const before = clone(h.currentGroup());
  h.transactionPlans.push({ abort: true }); await h.rename('B', '新B');
  unchanged(h, before); assert.equal(h.api.state.currentUser, 'B'); noSuccess(h); assert.ok(h.toasts.length);
});

test('renaming the creator updates creator, identity and avatars in the same commit', async () => {
  const h = harness(); h.currentGroup().meta.avatars = { A: '🐮', B: '🐱' };
  await h.rename('A', '新A'); assert.equal(h.currentGroup().meta.creator, '新A');
  assert.equal(h.api.state.currentUser, '新A'); assert.equal(h.expenses()[0].payer, '新A');
  assert.deepEqual(h.currentGroup().meta.avatars, { '新A': '🐮', B: '🐱' });
});

test('group ID collision retries atomically and preserves the existing ledger', async () => {
  const h = harness(); const occupied = group([baseExpense({ cost: 777 })]);
  h.forceGroupRandom(0); const occupiedId = h.api.genGroupId(); h.put(`groups/${occupiedId}`, occupied);
  h.forceGroupRandom(0, 1);
  await h.settle(h.api.createGroup('新群', 'TWD', 'C'));
  assert.deepEqual(h.get(`groups/${occupiedId}`), occupied);
  assert.notEqual(h.api.state.groupId, occupiedId); assert.equal(h.writes.length, 2);
  assert.equal(h.get(`groups/${h.api.state.groupId}/meta/name`), '新群');
  assert.ok(h.writes.every(write => write.kind === 'transaction'));
});

test('group transaction collision after a first proposal retries with another ID', async () => {
  const h = harness(); const occupied = group([baseExpense({ cost: 888 })]);
  h.forceGroupRandom(0); const occupiedId = h.api.genGroupId(); h.forceGroupRandom(0, 1);
  h.transactionPlans.push({ retry(h, p) { h.put(p, occupied); } });
  await h.settle(h.api.createGroup('新群', 'TWD', 'C'));
  assert.deepEqual(h.get(`groups/${occupiedId}`), occupied); assert.equal(h.writes[0].attempts.length, 2);
  assert.equal(h.get(`groups/${h.api.state.groupId}/meta/name`), '新群');
});

test('persistent group collisions stop after ten attempts without overwriting data', async () => {
  const h = harness(); const occupied = group(); h.forceGroupRandom(0);
  const occupiedId = h.api.genGroupId(); h.put(`groups/${occupiedId}`, occupied);
  await assert.rejects(h.api.createGroup('新群', 'TWD', 'C'), /群組碼/);
  assert.deepEqual(h.get(`groups/${occupiedId}`), occupied); assert.equal(h.writes.length, 10);
  assert.equal(h.api.state.groupId, GROUP_ID); noSuccess(h);
});

test('group creation network failure does not remember or announce a nonexistent group', async () => {
  const h = harness(); const before = clone(h.server); h.transactionPlans.push({ fail: true });
  await assert.rejects(h.api.createGroup('新群', 'TWD', 'C'), /network/);
  assert.deepEqual(h.server, before); assert.equal(h.api.state.groupId, GROUP_ID);
  assert.equal(h.storage.get('splitapp.lastGroup'), undefined); noSuccess(h);
});

test('zero personal net still shows unsettled when both payable and receivable remain', () => {
  const expenses = [baseExpense({ parts: ['B'] }), baseExpense({ id: 'e2', payer: 'C', parts: ['A'], whoPaid: ['C'] })];
  const h = harness(group(expenses, ['A', 'B', 'C'])); h.api.renderSettle();
  assert.doesNotMatch(h.node('#personal-status-label').innerHTML, /已結清|兩不相欠/);
  assert.equal(h.api.getNetSettlement(expenses, ['A', 'B', 'C']).length, 2);
});

test('a genuinely settled member still sees settled status', () => {
  const h = harness(group([baseExpense({ whoPaid: ['A', 'B'] })])); h.api.renderSettle();
  assert.match(h.node('#personal-status-label').innerHTML, /已結清|兩不相欠/);
});

for (const whoPaid of [['A'], ['A', 'B']]) {
  test(`member with ${whoPaid.length === 1 ? 'unpaid' : 'settled historical'} expense cannot be removed`, async () => {
    const h = harness(group([baseExpense({ whoPaid })])); const before = clone(h.currentGroup());
    h.api.deleteMember('B'); await h.confirm(); unchanged(h, before); noSuccess(h); assert.ok(h.toasts.length);
  });
}

test('unused member can be removed without losing unrelated group data', async () => {
  const h = harness(group([], ['A', 'B'])); h.currentGroup().unknown = 'preserve';
  h.api.deleteMember('B'); await h.confirm(); assert.deepEqual(h.currentGroup().members, ['A']);
  assert.equal(h.currentGroup().unknown, 'preserve');
});

test('member removal rechecks history added after the confirmation opened', async () => {
  const h = harness(group([])); h.api.deleteMember('B'); h.currentGroup().expenses.push(baseExpense());
  const before = clone(h.currentGroup()); await h.confirm(); unchanged(h, before); noSuccess(h);
});

test('member removal transaction retry rechecks newly created history', async () => {
  const h = harness(group([])); h.api.deleteMember('B');
  h.transactionPlans.push({ retry(h) { h.currentGroup().expenses.push(baseExpense()); } });
  await h.confirm(); assert.deepEqual(h.currentGroup().members, ['A', 'B']); assert.equal(h.expenses().length, 1); noSuccess(h);
});

test('member removal failure does not report success or change members', async () => {
  const h = harness(group([])); const before = clone(h.currentGroup()); h.api.deleteMember('B');
  h.transactionPlans.push({ fail: true }); await h.confirm(); unchanged(h, before); noSuccess(h); assert.ok(h.toasts.length);
});

test('member removal handles object lists and rejects a concurrently deleted group', async () => {
  const h = harness(group([])); h.currentGroup().members = { 0: 'A', 2: 'B', empty: null };
  h.api.deleteMember('B'); await h.confirm(); assert.deepEqual(Object.values(h.currentGroup().members), ['A']);
  const deleted = harness(group([])); deleted.api.deleteMember('B'); deleted.put(`groups/${GROUP_ID}`, null);
  await deleted.confirm(); assert.equal(deleted.currentGroup(), null); noSuccess(deleted);
});

test('repaid expense cannot be deleted', async () => {
  const h = harness(group([baseExpense({ whoPaid: ['A', 'B'] })])); const before = clone(h.currentGroup());
  h.api.openEditExpense('e1'); h.api.deleteExpense(); await h.confirm();
  unchanged(h, before); assert.equal(h.committed().length, 0); noSuccess(h); assert.ok(h.toasts.length);
});

test('expense deletion rejects repayment made while confirmation is open', async () => {
  const h = harness(); h.api.openEditExpense('e1'); h.api.deleteExpense();
  h.expenses()[0].whoPaid.push('B'); const before = clone(h.currentGroup()); await h.confirm();
  unchanged(h, before); noSuccess(h); assert.equal(h.node('#modal-expense').classList.contains('show'), true);
});

test('expense deletion rejects another editor change while confirmation is open', async () => {
  const h = harness(); h.api.openEditExpense('e1'); h.api.deleteExpense();
  h.expenses()[0].title = '他人的修改'; const before = clone(h.currentGroup()); await h.confirm();
  unchanged(h, before); noSuccess(h); assert.ok(h.toasts.length);
});

test('expense deletion transaction retry rechecks incoming repayments', async () => {
  const h = harness(); h.api.openEditExpense('e1'); h.api.deleteExpense();
  h.transactionPlans.push({ retry(h) { h.expenses()[0].whoPaid.push('B'); } }); await h.confirm();
  assert.equal(h.expenses().length, 1); assert.deepEqual(h.expenses()[0].whoPaid, ['A', 'B']); noSuccess(h);
});

for (const plan of [{ fail: true }, { abort: true }]) {
  test(`failed expense deletion retains form and ledger: ${JSON.stringify(plan)}`, async () => {
    const h = harness(); const before = clone(h.currentGroup()); h.api.openEditExpense('e1'); h.api.deleteExpense();
    h.transactionPlans.push(plan); await h.confirm(); unchanged(h, before); noSuccess(h);
    assert.equal(h.node('#modal-expense').classList.contains('show'), true); assert.ok(h.toasts.length);
  });
}

test('unrepaid expense deletion succeeds and preserves other expenses and unknown fields', async () => {
  const h = harness(); h.currentGroup().extra = { keep: true };
  h.currentGroup().expenses = { first: baseExpense(), second: baseExpense({ id: 'e2', title: '保留' }), empty: null };
  h.api.openEditExpense('e1'); h.api.deleteExpense(); await h.confirm();
  assert.deepEqual(h.expenses().map(e => e.id), ['e2']); assert.deepEqual(h.currentGroup().extra, { keep: true });
  assert.equal(h.node('#modal-expense').classList.contains('show'), false); assert.match(h.toasts.join('; '), /已刪除支出/);
});

test('expense deletion cannot resurrect a deleted group or claim a missing expense was removed', async () => {
  for (const removeGroup of [false, true]) {
    const h = harness(); h.api.openEditExpense('e1'); h.api.deleteExpense();
    h.put(`groups/${GROUP_ID}${removeGroup ? '' : '/expenses'}`, null);
    const before = clone(h.server); await h.confirm(); assert.deepEqual(h.server, before); noSuccess(h);
  }
});

test('deleting with an old form after switching groups changes neither group', () => {
  const h = harness(); h.api.openEditExpense('e1'); h.put('groups/another', group());
  h.api.state.groupId = 'another'; const before = clone(h.server); h.api.deleteExpense(); assert.deepEqual(h.server, before);
  assert.equal(h.api.state.pendingConfirm, null);
});

test('existing expense history prevents changing the group currency', async () => {
  const h = harness(); const before = clone(h.currentGroup());
  assert.equal(await h.api.saveField('meta/currency', 'JPY'), false); unchanged(h, before); assert.ok(h.toasts.length);
});

test('empty group currency changes preserve unknown metadata and ledger fields', async () => {
  const h = harness(group([])); h.currentGroup().meta.extra = 'keep'; h.currentGroup().extra = 'also keep';
  assert.equal(await h.api.saveField('meta/currency', 'JPY'), true);
  assert.equal(h.currentGroup().meta.currency, 'JPY'); assert.equal(h.currentGroup().meta.extra, 'keep');
  assert.equal(h.currentGroup().extra, 'also keep');
});

test('saving the same currency remains allowed when history exists', async () => {
  const h = harness(); const before = clone(h.currentGroup());
  assert.equal(await h.api.saveField('meta/currency', 'TWD'), true); unchanged(h, before);
});

test('currency transaction retry rejects history created after its first proposal', async () => {
  const h = harness(group([]));
  h.transactionPlans.push({ retry(h) { h.currentGroup().expenses.push(baseExpense()); } });
  assert.equal(await h.api.saveField('meta/currency', 'JPY'), false);
  assert.equal(h.currentGroup().meta.currency, 'TWD'); assert.equal(h.expenses().length, 1);
});

test('renaming a group preserves object-valued expenses and extra metadata', async () => {
  const h = harness(); h.currentGroup().expenses = { first: baseExpense() }; h.currentGroup().meta.extra = true;
  const expenses = clone(h.currentGroup().expenses);
  assert.equal(await h.api.saveField('meta/name', '新群名'), true);
  assert.equal(h.currentGroup().meta.name, '新群名'); assert.equal(h.currentGroup().meta.extra, true);
  assert.deepEqual(h.currentGroup().expenses, expenses);
});

test('saveField cannot write an unsupported field or recreate a missing group', async () => {
  const h = harness(); const before = clone(h.currentGroup());
  assert.equal(await h.api.saveField('expenses', []), false); unchanged(h, before);
  h.put(`groups/${GROUP_ID}`, null); assert.equal(await h.api.saveField('meta/name', '新群名'), false);
  assert.equal(h.currentGroup(), null);
});

test('saveField reports false when the transaction fails or aborts', async () => {
  for (const plan of [{ fail: true }, { abort: true }]) {
    const h = harness(); const before = clone(h.currentGroup()); h.transactionPlans.push(plan);
    assert.equal(await h.api.saveField('meta/name', '新群名'), false); unchanged(h, before); assert.ok(h.toasts.length);
  }
});

test('old new-expense form rejects currency changed after opening the form', async () => {
  const h = harness(group([])); h.api.openNewExpense(); h.form(); h.currentGroup().meta.currency = 'JPY';
  const before = clone(h.currentGroup()); await h.settle(h.api.saveExpense()); unchanged(h, before);
  assert.equal(h.node('#modal-expense').classList.contains('show'), true); assert.ok(h.toasts.length);
});

test('adding a member retries against latest members and preserves expenses and metadata', async () => {
  const h = harness(); h.currentGroup().extra = true; const expenses = clone(h.expenses());
  h.transactionPlans.push({ retry(h) { h.currentGroup().members.push('C'); } });
  assert.equal(await h.api.addMember(' D '), true);
  assert.deepEqual(h.currentGroup().members, ['A', 'B', 'C', 'D']); assert.deepEqual(h.expenses(), expenses);
  assert.equal(h.currentGroup().extra, true);
});

test('adding a member checks the latest duplicate name during transaction retry', async () => {
  const h = harness(); h.transactionPlans.push({ retry(h) { h.currentGroup().members.push('C'); } });
  assert.equal(await h.api.addMember('C'), false); assert.equal(h.currentGroup().members.filter(m => m === 'C').length, 1);
  assert.ok(h.toasts.length);
});

test('adding a member supports object-valued lists and absent expense data', async () => {
  const h = harness(group([])); h.currentGroup().members = { 0: 'A', 2: 'B', empty: null };
  h.put(`groups/${GROUP_ID}/expenses`, null); assert.equal(await h.api.addMember('C'), true);
  assert.deepEqual(h.currentGroup().members, ['A', 'B', 'C']); assert.equal(h.expenses().length, 0);
});

test('a name retained in historical expenses cannot be reassigned to a new member', async () => {
  const h = harness(group([baseExpense()], ['A'])); const before = clone(h.currentGroup());
  assert.equal(await h.api.addMember('B'), false); unchanged(h, before); assert.ok(h.toasts.length);
});

test('addMember rejects empty, overlong, Firebase-key and prototype-sensitive names', async () => {
  const h = harness(); const before = clone(h.currentGroup());
  for (const name of ['', ' ', 'a'.repeat(16), 'a.b', 'a/b', 'a#b', 'a$b', 'a[b', '__proto__', 'constructor', 'prototype', 'hasOwnProperty']) {
    assert.equal(await h.api.addMember(name), false, name); unchanged(h, before);
  }
  assert.equal(h.committed().length, 0);
});

test('addMember failure and uncommitted transaction return false without changing data', async () => {
  for (const plan of [{ fail: true }, { abort: true }]) {
    const h = harness(); const before = clone(h.currentGroup()); h.transactionPlans.push(plan);
    assert.equal(await h.api.addMember('C'), false); unchanged(h, before); assert.ok(h.toasts.length);
  }
});

test('addMember cannot recreate a deleted group', async () => {
  const h = harness(); h.put(`groups/${GROUP_ID}`, null);
  assert.equal(await h.api.addMember('C'), false); assert.equal(h.currentGroup(), null); assert.ok(h.toasts.length);
});

test('group with expense history cannot be permanently deleted', async () => {
  const h = harness(); const before = clone(h.currentGroup()); h.api.deleteGroup(); await h.confirm();
  unchanged(h, before); assert.equal(h.committed().length, 0); noSuccess(h); assert.ok(h.toasts.length);
});

test('empty group deletion requires matching group name and preserves data on mismatch', async () => {
  const h = harness(group([])); const before = clone(h.currentGroup()); h.api.deleteGroup(); await h.confirm();
  await h.settle(h.api.state.pendingPrompt.onOk('錯誤名稱')); unchanged(h, before); noSuccess(h);
});

test('group deletion rejects history inserted after confirmation opened', async () => {
  const h = harness(group([])); h.api.deleteGroup(); await h.confirm(); h.currentGroup().expenses.push(baseExpense());
  const before = clone(h.currentGroup()); await h.settle(h.api.state.pendingPrompt.onOk('測試群組'));
  unchanged(h, before); noSuccess(h); assert.equal(h.api.state.groupId, GROUP_ID);
});

test('group deletion retries safely when someone adds an expense during the transaction', async () => {
  const h = harness(group([])); h.api.deleteGroup(); await h.confirm();
  h.transactionPlans.push({ retry(h) { h.currentGroup().expenses.push(baseExpense()); } });
  await h.settle(h.api.state.pendingPrompt.onOk('測試群組'));
  assert.equal(h.expenses().length, 1); assert.equal(h.api.state.groupId, GROUP_ID); noSuccess(h);
});

test('group deletion failures retain ledger and local active group', async () => {
  for (const plan of [{ fail: true }, { abort: true }]) {
    const h = harness(group([])); const before = clone(h.currentGroup()); h.api.deleteGroup(); await h.confirm();
    h.transactionPlans.push(plan); await h.settle(h.api.state.pendingPrompt.onOk('測試群組'));
    unchanged(h, before); assert.equal(h.api.state.groupId, GROUP_ID); noSuccess(h); assert.ok(h.toasts.length);
  }
});

test('empty group deletion commits atomically and clears only its local active identity', async () => {
  const h = harness(group([])); h.put('groups/another', group()); const other = clone(h.get('groups/another'));
  h.api.deleteGroup(); await h.confirm(); await h.settle(h.api.state.pendingPrompt.onOk('測試群組'));
  assert.equal(h.currentGroup(), null); assert.equal(h.api.state.groupId, null); assert.equal(h.api.state.currentUser, null);
  assert.deepEqual(h.get('groups/another'), other); assert.equal(h.committed().length, 1);
});
