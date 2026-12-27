import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { compile } from './ets.mjs';

const CONTEXT = { filesDir: '/private/files' };
const URI = 'file://docs/private/FlClash-output.yaml';
const REMOTE_URI = 'datashare://private/remote/FlClash-output.yaml';
const EXPECTED = 7;
const SECRET = 'private-export-secret-13900042';
const CODES = ['vault', 'storage', 'legacy', 'corrupt', 'stale'];
const OPEN_MODE = { WRITE_ONLY: 0x200, NOFOLLOW: 0x400, NONBLOCK: 0x800 };
const MODE = OPEN_MODE.WRITE_ONLY | OPEN_MODE.NOFOLLOW | OPEN_MODE.NONBLOCK;
const ORDER = ['save', 'active', 'open', 'stat', 'pending', 'bridge', 'close'];
const load = compile('profile/ProfileExport');
const store = compile('profile/ProfileStore');

function setup(config = {}) {
  const calls = [];
  const file = { fd: 27 };
  let selectedOptions;
  let receivedContext;
  let activeIndex = 0;
  const record = (kind, ...args) => calls.push([kind, ...args]);
  const matching = kind => calls.filter(([name]) => name === kind);

  class DocumentSaveOptions {}

  class DocumentViewPicker {
    constructor(actual) {
      receivedContext = actual;
      record('picker', actual);
    }

    async save(options) {
      selectedOptions = options;
      record('save', options);
      if ('saveError' in config) throw config.saveError;
      if (config.save) return config.save(options);
      return 'selection' in config ? config.selection : [URI];
    }
  }

  class FileUri {
    constructor(uri) {
      record('uri', uri);
      this.uri = uri;
      if ('uriError' in config) throw config.uriError;
    }

    get name() {
      record('name');
      if ('nameError' in config) throw config.nameError;
      if ('name' in config) return config.name;
      return decodeURIComponent(this.uri.slice(this.uri.lastIndexOf('/') + 1));
    }

    isRemoteUri() {
      record('remote');
      if ('remoteError' in config) throw config.remoteError;
      return config.remote === true;
    }
  }

  const fileIo = {
    OpenMode: OPEN_MODE,
    async open(uri, mode) {
      record('open', uri, mode);
      if ('openError' in config) throw config.openError;
      return file;
    },
    async stat(fd) {
      record('stat', fd);
      if ('statError' in config) throw config.statError;
      if (config.stat) return config.stat(fd);
      return {
        size: 'statSize' in config ? config.statSize : 0,
        isFile: () => config.regular !== false,
      };
    },
    async close(handle) {
      record('close', handle);
      if (config.closeStarted) config.closeStarted.resolve(handle);
      if ('closeError' in config) throw config.closeError;
      if (config.close) await config.close(handle);
    },
  };

  const active = () => {
    record('active');
    const values = config.active ?? [true, true];
    const value = typeof values === 'function' ? values(activeIndex) : values[activeIndex];
    activeIndex++;
    return value ?? true;
  };

  const pending = () => {
    record('pending');
    if ('pendingError' in config) throw config.pendingError;
  };

  const bridge = {
    exportProfile(...args) {
      record('bridge', ...args);
      if ('bridgeError' in config) throw config.bridgeError;
      if (config.bridge) return config.bridge(...args);
      return 'response' in config ? config.response : `ok:${args[1]}`;
    },
  };

  const modules = {
    '@kit.AbilityKit': { common: {} },
    '@kit.CoreFileKit': {
      fileIo,
      fileUri: { FileUri },
      picker: { DocumentSaveOptions, DocumentViewPicker },
    },
    'libflclash_bridge.so': { default: bridge },
  };
  const resolve = key => {
    assert(Object.hasOwn(modules, key), `Unknown import ${key}`);
    return modules[key];
  };
  const out = {};
  modules['./ProfileStore'] = {};
  store(modules['./ProfileStore'], resolve);
  load(out, resolve);
  return {
    file,
    run: (...args) => out.exportProfile(CONTEXT, config.expected ?? EXPECTED, active, pending, ...args),
    order: () => calls.map(([kind]) => kind).filter(kind => ORDER.includes(kind)),
    get selectedOptions() { return selectedOptions; },
    get receivedContext() { return receivedContext; },
    get uriCalls() { return matching('uri').map(([, uri]) => uri); },
    get trace() { return calls.map(([kind]) => kind); },
    get fsCalls() { return calls.filter(([kind]) => ['open', 'stat', 'close'].includes(kind)); },
    get bridgeCalls() { return matching('bridge').map(([, ...args]) => args); },
    get activeCalls() { return matching('active'); },
    get pendingCalls() { return matching('pending'); },
  };
}

