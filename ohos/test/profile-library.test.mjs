import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { compile } from './ets.mjs';

const store = compile('profile/ProfileStore');
const library = compile('pages/ProfileLibrary');
const first = '7:1:1:3:0:2:2,6\n\nWork';
const second = '8:2:1:9:1:6:2,6\n\nWork';
const input = Uint8Array.of(1, 2, 3).buffer;

globalThis.Trace = () => {};
globalThis.ObservedV2 = target => target;
test.after(() => {
  delete globalThis.Trace;
  delete globalThis.ObservedV2;
});

function setup(...replies) {
  const calls = [], api = {}, pages = {};
  const profile = async (path, action, revision, bytes) => {
    calls.push({ path, action, revision, bytes });
    return replies.shift();
  };
  store(api, key => {
    assert.equal(key, 'libflclash_bridge.so');
    return { default: { profile } };
  });
  library(pages, key => {
    assert.equal(key, '../profile/ProfileStore');
    return api;
  });
  return { ...api, ...pages, model: new pages.ProfileLibrary('/sandbox/files'), calls };
}

test('mounts share one read and do not lock unrelated navigation or reread after selection', async () => {
  const read = Promise.withResolvers(), select = Promise.withResolvers();
  const { model, calls, Action, selectionInput, profileName } = setup(read.promise, select.promise);
  assert.equal(calls.length, 0);
  model.load();
  model.load();
  assert.equal(model.pending, true);
  assert.equal(model.changing, false);
  await model.run(Action.Import, input);
  read.resolve(first);
  await flush();
  const shown = model.draft;
  assert.equal(profileName(shown, 2), '');
  assert.equal(profileName(shown, 6), 'Work');
  for (const index of [-1, 0, 2, 0.5, NaN]) assert.equal(model.select(shown, index), false);
  assert.equal(model.select(shown, 1), true);
  assert.equal(model.changing, true);
  assert.equal(model.select(shown, 1), false);
  await model.run(Action.Delete);
  assert.equal(model.draft, shown);
  select.resolve(second);
  await flush();
  assert.equal(model.draft.selected, 6);
  assert.equal(model.draft.proxies, 2);
  assert.equal(model.draft.previous, true);
  assert.equal(model.select(shown, 1), false);
  assert.equal(model.pending, false);
  model.load();
  await model.run(Action.Read);
  assert.deepEqual(calls, [
    { path: '/sandbox/files', action: 'read', revision: 0, bytes: new ArrayBuffer(0) },
    { path: '/sandbox/files', action: 'select', revision: 7, bytes: selectionInput(6) },
  ]);
});

test('the shared summary tracks rename, replacement, restore and deletion down to an empty library', async () => {
  const { model, Action, profileName, renameInput, calls } = setup('0:0:0:0:0', '1:1:1:1:0',
    '2:1:1:1:0:1:1,2', '3:2:1:3:0:2:1,2', '4:2:1:3:0:2:1,2\n\nWork',
    '5:1:0:1:1:2:1,2\n\nWork', '6:2:1:3:0:2:1,2\n\nWork', '7:1:1:1:0:1:1', '8:0:0:0:0');
  await model.run(Action.Read);
  await model.run(Action.Import, input);
  await model.run(Action.Add, input);
  assert.equal(model.draft.selected, 1);
  assert.equal(model.select(model.draft, 1), true);
  await flush();
  await model.run(Action.Rename, renameInput(2, 'Work'));
  model.load();
  assert.equal(profileName(model.draft, 2), 'Work');
  await model.run(Action.Import, input);
  assert.equal(model.draft.previous, true);
  assert.equal(model.draft.proxies, 1);
  await model.run(Action.Restore);
  assert.equal(model.draft.previous, false);
  assert.equal(model.draft.proxies, 2);
  await model.run(Action.Delete);
  assert.equal(model.draft.selected, 1);
  assert.equal(profileName(model.draft, 2), '');
  await model.run(Action.Delete);
  model.load();
  assert.deepEqual(model.draft.ids, []);
  assert.equal(model.draft.selected, 0);
  assert.equal(model.draft.revision, 8);
  assert.deepEqual(calls.map(c => c.revision), [0, 0, 1, 2, 3, 4, 5, 6, 7]);
});

for (const [reason, reply, code] of [
  ['unchanged revision', second.replace('8:', '7:'), 'stale'],
  ['different catalog', second.replace('2,6', '3,6'), 'stale'],
  ['renamed profile', second.replace('Work', 'Other'), 'stale'],
  ['wrong selection', first.replace('7:', '8:'), 'storage'],
  ['stale write', 'stale', 'stale'],
  ['missing vault', 'vault', 'vault'],
  ['unknown worker error', 'private data', 'storage'],
]) {
  test(`${reason} invalidates both views until one explicit retry`, async () => {
    const { model, Action, calls } = setup(first, reply, second);
    await model.run(Action.Read);
    const old = model.draft;
    assert.equal(model.select(old, 1), true);
    await flush();
    model.load();
    assert.equal(model.error, code);
    assert.equal(model.draft, undefined);
    assert.equal(model.select(old, 1), false);
    await model.run(Action.Delete);
    assert.equal(model.pending, false);
    await model.run(Action.Read);
    assert.equal(model.error, '');
    assert.equal(model.draft.selected, 6);
    assert.deepEqual(calls.map(c => c.action), ['read', 'select', 'read']);
  });
}

test('input and preview errors stay local; an unknown error is never retained as page text', async () => {
  const { model, Action } = setup('legacy', first, 'duplicate', 'group', `preview:${first}`);
  model.load();
  await flush();
  assert.equal(model.error, 'legacy');
  await model.run(Action.Read);
  const current = model.draft;
  await model.run(Action.Add, input);
  assert.equal(model.error, 'duplicate');
  await model.run(Action.Preview);
  assert.equal(model.error, 'group');
  model.load();
  assert.equal(model.error, '');
  await model.run(Action.Preview);
  assert.equal(model.draft, current);
  model.fail(new Error('file'));
  assert.equal(model.error, 'file');
  assert.equal(model.draft, current);
  model.fail(new Error('private filename'));
  assert.equal(model.error, 'storage');
  assert.equal(model.draft, undefined);
});
