import assert from 'node:assert/strict';
import { isIP } from 'node:net';
import test from 'node:test';
import { sandbox } from './service-fixture.mjs';

const names = ['netAvailable', 'netLost', 'netUnavailable', 'netCapabilitiesChange', 'netConnectionPropertiesChange'];
const a = '192.0.2.53';
const b = '2001:db8::53';
const physical = { networkCap: [12, 15], bearerTypes: [1] };
const FIRST_DELAY = 240;
const PRIMARY_DELAY = 180;
const ALTERNATE_DELAY = 420;

function setup(options = {}) {
  const events = [], logs = [], updates = [], listeners = [], formatted = [];
  const state = { id: 101, caps: physical, props: { interfaceName: 'test', dnses: [{ address: a }] } };
  const connection = {
    NetCap: { NET_CAPABILITY_INTERNET: 12, NET_CAPABILITY_NOT_VPN: 15 }, NetBearType: { BEARER_VPN: 4 },
    createNetConnection(...args) {
      assert.deepEqual(args, []);
      const callbacks = new Map();
      const listener = {
        on(name, callback) { callbacks.set(name, callback); },
        emit(name = names[0]) { callbacks.get(name)({ netId: 999, dnses: [] }); },
        register(done) {
          events.push('register');
          assert.deepEqual([...callbacks.keys()].sort(), [...names].sort());
          if (options.register) options.register(done, listener); else done();
        },
        unregister(done) {
          events.push('unregister');
          if (options.unregister) options.unregister(done); else done();
        },
      };
      listeners.push(listener);
      return listener;
    },
    async getDefaultNet() { events.push('net'); return options.net ? options.net() : { netId: state.id }; },
    async getNetCapabilities({ netId }) { events.push(`caps:${netId}`); return state.caps; },
    async getConnectionProperties({ netId }) {
      events.push(`props:${netId}`);
      return options.props ? options.props() : state.props;
    },
  };
  const bridge = { dnsAddress(address, family, port) {
    formatted.push([address, family, port]);
    if (!isIP(address)) return '';
    return `${isIP(address) === 4 ? address : `[${address.toLowerCase()}]`}:${port || 53}`;
  } };
  const x = sandbox({
    '@kit.NetworkKit': { connection }, 'libflclash_bridge.so': { default: bridge },
    '@kit.PerformanceAnalysisKit': { hilog: { info: (...args) => logs.push(args) } },
  });
  const { readNetwork } = x.load('extension/NetworkSnapshot');
  const { NetworkMonitor } = x.load('extension/NetworkMonitor');
  const service = new x.TunnelCoordinator('test', async lease => {
    lease.attaching();
    const monitor = new NetworkMonitor({ async updateNetwork(servers, switched) {
      events.push('update');
      updates.push([servers, switched]);
      if (options.report) await options.report();
    } }, lease);
    try {
      await monitor.start();
      await lease.hold(options.firstDelay ?? FIRST_DELAY,
        async alternate => alternate ? ALTERNATE_DELAY : PRIMARY_DELAY);
    } finally {
      lease.releasing();
      try { await monitor.close(); } catch { lease.uncertain(); }
    }
  }, x.now);
  return { ...x, service, state, logs, updates, events, formatted, listeners, read: () => readNetwork(() => true),
    emit: name => listeners.at(-1).emit(name), status: () => service.snapshot(),
    start: async () => { service.start(); await x.advance(0); },
    stop: async () => {
      service.stop();
      const stopping = service.snapshot();
      await x.advance(0);
      const idle = service.snapshot();
      assert.deepEqual([stopping.delayMs, idle.delayMs], [0, 0]);
      assert.equal(x.timers.size, 0);
    },
  };
}

test('first authoritative read follows registration, ignores event payloads and coalesces duplicate notices', async () => {
  const x = setup({ register(done, listener) { listener.emit('netLost'); done(); } });
  x.state.props.dnses.push({ address: b.toUpperCase(), family: 2, port: 5353 }, { address: b, port: 5353 },
    { address: a, family: 1, port: 53 });
  await x.start();
  assert.equal(x.status().phase, 'running');
  assert.deepEqual([x.status().revision, x.status().checks, x.status().delayMs], ['local-v5', 1, FIRST_DELAY]);
  assert.deepEqual(x.events, ['register', 'net', 'caps:101', 'props:101', 'net', 'update']);
  assert.deepEqual(x.formatted, [[a, 0, 0], [b.toUpperCase(), 2, 5353], [b, 0, 5353], [a, 1, 53]]);
  assert.deepEqual(x.updates, [[[`${a}:53`, `[${b}]:5353`], false]]);
  x.events.length = 0;
  for (let i = 0; i < 100; i++) x.emit(names[i % names.length]);
  await x.advance(149);
  assert.deepEqual(x.events, []);
  await x.advance(1);
  assert.deepEqual(x.events, ['net', 'caps:101', 'props:101', 'net']);
  assert.equal(x.updates.length, 1);
  await x.stop();
  assert.deepEqual(x.logs, ['registered', 'reported', 'unregistered'].map(n => [0, 'CoreProbe', `extension.network_${n}`]));
});

