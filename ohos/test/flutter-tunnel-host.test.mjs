import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compile } from './ets.mjs';

const loadEntry = compile(new URL('./tunnel/EntryAbility.ets', import.meta.url));
const loadPeer = compile(new URL('./tunnel/TunnelPeer.ets', import.meta.url));
const root = '/data/app/files/tunnel-peer';
const run = 'test-run';
const cacheDir = '/data/app/cache';

function host({ supported = () => true, start = async () => {} } = {}) {
  const starts = [];
  const logs = [];
  const lifecycle = [];
  const messenger = {};
  const engine = { getDartExecutor: () => ({ getBinaryMessenger: () => messenger }) };
  let channel;
  class FlutterAbility {
    context = { filesDir: '/data/app/files', cacheDir };
    configureFlutterEngine() { lifecycle.push('configure'); }
    cleanUpFlutterEngine() { lifecycle.push('cleanup'); }
  }
  class MethodChannel {
    constructor(binaryMessenger, name) {
      assert.equal(binaryMessenger, messenger);
      assert.equal(name, 'org.flclash.harmony/tunnelLab');
      channel = this;
    }
    setMethodCallHandler(handler) { this.handler = handler; }
  }
  const childProcessManager = {
    isArkChildProcessSupported: supported,
    startArkChildProcess(module, options) {
      starts.push({ module, options });
      return start();
    },
  };
  const out = {};
  loadEntry(out, id => ({
    '@kit.AbilityKit': { childProcessManager },
    '@kit.ArkTS': { util: { generateRandomUUID: () => run } },
    '@kit.PerformanceAnalysisKit': { hilog: { info: (...args) => logs.push(args) } },
    '@ohos/flutter_ohos': { FlutterAbility, MethodChannel },
    './TunnelPeer': {},
  })[id]);
  const app = new out.default();
  app.configureFlutterEngine(engine);
  const invoke = (method, stage) => new Promise(resolve => {
    channel.handler.onMethodCall({ method, argument: key => ({ stage })[key] }, {
      success: resolve,
      error: (...args) => resolve(args),
      notImplemented: () => resolve('notImplemented'),
    });
  });
  return { starts, logs, lifecycle, channel, invoke, cleanup: () => app.cleanUpFlutterEngine(engine) };
}

function fail() { throw new Error('private failure /private/files'); }
for (const [name, options, starts] of [
  ['unsupported', { supported: () => false }, 0],
  ['capability query throws', { supported: fail }, 0],
  ['start throws', { start: fail }, 1],
  ['start rejects', { start: async () => fail() }, 1],
]) {
  test(`launch gives a fixed error: ${name}`, async () => {
    const h = host(options);
    assert.deepEqual(await h.invoke('launch'), ['launch', 'Tunnel peer unavailable', null]);
    assert.equal(h.starts.length, starts);
    assert.deepEqual(h.logs, []);
  });
}

test('concurrent launches start just one peer in the private directory', async () => {
  const gate = Promise.withResolvers();
  const h = host({ start: () => gate.promise });
  const first = h.invoke('launch');
  assert.equal(await h.invoke('launch'), 'notImplemented');
  assert.deepEqual(h.starts, [{
    module: 'entry/ets/entryability/TunnelPeer.ets', options: { entryParams: `${root}|${run}` },
  }]);
  gate.resolve();
  assert.deepEqual(await first, [root, run, cacheDir]);
});

test('cleanup removes the channel handler and preserves the Flutter lifecycle', () => {
  const h = host();
  assert.ok(h.channel.handler);
  h.cleanup();
  assert.equal(h.channel.handler, null);
  assert.deepEqual(h.lifecycle, ['configure', 'cleanup']);
});

for (const status of ['closed', 'failed']) {
  test(`peer ${status}: no private data and exit after serving`, () => {
    const calls = [];
    class ProcessManager {
      exit(code) { calls.push(['exit', code]); }
    }
    const serve = value => {
      calls.push(['serve', value]);
      if (status === 'failed') fail();
    };
    const hilog = {
      info: (...args) => calls.push(['info', ...args]),
      error: (...args) => calls.push(['error', ...args]),
    };
    const out = {};
    loadPeer(out, id => ({
      '@kit.AbilityKit': { ChildProcess: class {} },
      '@kit.ArkTS': { process: { ProcessManager } },
      '@kit.PerformanceAnalysisKit': { hilog },
      'libflclash_peer.so': { default: { serve } },
    })[id]);
    const entryParams = `${root}|${run}`;
    new out.default().onStart({ entryParams });
    assert.deepEqual(calls, [
      ['serve', entryParams], [status === 'failed' ? 'error' : 'info', 0, 'TunnelLab', `peer.${status}`], ['exit', 0],
    ]);
  });
}

test('reports are limited to complete stages, known failure kinds and optional second line numbers', async () => {
  const h = host();
  const allowed = [
    'cancel.ok', 'PASS', 'FAIL.close', 'FAIL.peerExit', 'FAIL.launch.PlatformException.0',
    'FAIL.handshake.TimeoutException.104', 'FAIL.peer.Error.2', 'FAIL.profile.StateError.4.40', 'FAIL.cancel.Error.0',
  ];
  for (let i = 1; i <= 10; i++) {
    allowed.push(`round.${i}.ok`, `FAIL.start.${i}.StateError.12.45`, `FAIL.stop.${i}.Error.10`);
  }
  for (const stage of allowed) {
    assert.equal(await h.invoke('report', stage), null);
    assert.deepEqual(h.logs.splice(0), [[0, 'TunnelLab', '%{public}s', stage]]);
  }
  for (const stage of [
    '', ' PASS', 'PASS ', 'PASS.extra', 'round.0.ok', 'round.01.ok', 'round.11.ok', 'round.1.ok.extra',
    'cancel.ok.extra', 'FAIL.close.extra', 'FAIL.unknown.StateError.1', 'FAIL.start.0.StateError.1',
    'FAIL.stop.11.Error.1', 'FAIL.launch.StateError.', 'FAIL.launch.StateError.123456', 'FAIL.launch.Private.1',
    'FAIL.launch.StateError.1.2.3', 'FAIL.launch.StateError.1\nprivate', 'FAIL.launch.StateError./private/files',
  ]) {
    assert.equal(await h.invoke('report', stage), null);
    assert.deepEqual(h.logs, [], stage);
  }
});
