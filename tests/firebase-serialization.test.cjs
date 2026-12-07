const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, baseExpense, group, clone, plain } = require('./harness.cjs');

// The pinned production SDK is local and exposes only its data validation/parser
// for these tests. Do not initialize an app or connect to any database.
const sdkPromise = import('./fixtures/firebase-10.8.0/firebase-database.mjs');
async function sdkHarness(initialGroup = group([]), options = {}) {
  const sdk = await sdkPromise;
  const serialized = [];
  const h = harness(initialGroup, undefined, {
    ...options,
    validateTransaction(proposed, p) {
      sdk.testValidateFirebaseDataArg('runTransaction', proposed, new sdk.TestPath(p), false);
      // Must parse the raw callback result before structuredClone masks prototypes.
      serialized.push(sdk.testNodeFromJSON(proposed).val());
    },
  });
  h.serialized = serialized;
  return h;
}

const rentForm = {
  title: '12月房租', cost: 24030, date: '2026-12-07', payer: 'C',
  parts: ['A', 'B', 'C'], custom: true, shares: { A: 8010, B: 10000, C: 6020 },
};

test('SDK accepts the actual custom rent proposal with 24030 split as 8010 10000 6020', async () => {
  const h = await sdkHarness(group([], ['A', 'B', 'C']));
  await h.save(rentForm);
  assert.equal(h.committed().length, 1, h.toasts.join('; '));
  assert.equal(h.serialized.length, 1);
  assert.deepEqual(h.serialized[0].expenses[0].shares, rentForm.shares);
  assert.equal(h.serialized[0].expenses[0].cost, 24030);
  assert.deepEqual(h.expenses()[0].whoPaid, ['C']);
  assert.equal(h.node('#modal-expense').classList.contains('show'), false);
  assert.equal(h.node('#modal-expense-ok').disabled, false);
});

test('the pinned SDK reproduces both unsupported null-prototype and shadowed-method inputs', async () => {
  const { testNodeFromJSON } = await sdkPromise;
  const nullPrototype = Object.assign(Object.create(null), { A: 8010, B: 10000, C: 6020 });
  assert.throws(() => testNodeFromJSON({ shares: nullPrototype }), /hasOwnProperty.*not a function/);
  assert.throws(() => testNodeFromJSON({ shares: { A: 50, hasOwnProperty: 50 } }), /hasOwnProperty.*not a function/);
  assert.deepEqual(testNodeFromJSON({ shares: { ...nullPrototype } }).val().shares, rentForm.shares);
});

test('editing an unrepaid custom expense serializes changed amounts without losing unknown fields', async () => {
  const old = baseExpense({ mode: 'custom', shares: { A: 30, B: 70 }, importedNote: 'keep' });
  const h = await sdkHarness(group([old]));
  await h.save({ cost: 110, custom: true, shares: { A: 40, B: 70 } }, true);
  assert.equal(h.committed().length, 1, h.toasts.join('; '));
  assert.deepEqual(h.serialized[0].expenses[0].shares, { A: 40, B: 70 });
  assert.equal(h.serialized[0].expenses[0].cost, 110);
  assert.equal(h.serialized[0].expenses[0].importedNote, 'keep');
  assert.deepEqual(h.serialized[0].expenses[0].whoPaid, ['A']);
});

test('custom zero shares survive SDK serialization and do not become an extra debt', async () => {
  const h = await sdkHarness(group([], ['A', 'B', 'C']));
  await h.save({ cost: 100, parts: ['A', 'B', 'C'], custom: true, shares: { A: 0, B: 100, C: 0 } });
  assert.equal(h.committed().length, 1, h.toasts.join('; '));
  assert.deepEqual(h.serialized[0].expenses[0].shares, { A: 0, B: 100, C: 0 });
  assert.deepEqual(plain(h.api.getExpenseDebts(h.expenses()[0])), [{ from: 'B', to: 'A', amount: 100, paid: false }]);
});

test('SDK validates every retry while preserving concurrently added expenses and repayments', async () => {
  const prior = baseExpense({ id: 'prior', cost: 10, parts: ['B'] });
  const initial = group([prior], ['A', 'B', 'C']);
  initial.unknown = { retain: 'external metadata' };
  const h = await sdkHarness(initial);
  h.transactionPlans.push({ retry(current) {
    current.expenses()[0].whoPaid.push('B');
    current.currentGroup().expenses.push(baseExpense({ id: 'parallel', cost: 20 }));
  } });
  await h.save(rentForm);
  assert.equal(h.committed().length, 1, h.toasts.join('; '));
  assert.equal(h.serialized.length, 2);
  for (const proposal of h.serialized) {
    const rent = proposal.expenses.find(e => e.title === rentForm.title);
    assert.deepEqual(rent.shares, rentForm.shares);
  }
  const final = h.serialized[1];
  assert.deepEqual(final.unknown, initial.unknown);
  assert.equal(final.expenses.length, 3);
  assert.deepEqual(final.expenses.find(e => e.id === 'prior').whoPaid, ['A', 'B']);
  assert.equal(final.expenses.find(e => e.id === 'parallel').cost, 20);
});

