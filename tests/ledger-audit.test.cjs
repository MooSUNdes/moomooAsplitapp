const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, baseExpense, group, plain } = require('./harness.cjs');

const december = { now: '2026-12-07T12:00:00' };

// These names pass the application's member validation and can be entered in
// ordinary UI flows. A member excluded from a custom expense owes zero, even
// when their name matches an inherited property on the stored shares object.
for (const name of ['toString', 'valueOf', 'toLocaleString', 'isPrototypeOf']) {
  test(`custom expense excludes ${name} without an inherited-property personal total`, async () => {
    const expense = baseExpense({ mode: 'custom', shares: { A: 40, B: 60 } });
    const h = harness(group([expense]), undefined, december);
    assert.equal(await h.api.addMember(name), true, 'name is accepted by the real member creation path');
    h.api.state.group.members.push(name);
    h.api.state.currentUser = name;
    h.api.renderExpenses();
    assert.equal(h.node('#sum-mine').textContent, h.api.fmt(0, 'TWD'));
    assert.equal(h.api.getShares(expense)[name], undefined);
    assert.deepEqual(plain(h.api.getExpenseDebts(expense)), [
      { from: 'B', to: 'A', amount: 60, paid: false },
    ]);
  });
}

test('numeric custom member names survive SDK array conversion without charging an excluded length member', async () => {
  const { testNodeFromJSON } = await import('./fixtures/firebase-10.8.0/firebase-database.mjs');
  const expense = baseExpense({
    payer: '0', parts: ['0', '1'], mode: 'custom', shares: { 0: 40, 1: 60 }, whoPaid: ['0'],
  });
  const initial = group([expense], ['0', '1', 'length']);
  initial.meta.creator = '0';
  const stored = testNodeFromJSON(initial).val();
  assert.equal(Array.isArray(stored.expenses[0].shares), true, 'real Firebase snapshot returns a dense numeric map as an array');
  const h = harness(stored, undefined, december);
  h.api.state.currentUser = 'length';
  h.api.renderExpenses();
  assert.equal(h.node('#sum-mine').textContent, h.api.fmt(0, 'TWD'));
  assert.equal(h.api.getShares(stored.expenses[0]).length, undefined);
  assert.deepEqual(plain(h.api.getExpenseDebts(stored.expenses[0])), [
    { from: '1', to: '0', amount: 60, paid: false },
  ]);
});

test('an own custom share with a prototype-like member name retains its exact amount and repayment', () => {
  const expense = baseExpense({
    parts: ['A', 'toString', 'valueOf'], mode: 'custom',
    shares: { A: 0, toString: 40, valueOf: 60 }, whoPaid: ['A', 'toString'],
  });
  const h = harness(group([expense], ['A', 'toString', 'valueOf']), undefined, december);
  h.api.state.currentUser = 'toString';
  h.api.renderExpenses();
  assert.equal(h.node('#sum-mine').textContent, h.api.fmt(40, 'TWD'));
  assert.deepEqual(plain(h.api.getShares(expense)), expense.shares);
  assert.deepEqual(plain(h.api.getExpenseDebts(expense)), [
    { from: 'toString', to: 'A', amount: 40, paid: true },
    { from: 'valueOf', to: 'A', amount: 60, paid: false },
  ]);
});

for (const numericNames of [['0', '1'], ['0', '2']]) {
  test(`actual custom save and SDK read retain numeric names ${numericNames.join('/')} including sparse slots`, async () => {
    const sdk = await import('./fixtures/firebase-10.8.0/firebase-database.mjs');
    let stored;
    const initial = group([], [...numericNames, 'length']);
    initial.meta.creator = numericNames[0];
    const h = harness(initial, undefined, {
      ...december,
      validateTransaction(proposed, path) {
        sdk.testValidateFirebaseDataArg('runTransaction', proposed, new sdk.TestPath(path), false);
        stored = sdk.testNodeFromJSON(proposed).val();
      },
    });
    await h.save({
      cost: 101, payer: numericNames[0], parts: numericNames, custom: true,
      shares: { [numericNames[0]]: 40, [numericNames[1]]: 61 },
    });
    assert.equal(h.committed().length, 1, h.toasts.join('; '));
    assert.equal(Array.isArray(stored.expenses[0].shares), true);
    if (numericNames[1] === '2') assert.equal(1 in stored.expenses[0].shares, false, 'SDK snapshot really contains a hole');
    const reloaded = harness(stored, undefined, december);
    reloaded.api.state.currentUser = 'length';
    reloaded.api.renderExpenses();
    assert.equal(reloaded.node('#sum-total').textContent, reloaded.api.fmt(101, 'TWD'));
    assert.equal(reloaded.node('#sum-mine').textContent, reloaded.api.fmt(0, 'TWD'));
    assert.deepEqual(plain(reloaded.api.getShares(stored.expenses[0])), {
      [numericNames[0]]: 40, [numericNames[1]]: 61,
    });
    assert.deepEqual(plain(reloaded.api.getExpenseDebts(stored.expenses[0])), [
      { from: numericNames[1], to: numericNames[0], amount: 61, paid: false },
    ]);
  });
}
