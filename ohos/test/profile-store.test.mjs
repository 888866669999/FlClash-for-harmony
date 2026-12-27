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

const empty = { revision: 0, proxies: 0, groups: 0, rules: 0, previous: false, selected: 0, ids: [] };
const single = { revision: 1, proxies: 2, groups: 1, rules: 2, previous: false, selected: 1, ids: [1] };

test('only forwards the private root, action, expected revision and input to the native worker', async () => {
  const calls = [];
  const responses = ['0:0:0:0:0', '1:2:1:2:0', '1:2:1:2:0', '2:1:0:0:1', '3:2:1:2:0', '4:0:0:0:0'];
  const { profile, Action } = setup(async (...args) => {
    calls.push(args);
    return responses.shift();
  });
  assert.deepEqual(await profile(directory, Action.Read, 0), empty);
  assert.deepEqual(await profile(directory, Action.Import, 0, bytes), single);
  assert.deepEqual(await profile(directory, Action.Import, 1, bytes), single);
  const other = Uint8Array.of(4).buffer;
  assert.deepEqual(await profile(directory, Action.Import, 1, other),
    { revision: 2, proxies: 1, groups: 0, rules: 0, previous: true, selected: 1, ids: [1] });
  assert.deepEqual(await profile(directory, Action.Restore, 2), { ...single, revision: 3 });
  assert.deepEqual(await profile(directory, Action.Delete, 3), { ...empty, revision: 4 });
  const none = new ArrayBuffer(0);
  assert.deepEqual(calls, [
    [directory, 'read', 0, none], [directory, 'import', 0, bytes], [directory, 'import', 1, bytes],
    [directory, 'import', 1, other], [directory, 'restore', 2, none], [directory, 'delete', 3, none],
  ]);
});

test('selectionInput encodes a positive u32 id as four little-endian bytes', () => {
  const { selectionInput } = setup(async () => '');
  for (const [id, expected] of [
    [1, [1, 0, 0, 0]],
    [0x01020304, [4, 3, 2, 1]],
    [0xffffffff, [255, 255, 255, 255]],
  ]) {
    const buffer = selectionInput(id);
    assert.ok(buffer instanceof ArrayBuffer);
    assert.equal(buffer.byteLength, 4);
    assert.deepEqual(Array.from(new Uint8Array(buffer)), expected);
  }
  for (const id of [0, -0, -1, 1.5, NaN, Infinity, -Infinity, 4294967296, Number.MAX_SAFE_INTEGER,
    '1', null, undefined]) {
    assert.throws(() => selectionInput(id), /selection/, String(id));
  }
});

test('only known short error codes cross the boundary, never native messages or input', async () => {
  for (const code of ['size', 'encoding', 'syntax', 'unsupported', 'duplicate', 'limit',
    'corrupt', 'vault', 'legacy', 'stale', 'storage']) {
    const { profile, Action } = setup(async () => code);
    await assert.rejects(profile(directory, Action.Import, 2, bytes), { message: code });
  }
  for (const handler of [() => { throw new Error('private path'); }, () => Promise.reject('private text'),
    async () => 'syntax: private text', async () => ({ message: 'secret' }), async () => 'full: private text']) {
    const { profile, Action } = setup(handler);
    await assert.rejects(profile(directory, Action.Read, 0), { message: 'storage' });
  }
});