async function expectFixed(promise, message, original) {
  await assert.rejects(promise, error => {
    assert(error instanceof Error);
    assert.equal(error.name, 'Error');
    assert.equal(error.message, message);
    assert.equal(error.cause, undefined);
    const stack = String(error.stack);
    for (const value of [CONTEXT.filesDir, URI, REMOTE_URI, SECRET]) {
      assert(!stack.includes(value));
    }
    if (original !== undefined) assert.notEqual(error, original);
    return true;
  });
}

test('validates and awaits close in order before accepting the exact receipt', async () => {
  const closeStarted = Promise.withResolvers();
  const closeGate = Promise.withResolvers();
  const x = setup({ closeStarted, close: () => closeGate.promise });
  const started = Date.now();
  let settled = false;
  const run = x.run().then(value => {
    settled = true;
    return value;
  });
  const first = await Promise.race([
    closeStarted.promise.then(() => 'close'),
    run.then(() => 'settled', () => 'failed'),
  ]);
  assert.equal(first, 'close');
  await flush();
  assert.equal(settled, false);
  assert.deepEqual(x.order(), ['save', 'active', 'open', 'stat', 'active', 'pending', 'bridge', 'close']);
  closeGate.resolve();
  const result = await run;
  const ended = Date.now();
  assert.equal(result, true);
  assert.equal(settled, true);
  assert.equal(x.receivedContext, CONTEXT);
  assert(x.selectedOptions);
  assert(Array.isArray(x.selectedOptions.newFileNames));
  assert.equal(x.selectedOptions.newFileNames.length, 1);
  const name = x.selectedOptions.newFileNames[0];
  const match = new RegExp(`^FlClash-${EXPECTED}-(\\d+)\\.yaml$`).exec(name);
  assert(match, name);
  const stamp = Number(match[1]);
  assert(Number.isSafeInteger(stamp));
  assert(stamp >= started && stamp <= ended);
  assert.deepEqual(x.selectedOptions.fileSuffixChoices, ['YAML|.yaml']);
  assert.deepEqual(x.uriCalls, [URI]);
  assert(x.trace.includes('remote') && x.trace.includes('name'));
  assert(x.trace.indexOf('uri') < x.trace.indexOf('open'));
  assert.deepEqual(x.fsCalls, [
    ['open', URI, MODE],
    ['stat', 27],
    ['close', x.file],
  ]);
  assert.deepEqual(x.bridgeCalls, [[CONTEXT.filesDir, EXPECTED, 27]]);
  assert.deepEqual([x.activeCalls.length, x.pendingCalls.length], [2, 1]);
});

test('suggests safe confirmed names with matching YAML suffixes', async () => {
  const cases = [
    ['My Profile', 'My Profile.yaml', 'YAML|.yaml'],
    ['  我的配置  ', '我的配置.yaml', 'YAML|.yaml'],
    ['🚀 机场', '🚀 机场.yaml', 'YAML|.yaml'],
    ['👨‍👩‍👧‍👦 家庭', '👨‍👩‍👧‍👦 家庭.yaml', 'YAML|.yaml'],
    ['config.yml', 'config.yml', 'YAML|.yml'],
    ['CONFIG.YAML', 'CONFIG.YAML', 'YAML|.YAML'],
    ['Mixed.YmL', 'Mixed.YmL', 'YAML|.YmL'],
    ['v1.2 (backup)', 'v1.2 (backup).yaml', 'YAML|.yaml'],
    ['COM10', 'COM10.yaml', 'YAML|.yaml'],
    ['a'.repeat(64), `${'a'.repeat(64)}.yaml`, 'YAML|.yaml'],
    ['😀'.repeat(32), `${'😀'.repeat(32)}.yaml`, 'YAML|.yaml'],
  ];
  for (const [label, expectedName, choice] of cases) {
    const x = setup();
    assert.equal(await x.run(label), true);
    assert.deepEqual(x.selectedOptions.newFileNames, [expectedName]);
    assert.deepEqual(x.selectedOptions.fileSuffixChoices, [choice]);
    assert.deepEqual(x.bridgeCalls, [[CONTEXT.filesDir, EXPECTED, 27]]);
  }
});