test('DNS order, empty lists, offline, recovery and physical switches have distinct semantics', async () => {
  const x = setup();
  x.state.id = 0;
  await x.start();
  assert.deepEqual(x.events, ['register', 'net', 'net', 'update']);
  async function change(id, name, servers) {
    x.state.id = id;
    x.state.props = { interfaceName: name, dnses: servers.map(address => ({ address })) };
    x.emit('netConnectionPropertiesChange');
    await x.advance(150);
  }
  await change(101, 'test', [a, b]);
  await change(101, 'test', [b, a]);
  await change(101, 'test', []);
  await change(102, 'test', []);
  await change(102, 'other', [a]);
  await change(0, '', []);
  await change(0, '', []);
  await change(103, 'third', [a]);
  assert.deepEqual(x.updates, [[[], false], [[`${a}:53`, `[${b}]:53`], false], [[`[${b}]:53`, `${a}:53`], false],
    [[], false], [[], true], [[`${a}:53`], true], [[], false], [[`${a}:53`], false]]);
  await x.stop();
});

test('uncertain capabilities, properties, invalid DNS and a torn read never produce an empty override', async () => {
  const x = setup();
  for (const id of [-1, 1, 99, 123.5, NaN, '0', undefined]) {
    x.state.id = id;
    assert.equal(await x.read(), undefined);
  }
  x.state.id = 100;
  for (const caps of [undefined, {}, { ...physical, networkCap: [12] }, { ...physical, networkCap: [15] },
    { ...physical, bearerTypes: [] }, { ...physical, bearerTypes: [1, 4] }]) {
    x.state.caps = caps;
    assert.equal(await x.read(), undefined);
  }
  assert.equal(x.events.some(event => event.startsWith('props:')), false);
  x.state.caps = physical;
  const dnses = Array.from({ length: 17 }, (_, n) => ({ address: `192.0.2.${n + 1}` }));
  for (const props of [{}, { interfaceName: ' ', dnses: [] }, { interfaceName: 'test' },
    { interfaceName: 'test', dnses }, { interfaceName: 'test', dnses: [{ address: a }, { address: 'bad' }] }]) {
    x.state.props = props;
    assert.equal(await x.read(), undefined);
  }
  x.state.props = { interfaceName: 'test', dnses: [...dnses.slice(0, 16), dnses[0]] };
  assert.equal((await x.read()).servers.length, 16);
  for (const first of [0, 101]) {
    const ids = [first, 102];
    const y = setup({ net: () => ({ netId: ids.shift() }) });
    assert.equal(await y.read(), undefined);
  }
});

test('superseded reads do not run subsequent SDK calls; stale generations cannot report after a restart', async () => {
  const gate = Promise.withResolvers();
  const x = setup({ net: () => gate.promise });
  await x.start();
  assert.deepEqual([x.status().phase, x.status().delayMs], ['attaching', 0]);
  x.emit();
  await x.advance(700);
  assert.deepEqual(x.events, ['register', 'net']);
  await x.stop();
  await x.start();
  assert.deepEqual([x.status().phase, x.status().generation, x.status().delayMs], ['attaching', 2, 0]);
  gate.resolve({ netId: 101 });
  await x.advance(0);
  assert.deepEqual(x.events, ['register', 'net', 'unregister', 'register', 'net', 'caps:101', 'props:101', 'net', 'update']);
  assert.deepEqual([x.status().phase, x.status().generation, x.status().delayMs], ['running', 2, FIRST_DELAY]);
  x.listeners[0].emit('netLost');
  await x.advance(1000);
  assert.deepEqual([x.status().phase, x.status().generation, x.status().delayMs, x.updates.length, x.events.at(-1)],
    ['running', 2, FIRST_DELAY, 1, 'update']);
  await x.stop();
});