test('full is only an add short code and never exposes a longer reply', async () => {
  const add = setup(async () => 'full');
  assert.equal(add.Action.Add, 'add');
  assert.equal(add.Action.Select, 'select');
  assert.equal(add.isStorageError('full'), false);
  await assert.rejects(add.profile(directory, add.Action.Add, 1, bytes), { message: 'full' });
  for (const operation of [add.Action.Read, add.Action.Preview, add.Action.Import,
    add.Action.Restore, add.Action.Delete, add.Action.Select]) {
    const api = setup(async () => 'full');
    const input = operation === api.Action.Select ? api.selectionInput(1) : new ArrayBuffer(0);
    await assert.rejects(api.profile(directory, operation, 1, input), { message: 'storage' });
  }
  for (const raw of ['full: private', 'full ', 'Full', 'full\n']) {
    const api = setup(async () => raw);
    await assert.rejects(api.profile(directory, api.Action.Add, 1, bytes), { message: 'storage' }, raw);
  }
  const emptyAdd = setup(async () => 'full');
  await assert.rejects(emptyAdd.profile(directory, emptyAdd.Action.Add, 0, bytes), { message: 'storage' });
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

test('parses extended library receipts and derives legacy selection', async () => {
  const extended = setup(async () => '3:1:0:1:1:3:1,3');
  assert.deepEqual(await extended.profile(directory, extended.Action.Read, 0), {
    revision: 3, proxies: 1, groups: 0, rules: 1, previous: true, selected: 3, ids: [1, 3],
  });
  for (const [raw, expected] of [
    ['0:0:0:0:0', empty],
    ['4:0:0:0:0', { ...empty, revision: 4 }],
    ['1:2:1:2:0', single],
    ['8:1:1:3:1', { revision: 8, proxies: 1, groups: 1, rules: 3, previous: true, selected: 1, ids: [1] }],
  ]) {
    const api = setup(async () => raw);
    assert.deepEqual(await api.profile(directory, api.Action.Read, 0), expected, raw);
  }
  const ids32 = Array.from({ length: 32 }, (_, index) => index + 1);
  const boundary = setup(async () => `32:1:0:0:0:1:${ids32.join(',')}`);
  assert.deepEqual(await boundary.profile(directory, boundary.Action.Read, 0), {
    revision: 32, proxies: 1, groups: 0, rules: 0, previous: false, selected: 1, ids: ids32,
  });
  const max = setup(async () => '4294967295:1:0:0:0:4294967295:4294967295');
  assert.deepEqual(await max.profile(directory, max.Action.Read, 0), {
    revision: 4294967295, proxies: 1, groups: 0, rules: 0, previous: false,
    selected: 4294967295, ids: [4294967295],
  });
});

test('rejects malformed or inconsistent extended library receipts', async () => {
  for (const raw of [
    '3:1:0:1:1:3',
    '3:1:0:1:1:3:',
    '3:1:0:1:1:03:1,3',
    '3:1:0:1:1:3:01,3',
    '3:1:0:1:1:3:1,03',
    '3:1:0:1:1:3:0,3',
    '3:1:0:1:1:3:1,0',
    '3:1:0:1:1:3:1,3,3',
    '3:1:0:1:1:3:3,1',
    '3:1:0:1:1:3:1,4',
    '3:1:0:1:1:2:1,3',
    '3:1:0:1:1:3:1, 3',
    '3:1:0:1:1:3:1,3\n',
    '3:1:0:1:1:3:1,+3',
    '3:1:0:1:1:3:-1',
    '3:1:0:1:1:3:1,',
    '3:1:0:1:1:3:,1',
    '3:1:0:1:1:3:1,3:extra',
    '3:1:0:1:1:4294967296:1,3',
    '3:1:0:1:1:3:1,4294967296',
    '4294967296:1:0:0:0:1:1',
    '4:0:0:0:0:1:1',
  ]) {
    const api = setup(async () => raw);
    await assert.rejects(api.profile(directory, api.Action.Read, 0), { message: 'storage' }, raw);
  }
  const tooMany = `32:1:0:0:0:1:${Array.from({ length: 33 }, (_, index) => index + 1).join(',')}`;
  const api = setup(async () => tooMany);
  await assert.rejects(api.profile(directory, api.Action.Read, 0), { message: 'storage' });
});

test('add appends expected+1, preserves the old selection, and rejects invalid receipts', async () => {
  const calls = [];
  const api = setup(async (...args) => {
    calls.push(args);
    return '4:2:1:2:0:3:1,3,4';
  });
  assert.deepEqual(await api.profile(directory, api.Action.Add, 3, bytes), {
    revision: 4, proxies: 2, groups: 1, rules: 2, previous: false, selected: 3, ids: [1, 3, 4],
  });
  assert.deepEqual(calls, [[directory, 'add', 3, bytes]]);

  const legacy = setup(async () => '2:1:0:0:0:1:1,2');
  assert.deepEqual(await legacy.profile(directory, legacy.Action.Add, 1, bytes), {
    revision: 2, proxies: 1, groups: 0, rules: 0, previous: false, selected: 1, ids: [1, 2],
  });

  const ids32 = Array.from({ length: 32 }, (_, index) => index + 1);
  const full = setup(async () => `32:1:0:0:0:1:${ids32.join(',')}`);
  assert.deepEqual(await full.profile(directory, full.Action.Add, 31, bytes), {
    revision: 32, proxies: 1, groups: 0, rules: 0, previous: false, selected: 1, ids: ids32,
  });

  const max = setup(async () => '4294967295:1:0:0:0:1:1,4294967295');
  assert.deepEqual(await max.profile(directory, max.Action.Add, 4294967294, bytes), {
    revision: 4294967295, proxies: 1, groups: 0, rules: 0, previous: false,
    selected: 1, ids: [1, 4294967295],
  });

  for (const raw of [
    '4:2:1:2:0',
    '4:2:1:2:0:4:3,4',
    '4:2:1:2:0:3:1,3',
    '5:2:1:2:0:3:1,3,5',
    '4:2:1:2:0:3:1',
    '4:2:1:2:0:3:1,3,5',
  ]) {
    const bad = setup(async () => raw);
    await assert.rejects(bad.profile(directory, bad.Action.Add, 3, bytes), { message: 'storage' }, raw);
  }
  const zero = setup(async () => '1:1:0:0:0:1:1');
  await assert.rejects(zero.profile(directory, zero.Action.Add, 0, bytes), { message: 'storage' });
  const overflow = setup(async () => '4294967295:1:0:0:0:1:1,4294967295');
  await assert.rejects(overflow.profile(directory, overflow.Action.Add, 4294967295, bytes), { message: 'storage' });
  const tooMany = setup(async () => `33:1:0:0:0:1:${Array.from({ length: 33 }, (_, index) => index + 1).join(',')}`);
  await assert.rejects(tooMany.profile(directory, tooMany.Action.Add, 32, bytes), { message: 'storage' });
});

test('select accepts the matching target without increment or with a one-step switch', async () => {
  const { selectionInput } = setup(async () => '');
  const target = selectionInput(3);
  const calls = [];
  const api = setup(async (...args) => {
    calls.push(args);
    return '3:1:0:1:1:3:1,3';
  });
  assert.deepEqual(await api.profile(directory, api.Action.Select, 3, target), {
    revision: 3, proxies: 1, groups: 0, rules: 1, previous: true, selected: 3, ids: [1, 3],
  });
  assert.deepEqual(calls, [[directory, 'select', 3, target]]);

  const switched = setup(async () => '4:2:0:1:0:1:1,3');
  assert.deepEqual(await switched.profile(directory, switched.Action.Select, 3, selectionInput(1)), {
    revision: 4, proxies: 2, groups: 0, rules: 1, previous: false, selected: 1, ids: [1, 3],
  });

  const legacy = setup(async () => '3:1:1:3:1');
  assert.deepEqual(await legacy.profile(directory, legacy.Action.Select, 3, selectionInput(1)), {
    revision: 3, proxies: 1, groups: 1, rules: 3, previous: true, selected: 1, ids: [1],
  });

  const wide = 0x01020304;
  const wideApi = setup(async (...args) => {
    assert.deepEqual(Array.from(new Uint8Array(args[3])), [4, 3, 2, 1]);
    return `${wide}:1:0:0:0:${wide}:1,${wide}`;
  });
  assert.deepEqual(await wideApi.profile(directory, wideApi.Action.Select, wide, selectionInput(wide)), {
    revision: wide, proxies: 1, groups: 0, rules: 0, previous: false, selected: wide, ids: [1, wide],
  });

  const max = setup(async () => '4294967295:1:0:0:0:4294967295:4294967295');
  assert.deepEqual(await max.profile(directory, max.Action.Select, 4294967295, selectionInput(4294967295)), {
    revision: 4294967295, proxies: 1, groups: 0, rules: 0, previous: false,
    selected: 4294967295, ids: [4294967295],
  });
});

test('invalid revision or future selection never reaches storage and select never accepts an input error', async () => {
  let calls = 0;
  const api = setup(async () => {
    calls++;
    return 'syntax';
  });
  for (const revision of [0, -1, 1.5, 4294967296, NaN, Infinity, '2']) {
    await assert.rejects(api.profile(directory, api.Action.Add, revision, bytes), { message: 'storage' });
  }
  await assert.rejects(api.profile(directory, api.Action.Select, 2, api.selectionInput(3)), { message: 'storage' });
  assert.equal(calls, 0);
  await assert.rejects(api.profile(directory, api.Action.Select, 2, api.selectionInput(1)), { message: 'storage' });
  assert.equal(calls, 1);
});

test('select rejects mismatched targets, malformed inputs, and other revision changes', async () => {
  const { selectionInput } = setup(async () => '');
  for (const input of [new ArrayBuffer(0), new ArrayBuffer(3), new ArrayBuffer(5)]) {
    const api = setup(async () => '3:1:0:1:1:3:1,3');
    await assert.rejects(api.profile(directory, api.Action.Select, 3, input), { message: 'storage' });
  }
  const zero = setup(async () => '3:1:0:1:1:3:1,3');
  await assert.rejects(zero.profile(directory, zero.Action.Select, 3, new ArrayBuffer(4)), { message: 'storage' });

  for (const [raw, target] of [
    ['3:1:0:1:1:3:1,3', 1],
    ['3:1:0:1:1:1:1,3', 3],
    ['3:1:0:1:1:2:1,3', 2],
    ['2:1:0:1:1:1:1', 1],
    ['5:1:0:1:1:1:1', 1],
    ['3:0:0:0:0', 1],
  ]) {
    const api = setup(async () => raw);
    await assert.rejects(api.profile(directory, api.Action.Select, 3, selectionInput(target)),
      { message: 'storage' }, raw);
  }
});

test('delete keeps legacy receipts empty and selects the first remaining id for extended receipts', async () => {
  const api = setup(async () => '4:2:1:3:1:1:1,3');
  assert.deepEqual(await api.profile(directory, api.Action.Delete, 3), {
    revision: 4, proxies: 2, groups: 1, rules: 3, previous: true, selected: 1, ids: [1, 3],
  });
  const single = setup(async () => '4:1:0:0:0:2:2');
  assert.deepEqual(await single.profile(directory, single.Action.Delete, 3), {
    revision: 4, proxies: 1, groups: 0, rules: 0, previous: false, selected: 2, ids: [2],
  });
  for (const raw of [
    '4:2:1:3:1:3:1,3',
    '4:1:0:0:0:2:1,2',
    '4:0:0:0:0:1:1',
    '3:2:1:3:1:1:1,3',
  ]) {
    const bad = setup(async () => raw);
    await assert.rejects(bad.profile(directory, bad.Action.Delete, 3), { message: 'storage' }, raw);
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
  const draft = { revision: 8, proxies: 1, groups: 1, rules: 3, previous: true, selected: 1, ids: [1] };
  const { previewProfile } = setup(async (...args) => {
    assert.deepEqual(args, [directory, 'preview', 8, new ArrayBuffer(0)]);
    return 'preview:8:1:1:3:1';
  });
  assert.equal(await previewProfile(directory, Object.freeze(draft)), undefined);

  const extendedDraft = { revision: 8, proxies: 1, groups: 1, rules: 3, previous: true, selected: 3, ids: [1, 3] };
  const extended = setup(async () => 'preview:8:1:1:3:1:3:1,3');
  assert.deepEqual(await extended.profile(directory, extended.Action.Preview, 8), {
    revision: 8, proxies: 1, groups: 1, rules: 3, previous: true, selected: 3, ids: [1, 3],
  });
  assert.equal(await extended.previewProfile(directory, Object.freeze(extendedDraft)), undefined);

  for (const raw of ['preview:8:1:0:3:1', 'preview:8:1:1:4:1', 'preview:8:1:1:3:0',
    'preview:8:1:1:3:1:3:1,3']) {
    const api = setup(async () => raw);
    await assert.rejects(api.previewProfile(directory, draft), { message: 'stale' });
  }
  for (const raw of ['preview:8:1:1:3:1:1:1,3', 'preview:8:1:1:3:1:3:1,2,3',
    'preview:8:1:1:3:1:3:3', 'preview:8:1:1:3:1']) {
    const api = setup(async () => raw);
    await assert.rejects(api.previewProfile(directory, extendedDraft), { message: 'stale' });
  }
  for (const raw of ['scope', 'node', 'group', 'stale', 'corrupt', 'vault', 'legacy', 'storage']) {
    const api = setup(async () => raw);
    await assert.rejects(api.previewProfile(directory, draft), { message: raw });
  }
  for (const raw of ['scope', 'node', 'group', 'preview:8:1:1:3:1', 'preview:8:1:1:3:1:3:1,3']) {
    const api = setup(async () => raw);
    await assert.rejects(api.profile(directory, api.Action.Read, 0), { message: 'storage' });
  }
});

test('a read reply, an extra payload or a changed revision cannot confirm an offline check', async () => {
  for (const raw of ['8:1:1:3:1', 'preview:', 'preview:08:1:1:3:1', 'preview:8:0:0:0:0', 'preview:8:2:1:3:1',
    'preview:8:1:2:3:1', 'preview:9:1:1:3:1', 'preview:7:1:1:3:1', 'preview:8:1:1:3:1:extra', 'node: private',
    'preview:8:1:1:3:1:3:1,3:extra', 'preview:8:1:1:3:1:0:1', 'preview:8:1:1:3:1:3:3,1',
    'preview:8:1:1:3:1:3:1,9', 'preview:8:1:1:3:1:4:1,3', 'preview:8:1:1:3:1:3:1,3\n']) {
    const api = setup(async () => raw);
    await assert.rejects(api.profile(directory, api.Action.Preview, 8), { message: 'storage' });
  }
  const api = setup(async () => 'preview:8:1:1:3:1');
  await assert.rejects(api.profile(directory, api.Action.Preview, 8, bytes), { message: 'storage' });
  const extended = setup(async () => 'preview:8:1:1:3:1:3:1,3');
  await assert.rejects(extended.profile(directory, extended.Action.Preview, 8, bytes), { message: 'storage' });
});

test('renameInput encodes a trimmed UTF-16LE name after a little-endian u32 id', () => {
  const { renameInput } = setup(async () => '');
  const ascii = renameInput(0x01020304, '  Work  ');
  assert.ok(ascii instanceof ArrayBuffer);
  assert.deepEqual(Array.from(new Uint8Array(ascii)),
    [4, 3, 2, 1, 87, 0, 111, 0, 114, 0, 107, 0]);
  const unicode = renameInput(1, ' 档案😀 ');
  assert.deepEqual(Array.from(new Uint8Array(unicode)), [
    1, 0, 0, 0, 0x63, 0x68, 0x48, 0x68, 0x3d, 0xd8, 0x00, 0xde,
  ]);
  for (const name of ['a'.repeat(64), '😀'.repeat(32)]) {
    assert.equal(renameInput(1, name).byteLength, 4 + 128);
  }
  for (const id of [0, -0, -1, 1.5, NaN, Infinity, -Infinity, 4294967296, '1', null, undefined]) {
    assert.throws(() => renameInput(id, 'Work'));
  }
  for (const name of ['', '   ', 'a'.repeat(65), '😀'.repeat(33),
    'a\u0000b', 'a\u001fb', 'a\u007fb', 'a\u0085b',
    'a\u061cb', 'a\u200bb', 'a\u200eb', 'a\u202eb', 'a\u2067b',
    'a/b', 'a\\b', 'a\ud800b', 'a\udc00b', 'a\ud800', '\udc00a',
    null, undefined, 1]) {
    assert.throws(() => renameInput(1, name), { message: 'name' }, String(name));
  }
});

test('rename forwards its input and accepts expected or incremented revisions with aligned names', async () => {
  const input = setup(async () => '').renameInput(3, '工作');
  const calls = [];
  const responses = [
    '4:2:1:2:1:3:1,3\n\n工作',
    '3:2:1:2:1:3:1,3\n旧名\n工作',
  ];
  const api = setup(async (...args) => {
    calls.push(args);
    return responses.shift();
  });
  assert.equal(api.Action.Rename, 'rename');
  assert.deepEqual(await api.profile(directory, api.Action.Rename, 3, input), {
    revision: 4, proxies: 2, groups: 1, rules: 2, previous: true, selected: 3, ids: [1, 3],
    names: ['', '工作'],
  });
  assert.deepEqual(await api.profile(directory, api.Action.Rename, 3, input), {
    revision: 3, proxies: 2, groups: 1, rules: 2, previous: true, selected: 3, ids: [1, 3],
    names: ['旧名', '工作'],
  });
  assert.deepEqual(calls, [
    [directory, 'rename', 3, input],
    [directory, 'rename', 3, input],
  ]);
});

test('rename rejects malformed input and replies outside its target and revision contract', async () => {
  const input = setup(async () => '').renameInput(3, '工作');
  const overlong = new Uint8Array(4 + 65 * 2);
  new DataView(overlong.buffer).setUint32(0, 3, true);
  for (let offset = 4; offset < overlong.length; offset += 2) {
    overlong[offset] = 97;
  }
  const badInputs = [
    new ArrayBuffer(0),
    new Uint8Array([3, 0, 0, 0]).buffer,
    new Uint8Array([3, 0, 0, 0, 65]).buffer,
    new Uint8Array([0, 0, 0, 0, 65, 0]).buffer,
    new Uint8Array([3, 0, 0, 0, 32, 0, 87, 0, 111, 0, 114, 0, 107, 0]).buffer,
    new Uint8Array([3, 0, 0, 0, 97, 0, 47, 0, 98, 0]).buffer,
    new Uint8Array([3, 0, 0, 0, 0, 0xd8]).buffer,
    overlong.buffer,
  ];
  for (const badInput of badInputs) {
    const api = setup(async () => '4:1:0:1:1:3:1,3\n旧名\n工作');
    await assert.rejects(api.profile(directory, api.Action.Rename, 3, badInput));
  }
  for (const raw of [
    '4:1:0:1:1:3:1,3',
    '4:1:0:1:1:3:1,3\n旧名\n',
    '4:1:0:1:1:1:1,3\n工作\n旧名',
    '3:1:0:1:1:3:1,3\n旧名\n工作',
    '6:1:0:1:1:3:1,3\n旧名\n工作',
  ]) {
    const api = setup(async () => raw);
    await assert.rejects(api.profile(directory, api.Action.Rename, 4, input), { message: 'storage' }, raw);
  }
});

test('name is accepted only as an exact rename error', async () => {
  const input = setup(async () => '').renameInput(3, '工作');
  const rename = setup(async () => 'name');
  await assert.rejects(rename.profile(directory, rename.Action.Rename, 3, input), { message: 'name' });
  for (const raw of ['name: private', 'name ', 'Name', 'name\n']) {
    const api = setup(async () => raw);
    await assert.rejects(api.profile(directory, api.Action.Rename, 3, input), { message: 'storage' }, raw);
  }
  const { Action, selectionInput } = setup(async () => '');
  const none = new ArrayBuffer(0);
  for (const [operation, expected, payload] of [
    [Action.Read, 0, none],
    [Action.Preview, 8, none],
    [Action.Add, 1, bytes],
    [Action.Import, 0, bytes],
    [Action.Restore, 2, none],
    [Action.Delete, 3, none],
    [Action.Select, 1, selectionInput(1)],
  ]) {
    const api = setup(async () => 'name');
    await assert.rejects(api.profile(directory, operation, expected, payload),
      { message: 'storage' }, operation);
  }
});

test('extended receipts parse aligned names and reject malformed suffixes', async () => {
  for (const [raw, names] of [
    ['3:1:0:1:1:3:1,3\n\n工作', ['', '工作']],
    ['3:1:0:1:1:3:1,3\n主配置\n', ['主配置', '']],
    ['3:1:0:1:1:3:1,3\n主配置\n备用', ['主配置', '备用']],
    [`3:1:0:1:1:3:1,3\n${'a'.repeat(64)}\n备用`, ['a'.repeat(64), '备用']],
  ]) {
    const api = setup(async () => raw);
    assert.deepEqual(await api.profile(directory, api.Action.Read, 0), {
      revision: 3, proxies: 1, groups: 0, rules: 1, previous: true, selected: 3, ids: [1, 3], names,
    }, raw);
  }
  for (const raw of [
    '3:1:0:1:1\n工作',
    '3:1:0:1:1:1:1\n',
    '3:1:0:1:1:3:1,3\n工作\n工作',
    '3:1:0:1:1:3:1,3\n工作',
    '3:1:0:1:1:3:1,3\n一\n二\n三',
    '3:1:0:1:1:3:1,3\n工作 \n备用',
    '3:1:0:1:1:3:1,3\n工作\n 备用',
    `3:1:0:1:1:3:1,3\n${'a'.repeat(65)}\n备用`,
    '3:1:0:1:1:3:1,3\n工/作\n备用',
    '3:1:0:1:1:3:1,3\n工\u0000作\n备用',
    '3:1:0:1:1:3:1,3\n工\u200b作\n备用',
    '3:1:0:1:1:3:1,3\n工\ud800作\n备用',
  ]) {
    const api = setup(async () => raw);
    await assert.rejects(api.profile(directory, api.Action.Read, 0), { message: 'storage' }, raw);
  }
});

test('previewProfile compares optional names with the displayed draft', async () => {
  const draft = {
    revision: 8, proxies: 1, groups: 1, rules: 3, previous: true, selected: 3, ids: [1, 3],
    names: ['主配置', ''],
  };
  const api = setup(async (...args) => {
    assert.deepEqual(args, [directory, 'preview', 8, new ArrayBuffer(0)]);
    return 'preview:8:1:1:3:1:3:1,3\n主配置\n';
  });
  assert.equal(await api.previewProfile(directory, Object.freeze({
    ...draft, names: Object.freeze(['主配置', '']),
  })), undefined);

  const unnamedDraft = {
    revision: 8, proxies: 1, groups: 1, rules: 3, previous: true, selected: 3, ids: [1, 3],
  };
  for (const [receipt, shown] of [
    ['preview:8:1:1:3:1:3:1,3\n主配置\n备用', draft],
    ['preview:8:1:1:3:1:3:1,3', draft],
    ['preview:8:1:1:3:1:3:1,3\n主配置\n', unnamedDraft],
  ]) {
    const stale = setup(async () => receipt);
    await assert.rejects(stale.previewProfile(directory, Object.freeze(shown)), { message: 'stale' }, receipt);
  }
});
