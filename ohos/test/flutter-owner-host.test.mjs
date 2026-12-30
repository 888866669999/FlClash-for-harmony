import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import test from 'node:test';
import { compile } from './ets.mjs';
import { ownerHost } from './owner/project.mjs';
import { sandbox } from './service-fixture.mjs';

const directory = '/app/files';
const loadOwner = compile(new URL('./owner/LoopbackOwner.ets', import.meta.url));

test('the packaged UI reaches only the narrow client; only child startup loads the owner graph', () => {
  const sources = new Map();
  const dependencies = {};
  ownerHost((file, dest) => {
    const url = new URL('../../' + file, import.meta.url);
    if (file.endsWith('.ets')) sources.set(dest, readFileSync(url, 'utf8'));
    else readFileSync(new URL(file.endsWith('.d.ts') ? url : url.href + '/index.d.ts'));
  }, (dest, content) => sources.set(dest, content), dependencies);
  assert.deepEqual(Object.keys(dependencies).sort(), ['libflclash_bridge.so', 'libflclash_client.so']);
  const base = 'entry/src/main/ets/entryability/';
  function libraries(entry) {
    const visited = new Set(), native = new Set();
    function visit(file) {
      if (visited.has(file)) return;
      visited.add(file);
      const source = sources.get(file);
      assert.ok(source, 'missing ' + file);
      for (const [, path] of source.matchAll(/(?:from\s+|import\s+)['"]([^'"]+)['"]/g)) {
        if (path.startsWith('.')) visit(posix.join(posix.dirname(file), path + '.ets'));
        if (path.endsWith('.so')) native.add(path);
      }
    }
    visit(base + entry + '.ets');
    return [...native];
  }
  assert.deepEqual(libraries('EntryAbility'), ['libflclash_client.so']);
  assert.deepEqual(libraries('CoreOwner'), []);
  assert.deepEqual(libraries('LoopbackOwner'), ['libflclash_bridge.so']);
  assert.match(sources.get(base + 'CoreOwner.ets'), /await import\('\.\/LoopbackOwner'\)/);
  assert(![...sources.keys()].some(name => /VpnExtensionAbility|TunnelPeer|ProfileLinkEntry/.test(name)));
  const dart = readFileSync(new URL('./owner/main.dart.in', import.meta.url), 'utf8');
  assert.doesNotMatch(dart, /dart:ffi|libconcord|HarmonyBackend|FfiFrameChannel/);
  assert.match(dart, /RpcCoreApi[(]client[)]/);
  assert.match(dart, /CoreClient[(]channel[)]/);
});