test('an event during properties discards that read and a newer event during an ACK delays readiness', async () => {
  const read = Promise.withResolvers(), reply = Promise.withResolvers();
  let reads = 0;
  const x = setup({ props: () => ++reads === 1 ? read.promise : x.state.props, report: () => reply.promise });
  await x.start();
  x.state.id = 102;
  x.emit('netLost');
  read.resolve({ interfaceName: 'old', dnses: [] });
  await x.advance(149);
  assert.deepEqual([x.updates.length, x.formatted.length, reads], [0, 0, 1]);
  await x.advance(1);
  x.emit('netAvailable');
  x.state.id = 103;
  await x.advance(1000);
  assert.deepEqual([x.status().phase, reads, x.updates.length], ['attaching', 2, 1]);
  reply.resolve();
  await x.advance(150);
  assert.deepEqual(x.updates, [[[`${a}:53`], false], [[`${a}:53`], true]]);
  assert.deepEqual([x.status().phase, x.status().delayMs], ['running', FIRST_DELAY]);
  await x.stop();
});

test('a transient read failure is retried; a persistent unknown stops without clearing the last DNS', async () => {
  let failed = true;
  const x = setup({ props() { if (failed) throw new Error('read'); return x.state.props; } });
  await x.start();
  assert.deepEqual([x.status().phase, x.status().delayMs], ['attaching', 0]);
  failed = false;
  await x.advance(499);
  assert.equal(x.status().phase, 'attaching');
  await x.advance(1);
  assert.deepEqual([x.status().phase, x.status().delayMs], ['running', FIRST_DELAY]);
  failed = true;
  x.emit();
  for (let i = 0; i < 9; i++) { await x.advance(499); x.emit(); }
  assert.equal(x.status().phase, 'running');
  await x.advance(9);
  assert.deepEqual([x.status().phase, x.status().errorCode, x.status().delayMs, x.events.at(-1), x.timers.size],
    ['idle', 'check', 0, 'unregister', 0]);
  assert.deepEqual(x.updates, [[[`${a}:53`], false]]);
});

test('hung reads and lost acknowledgements are bounded, with no late report or write retry', async () => {
  for (const stage of ['net', 'report', 'rejected']) {
    const delay = Promise.withResolvers();
    const x = setup(stage === 'rejected' ? { report: () => Promise.reject(new Error('RPC')) } : { [stage]: () => delay.promise });
    await x.start();
    await x.advance(4500);
    delay.resolve({ netId: 101 });
    await x.advance(10000);
    assert.deepEqual([x.status().phase, x.status().errorCode, x.status().delayMs, x.timers.size], ['idle', 'check', 0, 0]);
    assert.equal(x.updates.length, stage === 'net' ? 0 : 1);
    assert.equal(x.events.at(-1), 'unregister');
    assert(!JSON.stringify(x.logs).includes('network_reported'));
  }
});

test('late registration is removed once; after cleanup timeout a late success cannot unblock the next generation', async () => {
  for (const late of [false, true]) {
    let finish;
    const x = setup({ register(done) { finish = done; } });
    await x.start();
    x.service.stop();
    await x.advance(late ? 1500 : 1499);
    assert.deepEqual([x.status().phase, x.status().delayMs], [late ? 'cleanupUnknown' : 'stopping', 0]);
    finish();
    x.emit();
    await x.advance(0);
    assert.deepEqual(x.events, ['register', 'unregister']);
    assert.deepEqual([x.status().phase, x.status().delayMs], [late ? 'cleanupUnknown' : 'idle', 0]);
    if (late) {
      x.service.start();
      assert.deepEqual([x.status().generation, x.status().delayMs], [1, 0]);
    }
    assert.equal(x.timers.size, 0);
  }
});

for (const operation of ['register', 'unregister']) {
  test(`${operation} resolves synchronous failures, errors and missing callbacks conservatively`, async () => {
    for (const mode of ['throw', 'error', 'stall']) {
      const x = setup({ [operation]: done => {
        if (mode === 'throw') throw new Error('SDK');
        if (mode === 'error') done(new Error('SDK'));
      } });
      await x.start();
      if (operation === 'unregister') x.service.stop();
      await x.advance(6000);
      const unknown = operation === 'unregister' || mode === 'stall';
      assert.deepEqual([x.status().phase, x.status().errorCode, x.status().delayMs, x.timers.size],
        unknown ? ['cleanupUnknown', 'cleanup', 0, 0] : ['idle', 'check', 0, 0]);
      assert.equal(x.events.filter(e => e === 'unregister').length, Number(operation === 'unregister'));
    }
  });
}

test('the ordinary build denies network monitoring without acquiring any SDK resource', async () => {
  const { NetworkMonitor } = sandbox().load('extension/UnavailableNetwork');
  const monitor = new NetworkMonitor({}, {});
  await assert.rejects(monitor.start(), /disabled/);
  await monitor.close();
});
