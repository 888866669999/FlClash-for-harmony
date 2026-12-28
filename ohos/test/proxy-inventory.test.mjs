import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compile } from './ets.mjs';

const loadInventory = compile('profile/ProxyInventory');
const loadStore = compile('profile/ProfileStore');
const directory = '/sandbox/files';
const storageErrors = ['corrupt', 'vault', 'legacy', 'stale', 'storage'];
const source = file => readFileSync(new URL(`../../concord/crates/config/src/${file}.rs`, import.meta.url), 'utf8');

function strings(file, arrays) {
  return arrays.flatMap(name => {
    const block = source(file).match(new RegExp(`const ${name}: [^=]+?= &?\\[([\\s\\S]*?)\\];`));
    assert.ok(block, `missing ${name}`);
    const kinds = [...block[1].matchAll(/"([^"]+)"/g)].map(entry => entry[1]);
    assert(kinds.length > 0, name);
    return kinds;
  });
}

const nodeKinds = strings('proxy/parse', ['T0_PROXY_TYPES', 'T1_PROXY_TYPES', 'T2_PROXY_TYPES']);
const builtins = strings('builtin', ['BASE', 'REJECT_REPLIES']).filter(kind => kind !== 'GLOBAL');
const asString = source('group').match(/pub fn as_str\(self\)[^{]+\{([\s\S]+?)\n    \}/)[1];
const groupKinds = [...asString.matchAll(/GroupKind::\w+ => "([^"]+)"/g)].map(match => match[1]);

const draft = Object.freeze({
  revision: 7,
  proxies: 2,
  groups: 1,
  rules: 0,
  previous: false,
  selected: 3,
  ids: [1, 3],
});

const store = {};
loadStore(store, () => ({ default: {} }));

function setup(profile) {
  const calls = [];
  const api = {};
  const bridge = { profile: (...args) => {
    calls.push(args);
    return profile(...args);
  } };
  loadInventory(api, key => {
    if (key === './ProfileStore') return store;
    assert.equal(key, 'libflclash_bridge.so');
    return { default: bridge };
  });
  return { ...api, calls };
}

async function expectStorage(promise, label) {
  await assert.rejects(promise, { name: 'Error', message: 'storage' }, label);
}

async function page(section, snapshot, offset, header, lines, expected, detail) {
  const api = setup(() => [header, ...lines].join('\n'));
  assert.equal(api.pageSize, 12);
  assert.deepEqual(await api.readInventory(directory, snapshot, section, offset, detail), expected);
  assert.equal(api.calls.length, 1);
  const [root, op, revision, bytes] = api.calls[0];
  assert.deepEqual([root, op, revision], [directory, section, snapshot.revision]);
  assert.ok(bytes instanceof ArrayBuffer);
  const ids = [snapshot.selected, offset];
  if (detail) ids.push(detail.id);
  const wire = Buffer.alloc(4 * ids.length);
  ids.forEach((value, index) => wire.writeUInt32LE(value, 4 * index));
  assert.deepEqual(Buffer.from(bytes), wire);
}

test('encodes little-endian requests for all Concord node, group and builtin types', async () => {
  const kinds = [...new Set([...nodeKinds, 'other'])];
  const id = 0x01020304;
  const wide = { ...draft, revision: id, proxies: kinds.length, selected: id, ids: [1, id] };
  for (let offset = 0; offset < kinds.length; offset += 12) {
    const rows = kinds.slice(offset, offset + 12);
    await page('nodes', wide, offset, `nodes:${id}:${id}:${offset}:${kinds.length}`, rows,
      rows.map(kind => ({ kind, members: -1 })));
  }
  const counts = [0, 1, 100000, -1, 42, -1];
  const groups = [...groupKinds, 'other'];
  assert.equal(groups.length, counts.length);
  await page('groups', { ...draft, groups: 18 }, 12, 'groups:7:3:12:18',
    groups.map((kind, i) => `${kind}:${counts[i] < 0 ? '-' : counts[i]}`),
    groups.map((kind, i) => ({ kind, members: counts[i] })));
  await page('groups', { ...draft, groups: 0 }, 0, 'groups:7:3:0:0', [], []);
  const detail = { id: 258, count: builtins.length };
  for (let offset = 0; offset < builtins.length; offset += 12) {
    const policies = builtins.slice(offset, offset + 12);
    await page('members', { ...draft, groups: 258 }, offset, `members:7:3:${offset}:${builtins.length}:258`,
      policies.map(kind => `builtin:${kind}`), policies.map(kind => ({ source: 'builtin', kind, members: -1 })), detail);
  }
});

test('accepts exact page lengths including the last full or partial page', async () => {
  for (const [offset, total] of [[0, 12], [0, 13], [12, 13], [12, 24]]) {
    const rows = nodeKinds.slice(0, Math.min(total - offset, 12));
    await page('nodes', { ...draft, proxies: total }, offset, `nodes:7:3:${offset}:${total}`, rows,
      rows.map(kind => ({ kind, members: -1 })));
  }
  for (const [offset, total, count] of [[12, 12, 0], [12, 5, 0], [24, 20, 0], [12, 13, 0],
    [12, 14, 1], [12, 13, 2], [0, 12, 11], [0, 13, 13]]) {
    const api = setup(() => `nodes:7:3:${offset}:${total}${'\nss'.repeat(count)}`);
    await expectStorage(api.readInventory(directory, { ...draft, proxies: total }, 'nodes', offset));
  }
  const empty = setup(() => 'groups:7:3:0:0\nselect:0');
  await expectStorage(empty.readInventory(directory, { ...draft, groups: 0 }, 'groups', 0));
});

test('rejects mismatched, noncanonical and malformed page metadata', async () => {
  const valid = ['nodes', '7', '3', '12', '24'];
  const headers = ['nodes:7:3:12:24:0', 'nodes:7:3:12'];
  const invalid = [['groups', 'Nodes'], ['8', '07', '+7', '-1'], ['4', '03'], ['0', '012', '12.0'], ['25', '024', '-1', '24.0']];
  invalid.forEach((values, i) => {
    for (const value of [...values, '4294967296']) headers.push(valid.with(i, value).join(':'));
  });
  const rows = '\nss'.repeat(12);
  for (const raw of [...headers.map(header => header + rows), valid.join(':') + rows + '\n', 'x'.repeat(513)]) {
    const api = setup(() => raw);
    await expectStorage(api.readInventory(directory, { ...draft, proxies: 24 }, 'nodes', 12), raw.slice(0, 30));
  }
});

test('member references preserve type, order, repeats and unresolved entries; bind replies to the right group', async () => {
  const leaf = { source: 'node', id: 2, kind: 'ss', members: -1 };
  await page('members', draft, 12, 'members:7:3:12:16:1', ['node:2:ss', 'group:1:select', 'missing', 'node:2:ss'],
    [leaf, { source: 'group', id: 1, kind: 'select', members: -1 }, { source: 'missing', kind: '', members: -1 }, leaf],
    { id: 1, count: 16 });
  for (const header of ['members:7:3:0:1', 'members:7:3:0:1:01', 'members:7:3:0:1:2', 'members:7:3:0:2:1']) {
    const api = setup(() => `${header}\nmissing`);
    await expectStorage(api.readInventory(directory, draft, 'members', 0, { id: 1, count: 1 }), header);
  }
});

test('rejects unknown tokens, noncanonical counts and out-of-range references', async () => {
  const invalid = {
    nodes: ['other ', ' other', 'unknown', 'SS', 'direct:0', 'vmess:1', 'direct\r', ...groupKinds, '-'],
    groups: ['direct:0', 'vmess:0', 'Select:0', 'select :0', 'url_test:0', 'load_balance:0', 'unknown:0', 'other',
      'other:', 'select:0:0', 'other:1x', ':0', ...['100001', '-1', '-2', '+1', '01', '00', ' 1', '1 ', '1.0',
        '1e2', '0x10', 'NaN', 'Infinity', '', '- ', '--', '1:2'].map(count => `select:${count}`)],
    members: ['group:1:ss', 'node:1:smart', 'node:2:ss', 'group:2:other', 'node:1:unknown', 'group:01:other',
      'node:0:ss', 'node:1:ss:', 'private', 'missing:private', 'builtin:GLOBAL', 'builtin:DIRECT:1', 'builtin:custom'],
  };
  for (const [section, lines] of Object.entries(invalid)) {
    const detail = section === 'members' ? { id: 1, count: 1 } : undefined;
    for (const line of lines) {
      const api = setup(() => `${section}:7:3:0:1${detail ? ':1' : ''}\n${line}`);
      await expectStorage(api.readInventory(directory, { ...draft, proxies: 1 }, section, 0, detail), line);
    }
  }
});

test('rejects invalid section, draft fields and offsets before calling the bridge', async () => {
  const reject = async (value, section, offset, label) => {
    const api = setup(async () => '');
    await expectStorage(api.readInventory(directory, value, section, offset), label);
    assert.equal(api.calls.length, 0, label);
  };
  const api = setup(() => '');
  for (const detail of [undefined, { id: 0, count: 1 }, { id: 2, count: 1 }, { id: 1.5, count: 1 },
    { id: 1, count: 100001 }, { id: 1, count: -1 }, { id: 1, count: '1' }]) {
    await expectStorage(api.readInventory(directory, draft, 'members', 0, detail));
  }
  await expectStorage(api.readInventory(directory, draft, 'groups', 0, { id: 1, count: 1 }));
  assert.equal(api.calls.length, 0);
  for (const section of ['rules', '', 'NODES', 'nodes ', 'groups ', null, undefined]) {
    await reject(draft, section, 0, `section ${String(section)}`);
  }
  for (const revision of [0, -1, 1.5, NaN, Infinity, 4294967296, '7']) {
    await reject({ ...draft, revision }, 'nodes', 0, `revision ${String(revision)}`);
  }
  for (const selected of [0, -1, 1.5, NaN, Infinity, 4294967296, '3', 2, 8]) {
    await reject({ ...draft, selected }, 'nodes', 0, `selected ${String(selected)}`);
  }
  for (const [section, key, total] of [
    ['nodes', 'proxies', 0], ['nodes', 'proxies', -1], ['nodes', 'proxies', 1.5],
    ['nodes', 'proxies', 100001], ['nodes', 'proxies', '1'],
    ['groups', 'groups', -1], ['groups', 'groups', 1.5],
    ['groups', 'groups', 100001], ['groups', 'groups', '1'],
  ]) {
    await reject({ ...draft, [key]: total }, section, 0, `${section} total ${String(total)}`);
  }
  for (const offset of [-12, -1, 1, 6, 11, 12, 13, 24, 1.5, NaN, Infinity, 4294967296, '12', null]) {
    await reject(draft, 'nodes', offset, `offset ${String(offset)}`);
  }
});

test('keeps fixed storage errors and maps all other failures to storage', async () => {
  for (const code of storageErrors) {
    const api = setup(async () => code);
    await assert.rejects(api.readInventory(directory, draft, 'nodes', 0), { message: code });
  }
  for (const raw of ['size', 'encoding', 'syntax', 'unsupported', 'duplicate', 'limit', 'scope',
    'node', 'group', 'name', 'full', 'file', 'Stale', 'stale ', 'stale: private', 'storage\n',
    'syntax: private', '', null, undefined, true, 12, { message: 'stale' }]) {
    const api = setup(async () => raw);
    await expectStorage(api.readInventory(directory, draft, 'nodes', 0), String(raw));
  }
  const secret = 'private path /sandbox/files';
  for (const handler of [
    () => { throw new Error(secret); },
    () => Promise.reject(new Error(secret)),
    () => Promise.reject(secret),
  ]) {
    const api = setup(handler);
    await assert.rejects(api.readInventory(directory, draft, 'nodes', 0), error => {
      assert(error instanceof Error);
      assert.equal(error.name, 'Error');
      assert.equal(error.message, 'storage');
      assert.equal(error.cause, undefined);
      assert(!String(error.stack).includes(secret));
      return true;
    });
  }
});
