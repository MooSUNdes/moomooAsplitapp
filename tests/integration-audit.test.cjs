const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { harness, baseExpense, group, clone, GROUP_ID } = require('./harness.cjs');

function quotaDenied(h) {
  h.ctx.localStorage.setItem = () => { const error = new Error('Storage quota exceeded'); error.name = 'QuotaExceededError'; throw error; };
}
function subscribe(h) {
  const subscriptions = [];
  h.ctx.onValue = (path, callback, cancel) => {
    const item = { path, callback, cancel, unsubscribed: false };
    subscriptions.push(item);
    return () => { item.unsubscribed = true; };
  };
  return subscriptions;
}
function emit(subscription, data) { subscription.callback({ val: () => clone(data) }); }

test('a successful cloud group creation remains successful when device storage is full', async () => {
  const h = harness(group([]));
  h.api.state.groupId = null;
  h.api.state.group = null;
  h.api.state.currentUser = null;
  quotaDenied(h);
  await assert.doesNotReject(h.api.createGroup('旅遊', 'VND', 'A'));
  const creation = h.committed().at(-1);
  assert.equal(h.committed().length, 1);
  assert.equal(h.api.state.groupId, creation.p.split('/').at(-1));
  assert.match(h.toasts.join('; '), /群組已建立/);
});

test('a group update still renders when refreshing the local recent-groups cache exceeds quota', () => {
  const h = harness(group([]));
  h.storage.set(`splitapp.user.${GROUP_ID}`, 'A');
  quotaDenied(h);
  const subscriptions = subscribe(h);
  h.api.loadGroup(GROUP_ID);
  const updated = group([baseExpense({ cost: 123, date: '2026-12-07' })]);
  assert.doesNotThrow(() => emit(subscriptions[0], updated));
  assert.equal(h.api.state.currentUser, 'A');
  assert.equal(h.node('#header-group-name').textContent, updated.meta.name);
});

for (const invalidCache of ['null', '{}', '[null]', '[{"id":"moo-winnie-abcd"},null]']) {
  test(`invalid recent-group cache ${invalidCache} cannot interrupt a Firebase snapshot`, () => {
    const h = harness(group([]));
    h.storage.set('splitapp.knownGroups', invalidCache);
    h.storage.set(`splitapp.user.${GROUP_ID}`, 'A');
    const subscriptions = subscribe(h);
    h.api.loadGroup(GROUP_ID);
    assert.doesNotThrow(() => emit(subscriptions[0], group([])));
    assert.equal(h.api.state.currentUser, 'A');
  });
}

test('blocked localStorage reads do not prevent opening the app home screen', () => {
  const h = harness(group([]));
  h.api.state.groupId = null;
  h.api.state.group = null;
  h.api.state.currentUser = null;
  h.ctx.localStorage.getItem = () => { const error = new Error('Storage is denied'); error.name = 'SecurityError'; throw error; };
  assert.doesNotThrow(() => vm.runInContext('navigate()', h.ctx));
  assert.equal(h.node('#screen-home').classList.contains('hidden'), false);
});

test('a committed own-name change retains current identity if the local identity write fails', async () => {
  const h = harness(group([]));
  h.storage.set(`splitapp.user.${GROUP_ID}`, 'A');
  quotaDenied(h);
  await h.rename('A', 'Alex');
  assert.equal(h.committed().length, 1);
  assert.deepEqual(h.currentGroup().members, ['Alex', 'B']);
  assert.equal(h.api.state.currentUser, 'Alex');
  assert.match(h.toasts.join('; '), /已改名為 Alex/);
});

test('sparse Firebase arrays render remaining expenses and members without null-row crashes', async () => {
  const sdk = await import('./fixtures/firebase-10.8.0/firebase-database.mjs');
  const data = group([baseExpense({ id: 'e1', cost: 100 }), null, baseExpense({ id: 'e2', cost: 200 })], ['A', null, 'B']);
  const snapshot = sdk.testNodeFromJSON(data).val();
  assert.equal(Array.isArray(snapshot.expenses), true);
  assert.equal(snapshot.expenses.length, 3);
  assert.equal(1 in snapshot.expenses, false, 'fixture must exercise the actual sparse SDK array hole');
  const h = harness(group([]), undefined, { now: '2026-12-07T12:00:00' });
  h.storage.set(`splitapp.user.${GROUP_ID}`, 'A');
  const subscriptions = subscribe(h);
  h.api.loadGroup(GROUP_ID);
  assert.doesNotThrow(() => emit(subscriptions[0], snapshot));
  assert.equal(h.api.state.group.members.length, 2);
  assert.equal(h.api.state.group.expenses.length, 2);
  assert.equal(h.node('#sum-count').textContent, 2);
  assert.equal(h.node('#sum-total').textContent, 'NT$ 300');
});