test('unsafe labels fall back to the timestamp name', async () => {
  const bidi = [0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e,
    0x2066, 0x2067, 0x2068, 0x2069].map(code => `x${String.fromCodePoint(code)}`);
  const cases = [
    '', '   ', null,
    'dir/name', 'dir\\name', '../name', 'C:\\name',
    '.hidden', '.', '..', '.yaml', '.yml',
    'bad\u0000name', 'bad\nname', 'bad\tname', 'bad\u007fname', 'bad\u0085name',
    'bad\u200bname', 'bad\u2028name', 'bad\u2029name', 'bad\ufeffname', 'bad\u2060name',
    ...bidi,
    'bad:name', 'bad?name', 'bad*name', 'bad"name', 'bad<name', 'bad>name', 'bad|name',
    'CON', 'CON ', 'CON.foo', 'con.yaml', 'PRN', 'aux.yml', 'NUL.txt', 'COM1', 'COM9.yaml',
    'LPT1', 'LPT9.txt', 'trailing.', 'trailing. ',
    'a'.repeat(65), '中'.repeat(65), '😀'.repeat(33),
    'bad\uD800', '\uDC00', 'bad\uD800name',
  ];
  for (const label of cases) {
    const started = Date.now();
    const x = setup();
    assert.equal(await x.run(label), true);
    const ended = Date.now();
    const options = x.selectedOptions;
    const name = options.newFileNames[0];
    const match = new RegExp(`^FlClash-${EXPECTED}-(\\d+)\\.yaml$`).exec(name);
    assert(match, `${String(label)} -> ${name}`);
    const stamp = Number(match[1]);
    assert(Number.isSafeInteger(stamp));
    assert(stamp >= started && stamp <= ended);
    assert.deepEqual(options.fileSuffixChoices, ['YAML|.yaml']);
  }
});

test('invalid revisions cannot open a picker or create a document', async () => {
  for (const expected of [0, -1, 1.5, 2 ** 32, Infinity, NaN, '1']) {
    const x = setup({ expected });
    await expectFixed(x.run(), 'export');
    assert.deepEqual(x.trace, []);
  }
});

test('keeps the document open while the native worker is writing', async () => {
  const gate = Promise.withResolvers();
  const x = setup({ bridge: () => gate.promise });
  const result = x.run();
  await flush();
  assert.equal(x.order().at(-1), 'bridge');
  gate.resolve(`ok:${EXPECTED}`);
  assert.equal(await result, true);
  assert.equal(x.order().at(-1), 'close');
});

test('returns false for an empty picker selection without touching a file', async () => {
  const x = setup({ selection: [] });
  assert.equal(await x.run(), false);
  assert(x.selectedOptions);
  assert.deepEqual(x.fsCalls, []);
  assert.equal(x.pendingCalls.length, 0);
  assert.equal(x.bridgeCalls.length, 0);
});

test('accepts only one local YAML or YML target regardless of case', async () => {
  for (const name of ['config.yaml', 'config.yml', 'CONFIG.YAML', 'Mixed.YmL']) {
    const x = setup({ selection: ['file://docs/private/new.bin'], name });
    assert.equal(await x.run(), true);
    assert.equal(x.fsCalls.filter(([kind]) => kind === 'close').length, 1);
  }
  for (const name of ['config.json', 'config.yaml.txt', 'config.yml.bak', 'yaml', '']) {
    const x = setup({ name });
    await expectFixed(x.run(), 'export');
    assert.deepEqual(x.fsCalls, []);
    assert.deepEqual([x.pendingCalls.length, x.bridgeCalls.length], [0, 0]);
  }
  const remote = setup({ selection: [REMOTE_URI], remote: true, name: 'config.yaml' });
  await expectFixed(remote.run(), 'export');
  assert(remote.trace.includes('remote'));
  assert.deepEqual(remote.fsCalls, []);

  const multiple = setup({ selection: [URI, `${URI}.yml`] });
  await expectFixed(multiple.run(), 'export');
  assert.deepEqual(multiple.fsCalls, []);
  assert.deepEqual([multiple.pendingCalls.length, multiple.bridgeCalls.length], [0, 0]);
});

test('late picker and stat results after the page disappears return false and close opened files', async () => {
  let visible = true;
  const pickStarted = Promise.withResolvers();
  const pick = Promise.withResolvers();
  const afterPick = setup({
    active: () => visible,
    save: () => {
      pickStarted.resolve();
      return pick.promise;
    },
  });
  const pickRun = afterPick.run();
  await pickStarted.promise;
  visible = false;
  pick.resolve([URI]);
  assert.equal(await pickRun, false);
  assert.deepEqual(afterPick.fsCalls, []);
  assert.deepEqual([afterPick.pendingCalls.length, afterPick.bridgeCalls.length], [0, 0]);

  visible = true;
  const statStarted = Promise.withResolvers();
  const stat = Promise.withResolvers();
  const afterStat = setup({
    active: () => visible,
    stat: fd => {
      statStarted.resolve(fd);
      return stat.promise;
    },
  });
  const statRun = afterStat.run();
  await statStarted.promise;
  visible = false;
  stat.resolve({ size: 0, isFile: () => true });
  assert.equal(await statRun, false);
  assert.deepEqual(afterStat.fsCalls.map(([kind]) => kind), ['open', 'stat', 'close']);
  assert.deepEqual([afterStat.pendingCalls.length, afterStat.bridgeCalls.length], [0, 0]);
});