test('metadata edits of paid custom expenses remain SDK-compatible and retain all payment amounts', async () => {
  const old = baseExpense({ mode: 'custom', shares: { A: 30, B: 70 }, whoPaid: ['A', 'B'], importedNote: 'keep' });
  const h = await sdkHarness(group([old]));
  await h.save({ title: '更正名稱', custom: true, shares: old.shares }, true);
  assert.equal(h.committed().length, 1, h.toasts.join('; '));
  const saved = h.serialized[0].expenses[0];
  assert.equal(saved.title, '更正名稱');
  assert.deepEqual(saved.shares, old.shares);
  assert.deepEqual(saved.whoPaid, old.whoPaid);
  assert.equal(saved.importedNote, 'keep');
});

test('ordinary avatar maps serialize through the SDK and preserve other avatars', async () => {
  const initial = group(); initial.meta.avatars = { B: '🐱' };
  const h = await sdkHarness(initial);
  const button = { dataset: { emoji: '🐮' } };
  h.selectors.set('#avatar-grid .emoji-pick-btn', [button]);
  h.api.openAvatarPicker('A');
  await h.settle(button.onclick());
  assert.equal(h.committed().length, 1, h.toasts.join('; '));
  assert.deepEqual(h.serialized[0].meta.avatars, { A: '🐮', B: '🐱' });
});

test('creating or renaming to hasOwnProperty is rejected before an SDK transaction', async () => {
  const h = await sdkHarness();
  await assert.rejects(h.api.createGroup('測試', 'TWD', 'hasOwnProperty'), /名稱|特殊|成員/);
  await h.rename('B', 'hasOwnProperty');
  assert.equal(h.committed().length, 0);
  assert.equal(h.serialized.length, 0);
  assert.deepEqual(h.currentGroup().members, ['A', 'B']);
});

test('an existing hasOwnProperty member gets an actionable rename message for custom shares', async () => {
  const h = await sdkHarness(group([], ['A', 'hasOwnProperty']));
  const before = clone(h.currentGroup());
  await h.save({ custom: true, parts: ['A', 'hasOwnProperty'], shares: { A: 30, hasOwnProperty: 70 } });
  assert.deepEqual(h.currentGroup(), before);
  assert.equal(h.committed().length, 0);
  assert.equal(h.serialized.length, 0);
  assert.match(h.toasts.join('; '), /改名|名稱/);
  assert.doesNotMatch(h.toasts.join('; '), /not a function/);
  assert.equal(h.node('#modal-expense').classList.contains('show'), true);
  assert.equal(h.node('#modal-expense-ok').disabled, false);
});

test('an existing hasOwnProperty member gets an actionable rename message for avatar writes', async () => {
  const h = await sdkHarness(group([], ['A', 'hasOwnProperty']));
  const before = clone(h.currentGroup());
  const button = { dataset: { emoji: '🐮' } };
  h.selectors.set('#avatar-grid .emoji-pick-btn', [button]);
  h.api.openAvatarPicker('hasOwnProperty');
  await h.settle(button.onclick());
  assert.deepEqual(h.currentGroup(), before);
  assert.equal(h.committed().length, 0);
  assert.equal(h.serialized.length, 0);
  assert.match(h.toasts.join('; '), /改名|名稱/);
  assert.doesNotMatch(h.toasts.join('; '), /not a function/);
});

test('renaming an existing hasOwnProperty member repairs keyed data without losing shares or repayments', async () => {
  const old = baseExpense({
    payer: 'hasOwnProperty', parts: ['A', 'hasOwnProperty'], mode: 'custom',
    shares: { A: 30, hasOwnProperty: 70 }, whoPaid: ['A', 'hasOwnProperty'],
    externalNote: { preserve: true },
  });
  const initial = group([old], ['A', 'hasOwnProperty']);
  initial.meta.avatars = { A: '🐮', hasOwnProperty: '🐱' };
  const h = await sdkHarness(initial);
  await h.rename('hasOwnProperty', 'B');
  assert.equal(h.committed().length, 1, h.toasts.join('; '));
  const stored = h.serialized[0];
  assert.deepEqual(stored.members, ['A', 'B']);
  assert.deepEqual(stored.meta.avatars, { A: '🐮', B: '🐱' });
  assert.equal(stored.expenses[0].payer, 'B');
  assert.deepEqual(stored.expenses[0].parts, ['A', 'B']);
  assert.deepEqual(stored.expenses[0].shares, { A: 30, B: 70 });
  assert.deepEqual(stored.expenses[0].whoPaid, ['A', 'B']);
  assert.deepEqual(stored.expenses[0].externalNote, { preserve: true });
});