test('a callback from a previous subscription cannot replace the currently selected group', () => {
  const h = harness(group([]));
  const subscriptions = subscribe(h);
  const secondId = 'moo-winnie-efgh';
  const firstGroup = group([]); firstGroup.meta.name = '第一群組';
  const secondGroup = group([]); secondGroup.meta.name = '第二群組';
  h.api.loadGroup(GROUP_ID);
  h.api.state.groupId = secondId;
  h.api.state.group = null;
  h.api.loadGroup(secondId);
  assert.equal(subscriptions[0].unsubscribed, true);
  emit(subscriptions[1], secondGroup);
  emit(subscriptions[0], firstGroup);
  assert.equal(h.api.state.groupId, secondId);
  assert.equal(h.api.state.group.meta.name, secondGroup.meta.name);
});

test('an older subscription for the same group cannot overwrite its replacement snapshot', () => {
  const h = harness(group([]));
  const subscriptions = subscribe(h);
  h.api.loadGroup(GROUP_ID);
  h.api.loadGroup(GROUP_ID);
  const fresh = group([]); fresh.meta.name = '最新群組名稱';
  emit(subscriptions[1], fresh);
  emit(subscriptions[0], group([]));
  assert.equal(h.api.state.group.meta.name, fresh.meta.name);
});

test('a callback arriving after leaving a group cannot restore its data or cache entry', () => {
  const h = harness(group([]));
  const subscriptions = subscribe(h);
  h.api.loadGroup(GROUP_ID);
  h.api.state.unsubscribe();
  h.api.state.groupId = null;
  h.api.state.group = null;
  h.api.state.currentUser = null;
  h.storage.delete('splitapp.lastGroup');
  emit(subscriptions[0], group([]));
  assert.equal(h.api.state.groupId, null);
  assert.equal(h.api.state.group, null);
  assert.equal(h.storage.has('splitapp.knownGroups'), false);
});

test('failed preference writes override older persisted values until they can be persisted', () => {
  const h = harness(group([]));
  const key = `splitapp.user.${GROUP_ID}`;
  h.storage.set(key, 'A');
  const originalSet = h.ctx.localStorage.setItem;
  quotaDenied(h);
  vm.runInContext(`ls.setCurrentUser('${GROUP_ID}', 'B')`, h.ctx);
  assert.equal(h.storage.get(key), 'A', 'fixture still contains the old disk value');
  assert.equal(vm.runInContext(`ls.currentUser('${GROUP_ID}')`, h.ctx), 'B');
  h.ctx.localStorage.setItem = originalSet;
  vm.runInContext(`ls.setCurrentUser('${GROUP_ID}', 'C')`, h.ctx);
  assert.equal(h.storage.get(key), 'C');
  // Successful persistence must not permanently hide a change from another tab.
  h.storage.set(key, 'D');
  assert.equal(vm.runInContext(`ls.currentUser('${GROUP_ID}')`, h.ctx), 'D');
});

test('a failed local removal does not silently reopen the group from an old disk value', () => {
  const h = harness(group([]));
  h.storage.set('splitapp.lastGroup', GROUP_ID);
  h.ctx.localStorage.removeItem = () => { throw new Error('Storage is denied'); };
  vm.runInContext('ls.setLastGroup(null)', h.ctx);
  assert.equal(h.storage.get('splitapp.lastGroup'), GROUP_ID);
  assert.equal(vm.runInContext('ls.lastGroup()', h.ctx), null);
});

test('storage denial warns once after the current action instead of replacing its success message', () => {
  const h = harness(group([]));
  const tasks = [];
  h.ctx.setTimeout = (callback, delay) => { tasks.push({ callback, delay }); return tasks.length; };
  quotaDenied(h);
  vm.runInContext(`ls.setCurrentUser('${GROUP_ID}', 'A'); ls.setLastGroup('${GROUP_ID}'); ls.saveKnownGroups([]); toast('群組已建立');`, h.ctx);
  assert.equal(h.toasts.at(-1), '群組已建立');
  assert.equal(tasks.filter(task => task.delay === 0).length, 1);
  tasks.find(task => task.delay === 0).callback();
  assert.match(h.toasts.at(-1), /複製群組碼.*雲端帳目不受影響/);
});

test('denied access to the localStorage object itself still permits opening the app', () => {
  const h = harness(group([]));
  h.api.state.groupId = null;
  h.api.state.group = null;
  h.api.state.currentUser = null;
  Object.defineProperty(h.ctx, 'localStorage', { configurable: true, get() { throw new Error('Storage is denied'); } });
  assert.doesNotThrow(() => vm.runInContext('navigate()', h.ctx));
});

test('an obsolete Firebase cancellation does not show an error in a different group', () => {
  const h = harness(group([]));
  const subscriptions = subscribe(h);
  h.api.loadGroup(GROUP_ID);
  h.api.state.groupId = 'moo-winnie-efgh';
  h.api.loadGroup(h.api.state.groupId);
  subscriptions[0].cancel(new Error('permission_denied'));
  assert.equal(h.toasts.length, 0);
});