test('rejects non-regular or non-empty targets and closes the descriptor', async () => {
  for (const config of [{ regular: false }, { statSize: 1 }, { statSize: -1 }, { statSize: NaN }]) {
    const x = setup(config);
    await expectFixed(x.run(), 'export');
    assert.deepEqual(x.fsCalls.map(([kind]) => kind), ['open', 'stat', 'close']);
    assert.deepEqual([x.pendingCalls.length, x.bridgeCalls.length], [0, 0]);
  }
});

test('maps picker, URI, open, stat, pending and bridge exceptions to export', async () => {
  const make = () => Object.assign(new Error(`failed ${SECRET} ${URI}`), {
    cause: new Error(SECRET),
    code: 13900042,
  });
  const cases = [
    ['saveError', [], 0, 0, ['save']],
    ['uriError', [], 0, 0, ['save', 'active']],
    ['nameError', [], 0, 0, ['save', 'active']],
    ['remoteError', [], 0, 0, ['save', 'active']],
    ['openError', ['open'], 0, 0, ['save', 'active', 'open']],
    ['statError', ['open', 'stat', 'close'], 0, 0, ['save', 'active', 'open', 'stat', 'close']],
    ['pendingError', ['open', 'stat', 'close'], 1, 0,
      ['save', 'active', 'open', 'stat', 'active', 'pending', 'close']],
    ['bridgeError', ['open', 'stat', 'close'], 1, 1,
      ['save', 'active', 'open', 'stat', 'active', 'pending', 'bridge', 'close']],
  ];
  for (const [key, fsKinds, pending, bridged, order] of cases) {
    const original = make();
    const x = setup({ [key]: original });
    await expectFixed(x.run(), 'export', original);
    assert.deepEqual(x.fsCalls.map(([kind]) => kind), fsKinds);
    assert.deepEqual([x.pendingCalls.length, x.bridgeCalls.length], [pending, bridged]);
    assert.deepEqual(x.order(), order);
  }
  const vault = new Error('vault');
  const secret = setup({ bridgeError: vault });
  await expectFixed(secret.run(), 'export', vault);
  const raw = setup({ bridgeError: SECRET });
  await expectFixed(raw.run(), 'export');
  assert.deepEqual(raw.fsCalls.map(([kind]) => kind), ['open', 'stat', 'close']);
});

test('accepts only the exact receipt and preserves the five known bridge errors', async () => {
  for (const code of CODES) {
    const x = setup({ response: code });
    await expectFixed(x.run(), code);
    assert.deepEqual(x.fsCalls.map(([kind]) => kind), ['open', 'stat', 'close']);
    assert.deepEqual([x.pendingCalls.length, x.bridgeCalls.length], [1, 1]);
  }
  const unknown = [
    `ok:${EXPECTED + 1}`, `ok:0${EXPECTED}`, `OK:${EXPECTED}`, `ok:${EXPECTED} `, `ok:${EXPECTED}\n`,
    `ok:${EXPECTED}:extra`, `${CODES[0]}: ${SECRET}`, ` ${CODES[1]}`, 'Vault', 'unknown', '', SECRET,
    null, undefined, true, 12, { detail: SECRET },
  ];
  for (const response of unknown) {
    const x = setup({ response });
    await expectFixed(x.run(), 'export');
    assert.deepEqual(x.fsCalls.map(([kind]) => kind), ['open', 'stat', 'close']);
    assert.deepEqual([x.pendingCalls.length, x.bridgeCalls.length], [1, 1]);
  }
});

test('maps close failures to export after success, bridge errors or cancellation', async () => {
  for (const scenario of [
    { response: `ok:${EXPECTED}` },
    { response: CODES[0] },
    { response: SECRET },
    { active: [true, false] },
  ]) {
    const original = Object.assign(new Error(CODES[0]), { cause: new Error(SECRET) });
    const x = setup({ ...scenario, closeError: original });
    await expectFixed(x.run(), 'export', original);
    assert.deepEqual(x.fsCalls.map(([kind]) => kind), ['open', 'stat', 'close']);
  }
});