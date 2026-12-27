import assert from 'node:assert/strict';
import test from 'node:test';
import { compile } from './ets.mjs';

const load = compile('profile/ProfileStore');
const directory = '/sandbox/files';
const bytes = Uint8Array.of(1, 2, 3).buffer;

function setup(handler) {
  const api = {};
  load(api, name => {
    assert.equal(name, 'libflclash_bridge.so');
    return { default: { profile: handler } };
  });
  return api;
}

test('only forwards the private root, action, expected revision and input to the native worker', async () => {
  const calls = [];
  const responses = ['0:0:0:0:0', '1:2:1:2:0', '1:2:1:2:0', '2:1:0:0:1', '3:2:1:2:0', '4:0:0:0:0'];
  const { profile, Action } = setup(async (...args) => {
    calls.push(args);
    return responses.shift();
  });
  const empty = { revision: 0, proxies: 0, groups: 0, rules: 0, previous: false };
  const first = { revision: 1, proxies: 2, groups: 1, rules: 2, previous: false };
  assert.deepEqual(await profile(directory, Action.Read, 0), empty);
  assert.deepEqual(await profile(directory, Action.Import, 0, bytes), first);
  assert.deepEqual(await profile(directory, Action.Import, 1, bytes), first);
  const other = Uint8Array.of(4).buffer;
  assert.deepEqual(await profile(directory, Action.Import, 1, other),
    { revision: 2, proxies: 1, groups: 0, rules: 0, previous: true });
  assert.deepEqual(await profile(directory, Action.Restore, 2), { ...first, revision: 3 });
  assert.deepEqual(await profile(directory, Action.Delete, 3), { ...empty, revision: 4 });
  const none = new ArrayBuffer(0);
  assert.deepEqual(calls, [
    [directory, 'read', 0, none], [directory, 'import', 0, bytes], [directory, 'import', 1, bytes],
    [directory, 'import', 1, other], [directory, 'restore', 2, none], [directory, 'delete', 3, none],
  ]);
});

test('only known short error codes cross the boundary, never native messages or input', async () => {
  for (const code of ['size', 'encoding', 'syntax', 'unsupported', 'duplicate', 'limit',
    'corrupt', 'vault', 'legacy', 'stale', 'storage']) {
    const { profile, Action } = setup(async () => code);
    await assert.rejects(profile(directory, Action.Import, 2, bytes), { message: code });
  }
  for (const handler of [() => { throw new Error('private path'); }, () => Promise.reject('private text'),
    async () => 'syntax: private text', async () => ({ message: 'secret' })]) {
    const { profile, Action } = setup(handler);
    await assert.rejects(profile(directory, Action.Read, 0), { message: 'storage' });
  }
});

test('vault and legacy pass unchanged for read and preview, but only as complete fixed codes', async () => {
  const { Action } = setup(async () => '');
  for (const operation of [Action.Read, Action.Preview]) {
    for (const code of ['vault', 'legacy']) {
      const { profile } = setup(async () => code);
      await assert.rejects(profile(directory, operation, 8), { message: code });
    }
    for (const raw of ['vault: locked', 'legacy: old draft', 'vaulted', 'legacy_draft', 'Vault', 'Legacy']) {
      const { profile } = setup(async () => raw);
      await assert.rejects(profile(directory, operation, 8), { message: 'storage' }, raw);
    }
  }
});

for (const [action, revision, values] of [
  ['read', 0, [null, 1, '', '01:1:0:0:0', '1:1:0:0:0\n', '1:1:0:0', '1:1:0:0:2', '1:1:0:0:0:0',
    '4294967296:1:0:0:0', '1:99999:2:0:0', '1:-1:0:0:0', '0:1:0:0:0', '1:0:1:0:0', '1:1:0:0:1', '2:0:0:0:1']],
  ['import', 3, ['2:1:0:0:1', '5:1:0:0:1', '4:0:0:0:0']],
  ['restore', 1, ['2:1:0:0:0']],
  ['restore', 3, ['3:1:0:0:0', '4:1:0:0:1', '4:0:0:0:0']],
  ['delete', 3, ['4:1:0:0:1', '3:0:0:0:0']],
]) {
  test(`rejects malformed or inconsistent ${action} replies at revision ${revision}`, async () => {
    for (const raw of values) {
      const { profile } = setup(async () => raw);
      await assert.rejects(profile(directory, action, revision), { message: 'storage' }, String(raw));
    }
  });
}

test('preview is read-only and accepts only an exact receipt for the displayed copy', async () => {
  const draft = { revision: 8, proxies: 1, groups: 1, rules: 3, previous: true };
  const { previewProfile } = setup(async (...args) => {
    assert.deepEqual(args, [directory, 'preview', 8, new ArrayBuffer(0)]);
    return 'preview:8:1:1:3:1';
  });
  assert.equal(await previewProfile(directory, Object.freeze(draft)), undefined);
  for (const raw of ['preview:8:1:0:3:1', 'preview:8:1:1:4:1', 'preview:8:1:1:3:0']) {
    const api = setup(async () => raw);
    await assert.rejects(api.previewProfile(directory, draft), { message: 'stale' });
  }
  for (const raw of ['scope', 'node', 'group', 'stale', 'corrupt', 'vault', 'legacy', 'storage']) {
    const api = setup(async () => raw);
    await assert.rejects(api.previewProfile(directory, draft), { message: raw });
  }
  for (const raw of ['scope', 'node', 'group', 'preview:8:1:1:3:1']) {
    const api = setup(async () => raw);
    await assert.rejects(api.profile(directory, api.Action.Read, 0), { message: 'storage' });
  }
});

test('a read reply, an extra payload or a changed revision cannot confirm an offline check', async () => {
  for (const raw of ['8:1:1:3:1', 'preview:', 'preview:08:1:1:3:1', 'preview:8:0:0:0:0', 'preview:8:2:1:3:1',
    'preview:8:1:2:3:1', 'preview:9:1:1:3:1', 'preview:7:1:1:3:1', 'preview:8:1:1:3:1:extra', 'node: private']) {
    const api = setup(async () => raw);
    await assert.rejects(api.profile(directory, api.Action.Preview, 8), { message: 'storage' });
  }
  const api = setup(async () => 'preview:8:1:1:3:1');
  await assert.rejects(api.profile(directory, api.Action.Preview, 8, bytes), { message: 'storage' });
});