test('remote connections use the upstream request accounting after each book update', () => {
  function accounting(path, begin, end) {
    const text = readFileSync(new URL('../../' + path, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
    const first = text.indexOf(begin);
    const last = text.indexOf(end, first);
    assert.ok(first >= 0 && last > first, 'Review connection accounting: ' + path);
    return text.slice(first, last).replaceAll(/\b(?:ref|container)\s*\.read/g, 'read').replaceAll(/\s/g, '');
  }
  const remote = accounting('ohos/flutter/ohos_dashboard.dart', 'final change = container.read(connectionBookProvider)', '    _checkSnapshots();');
  const upstream = accounting('lib/manager/core_manager.dart', 'final change = ref.read(connectionBookProvider)', '\n  }\n\n  void _onCounters');
  assert.equal(remote, upstream);
});

function setup(options = {}) {
  const instance = randomUUID(), ticket = randomUUID();
  const events = [], exits = [], replies = [], queue = [], receipts = [];
  const socket = {
    markPending() { events.push('pending'); return !options.markFailure; },
    confirmCleanup(raw) { events.push('confirm'); receipts.push(JSON.parse(raw)); return !options.confirmFailure; },
    read() { return queue.shift() ?? ''; },
    reply(raw) { replies.push(raw); return true; },
    close() { events.push('closed'); },
  };
  const bridge = { emulatorBuild: true, serviceLab: true, listenControl(root) {
    assert.equal(root, directory);
    events.push('listen');
    if (options.locked) throw new Error('busy');
    return socket;
  } };
  let count = 0, ns = 0, state = 'created';
  const clock = { TimeType: { STARTUP: 0 }, getUptime: (_, nano) => nano ? ns : x.now() };
  class CoreClient {
    constructor() { events.push('open'); }
    async hello() { return { state }; }
    async call(method, params) {
      events.push(method);
      switch (method) {
        case 'core.init': assert.equal(params.home, directory + '/local-service'); return {};
        case 'config.validate': return { issues: [] };
        case 'config.apply': state = 'configured'; return { warnings: [] };
        case 'config.general': return { port: 0, socksPort: 0, redirPort: 0, tproxyPort: 0, mixedPort: 0,
          allowLan: false, geoAutoUpdate: false, mode: 'rule', tun: { enable: false } };
        case 'rule.list': return { rules: [{ type: 'Match', target: 'REJECT' }] };
        case 'engine.start': state = 'running'; return {};
        case 'engine.state': return { snapshot: { state } };
        case 'tun.start': assert.deepEqual(params.source, { kind: 'inherited', handle: 21 }); return {};
        case 'core.stats': {
          assert.deepEqual(params, { view: 'detail' });
          const tun = { icmpEcho: count, rxPackets: count, rxDropped: 0, txErrors: 0 };
          if (count === 2) Object.assign(tun, options.counters);
          return { tun };
        }
        case 'tun.stop': if (options.tunFailure) throw new Error('tun'); return {};
        case 'engine.stop': state = 'configured'; return {};
        default: throw new Error('unexpected ' + method);
      }
    }
    prepareTun(fd) { assert.equal(fd, undefined); events.push('loopback'); return 21; }
    async checkLoopback() {
      events.push('echo');
      if (++count === 2) await options.gate;
      ns += options.elapsed ?? 1200000;
    }
    close() { events.push('release'); }
  }
  const fileIo = {
    OpenMode: { CREATE: 1, WRITE_ONLY: 2, TRUNC: 4 }, async access() { return true; },
    async open() { return { fd: 7 }; }, async close() {},
    async write(_, yaml) {
      assert.equal(Buffer.byteLength(yaml), yaml.length);
      assert.doesNotMatch(yaml, /listen:|^\s*url:|https?:|enable: true|proxy-groups:/m);
      const [header, routes] = yaml.split('proxies:\n');
      assert.match(header, /^mixed-port: 0\nallow-lan: false\n/);
      const entries = routes.split('\n');
      assert.deepEqual(entries.slice(1400), ['rules:', '  - MATCH,REJECT', '']);
      for (let i = 0; i < 1400; i++) {
        assert.equal(entries[i], `  - {name: snapshot-${i}, type: http, server: 127.0.0.1, port: 1}`);
      }
      return yaml.length;
    },
  };
  const x = sandbox({
    './CoreClient': { CoreClient }, './ServiceNetwork': {}, './ServiceClient': {}, './LabSelector': {},
    '@kit.CoreFileKit': { fileIo }, '@kit.BasicServicesKit': { systemDateTime: clock },
    '@kit.PerformanceAnalysisKit': { hilog: { info() {}, error() {}, warn() {} } },
    'libflclash_bridge.so': { default: bridge },
  });
  const modules = x.modules;
  modules['../service/TunnelCoordinator'] = modules['./TunnelCoordinator'];
  modules['../service/TunnelSnapshot'] = x.types;
  const api = x.load('service/ControlProtocol', '../service/ControlProtocol');
  for (const name of ['Configuration', 'EngineCheck', 'LocalService']) {
    modules['../extension/' + name] = x.load('extension/' + name);
  }
  const observation = {};
  compile(new URL('../flutter/vpn/CoreObservation.ets', import.meta.url))(observation, key => modules[key]);
  modules['../extension/CoreObservation'] = observation;
  const lab = {};
  loadOwner(lab, key => { assert(key in modules, key); return modules[key]; });
  const params = [directory, instance, ticket].join('|');
  const launch = (raw = params) => lab.serve(raw, ok => exits.push(ok));
  async function send(op, generation = 1, identity = instance) {
    const id = randomUUID();
    queue.push(api.request(id, op, op === 'Attach' ? '' : identity, op === 'Attach' ? 0 : generation,
      op === 'Start' ? ticket : ''));
    await x.advance(50);
    const raw = replies.shift();
    return raw === 'stale' ? raw : api.response(raw, id, instance);
  }
  async function start() { launch(); await send('Start', 0); return send('Attach'); }
  return { ...x, events, bridge, params, exits, receipts, launch, send, start };
}

test('absence of clients does not reinitialize or select; a new subscriber sees actual checks and stops once', async () => {
  const x = setup();
  const initial = await x.start();
  assert.deepEqual([initial.phase, initial.checks, initial.delayMs], ['running', 1, 2]);
  assert.equal(await x.send('UseAlternate'), 'stale');
  assert.equal(await x.send('Start', 0), 'stale');
  assert.equal(await x.send('Stop', 1, randomUUID()), 'stale');
  await x.advance(10500);
  const next = await x.send('Attach');
  assert.equal(next.instance, initial.instance);
  assert.deepEqual([next.generation, next.checks, next.alternate, next.traffic], [1, 3, false, undefined]);
  assert.deepEqual(x.events.slice(0, 3), ['listen', 'pending', 'open']);
  assert.equal(x.events.filter(value => value === 'open').length, 1);
  assert.equal((await x.send('Stop')).phase, 'stopping');
  await x.advance(4100);
  assert.deepEqual(x.events.slice(-6), ['tun.stop', 'engine.stop', 'engine.state', 'release', 'confirm', 'closed']);
  assert.deepEqual(x.exits, [true]);
  assert.equal(x.receipts[0].checks, 3);
  assert.equal(x.timers.size, 0);
});

for (const counters of [{ icmpEcho: 1 }, { rxPackets: 1 }, { rxDropped: 1 }, { txErrors: 1 }, { icmpEcho: NaN }]) {
  test('an invalid packet receipt is not credited: ' + JSON.stringify(counters), async () => {
    const x = setup({ counters });
    await x.start();
    await x.advance(5300);
    const failed = await x.send('Attach');
    assert.deepEqual([failed.checks, failed.phase, failed.errorCode], [1, 'idle', 'check']);
    await x.advance(4100);
    assert.equal(x.receipts[0].errorCode, 'check');
  });
}

test('invalid launch, incompatible builds and a busy lock cannot open the core', () => {
  const x = setup({ locked: true });
  for (const invalid of ['', '/files|ticket', x.params + '|another', x.params.replace('/app/', '/../')]) {
    assert.throws(() => x.launch(invalid));
  }
  for (const flag of ['serviceLab', 'emulatorBuild']) {
    x.bridge[flag] = false;
    assert.throws(() => x.launch());
    x.bridge[flag] = true;
  }
  assert.deepEqual(x.events, []);
  assert.throws(() => x.launch(), /busy/);
  assert.deepEqual(x.events, ['listen']);
});

test('stop during a pending echo waits for its release, never credits it and leaves no active callbacks', async () => {
  const gate = Promise.withResolvers();
  const x = setup({ gate: gate.promise });
  await x.start();
  await x.advance(5050);
  assert.equal((await x.send('Stop')).phase, 'stopping');
  await x.advance(1000);
  assert.equal(x.events.includes('release'), false);
  gate.resolve();
  await x.advance(4200);
  assert.deepEqual(x.exits, [true]);
  assert.equal(x.receipts[0].checks, 1);
  assert.equal(x.timers.size, 0);
});

for (const fault of ['markFailure', 'confirmFailure', 'tunFailure']) {
  test(fault + ' cannot produce a successful owner exit', async () => {
    const x = setup({ [fault]: true });
    await x.start();
    if (fault !== 'markFailure') await x.send('Stop');
    await x.advance(4400);
    assert.deepEqual(x.exits, [false]);
    if (fault !== 'confirmFailure') assert.deepEqual(x.receipts, []);
    if (fault === 'markFailure') assert.equal(x.events.includes('open'), false);
    assert.equal(x.events.at(-1), 'closed');
  });
}

test('the automatic deadline stops an unobserved loopback session and releases it before exit', async () => {
  const x = setup({ elapsed: 45000 });
  assert.equal((await x.start()).delayMs, 1);
  await x.advance(65000);
  assert.deepEqual(x.exits, [true]);
  assert.equal(x.receipts[0].phase, 'idle');
  assert.equal(x.receipts[0].checks, 12);
  assert.equal(x.timers.size, 0);
});
