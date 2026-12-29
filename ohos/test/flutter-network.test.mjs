import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compile } from './ets.mjs';

const load = compile(new URL('../flutter/NetworkEvents.ets', import.meta.url));

function fixture() {
  const events = [], observers = [], timers = new Map();
  let sequence = 0;
  const state = { id: 101, iface: 'wlan0', types: [1], flags: [12, 15], others: [] };
  const connection = {
    NetCap: { NET_CAPABILITY_INTERNET: 12, NET_CAPABILITY_NOT_VPN: 15 },
    NetBearType: { BEARER_WIFI: 1, BEARER_VPN: 4 },
    createNetConnection() {
      const observer = {
        callbacks: {}, removed: 0,
        on(name, callback) { this.callbacks[name] = callback; },
        register(done) { this.done = done; },
        unregister(done) { this.removed++; done(); },
      };
      observers.push(observer);
      return observer;
    },
    async getDefaultNet() { return { netId: state.id }; },
    async getNetCapabilities({ netId }) {
      return { networkCap: state.flags, bearerTypes: netId === 500 ? [4] : state.types };
    },
    async getAllNets() { return [state.id, ...state.others].map(netId => ({ netId })); },
    async getConnectionProperties() { return { interfaceName: state.iface }; },
  };
  const out = {};
  load(out, name => ({ '@kit.NetworkKit': { connection }, '@kit.PerformanceAnalysisKit': { hilog: { warn() {}, info() {} } } })[name],
    undefined, (fn, delay) => { timers.set(++sequence, {fn, delay}); return sequence; }, key => timers.delete(key));
  const bridge = new out.NetworkEvents();
  return {
    state, events, observers, connection, bridge, timers,
    listen() {
      bridge.onListen(null, { success: data => events.push(Object.fromEntries(data)) });
      return observers.at(-1);
    },
    tick(delay) {
      const pending = [...timers].filter(([, timer]) => delay === undefined || timer.delay === delay);
      assert.equal(pending.length, 1, 'expected one timer at ' + (delay ?? 'any delay'));
      const [key, { fn }] = pending[0];
      timers.delete(key);
      return fn();
    },
  };
}

test('combine bursts, detect new uplinks, keep same-link refresh and handle loss and resume', async () => {
  const h = fixture();
  const sub = h.listen();
  sub.done();
  await h.tick();
  for (const callback of Object.values(sub.callbacks)) callback();
  assert.equal(Object.keys(sub.callbacks).length, 6);
  h.state.others = [500];
  await h.tick();
  h.state.id = 0;
  h.state.others = [];
  sub.callbacks.netLost();
  await h.tick();
  Object.assign(h.state, {id: 102, iface: 'eth0', types: [3]});
  h.bridge.foreground();
  await h.tick();
  assert.deepEqual(h.events, [
    {wifi: true, vpn: false, uplink: '101:wlan0'}, {wifi: true, vpn: true, uplink: '101:wlan0'},
    {wifi: false, vpn: false}, {wifi: false, vpn: false, uplink: '102:eth0'},
  ]);
  h.bridge.onCancel(null);
  sub.callbacks.netAvailable();
  h.bridge.foreground();
  h.bridge.detach();
  assert.equal(h.timers.size, 0);
  assert.equal(sub.removed, 1);
  assert.equal(h.observers.length, 1);
});

test('late registration, repeated listen and final detach cannot steal another stream', async () => {
  const h = fixture();
  const old = h.listen();
  const live = h.listen();
  live.done();
  old.done();
  assert.equal(old.removed, 1);
  old.callbacks.netLost();
  await h.tick();
  assert.equal(h.events.length, 1);
  const pending = h.listen();
  h.bridge.detach();
  pending.done();
  h.listen();
  assert.equal(h.observers.length, 3);
  assert.equal(live.removed, 1);
  assert.equal(pending.removed, 1);
  assert.equal(h.timers.size, 0);
});

test('discard snapshots when the network changes during a read, even without a callback', async () => {
  const h = fixture();
  const sub = h.listen();
  sub.done();
  const original = h.connection.getConnectionProperties;
  h.connection.getConnectionProperties = async () => {
    h.state.id++;
    return { interfaceName: 'stale' };
  };
  await h.tick();
  h.connection.getConnectionProperties = original;
  const read = h.tick();
  sub.callbacks.netCapabilitiesChange();
  await read;
  assert.equal(h.events.length, 0);
  await h.tick();
  assert.equal(h.events[0].uplink, '102:wlan0');
  h.bridge.foreground();
  const final = h.tick();
  h.bridge.onCancel(null);
  await final;
  assert.equal(h.events.length, 1);
  assert.equal(h.timers.size, 0);
});

for (const bad of [{id: 1}, {id: NaN}, {id: -1}, {iface: ' '}, {types: []}, {types: [4]}, {flags: [12]}, {flags: [15]}]) {
  test(`invalid default does not fabricate loss or cause an endless retry: ${JSON.stringify(bad)}`, async () => {
    const h = fixture();
    h.listen().done();
    const good = {...h.state};
    Object.assign(h.state, bad);
    for (let n = 0; n < 4; n++) await h.tick();
    assert.equal(h.timers.size, 0);
    assert.deepEqual(h.events, []);
    Object.assign(h.state, good);
    h.bridge.foreground();
    await h.tick();
    assert.equal(h.events.length, 1);
  });
}

test('a read failure recovers without another network notification', async () => {
  const h = fixture();
  h.listen().done();
  const read = h.connection.getDefaultNet;
  h.connection.getDefaultNet = async () => { throw new Error(); };
  await h.tick();
  assert.deepEqual(h.events, []);
  h.connection.getDefaultNet = read;
  await h.tick(250);
  assert.equal(h.events.length, 1);
  assert.equal(h.timers.size, 0);
  h.bridge.detach();
});

test('resume interrupts both backoffs without a second active listener', async () => {
  const h = fixture();
  const first = h.listen();
  first.done(new Error('unavailable'));
  h.state.iface = '';
  await h.tick(60);
  h.state.iface = 'wlan0';
  h.bridge.foreground();
  assert.equal(h.timers.size, 1);
  await h.tick(60);
  h.observers[1].done();
  await h.tick();
  assert.equal(h.events.length, 2);
  h.bridge.detach();
  assert.deepEqual(h.observers.map(s => s.removed), [0, 1]);
});

test('registration recovers in the foreground and DNS-only notices keep the same uplink', async () => {
  const h = fixture();
  const failed = h.listen();
  failed.done(new Error('busy'));
  await h.tick(60);
  await h.tick(250);
  const live = h.observers[1];
  live.done();
  await h.tick();
  failed.callbacks.netLost();
  assert.equal(h.timers.size, 0);
  live.callbacks.netConnectionPropertiesChange({
    netHandle: { netId: 999 }, connectionProperties: { interfaceName: 'old', dnses: [{ address: '192.0.2.53' }] },
  });
  await h.tick();
  assert.deepEqual(h.events, Array(3).fill({ wifi: true, vpn: false, uplink: '101:wlan0' }));
  h.bridge.detach();
  assert.deepEqual(h.observers.map(s => s.removed), [0, 1]);
  assert.equal(h.timers.size, 0);
});

test('synchronous registration failures back off, stop and can recover on resume', async () => {
  const h = fixture();
  const create = h.connection.createNetConnection;
  let attempts = 0;
  h.connection.createNetConnection = () => { attempts++; throw new Error('service unavailable'); };
  h.listen();
  await h.tick(60);
  for (const delay of [250, 500, 750]) await h.tick(delay);
  assert.equal(attempts, 4);
  assert.equal(h.events.length, 1);
  assert.equal(h.timers.size, 0);
  h.connection.createNetConnection = create;
  h.bridge.foreground();
  h.observers[0].done();
  await h.tick();
  assert.equal(h.events.length, 2);
  h.bridge.detach();
});

test('resume invalidates a fallback read before the new registration acknowledges', async () => {
  const h = fixture();
  h.listen().done(new Error('unavailable'));
  const old = h.tick(60);
  h.bridge.foreground();
  await old;
  assert.deepEqual(h.events, []);
  h.state.id = 102;
  await h.tick(60);
  assert.deepEqual(h.events.map(e => e.uplink), ['102:wlan0']);
  h.bridge.detach();
  h.observers[1].done();
  assert.equal(h.observers[1].removed, 1);
  assert.equal(h.timers.size, 0);
});

test('stalled property read cannot mask a later network or overwrite it on late completion', async () => {
  const h = fixture();
  const sub = h.listen();
  sub.done();
  const blocked = Promise.withResolvers();
  const started = Promise.withResolvers();
  const properties = h.connection.getConnectionProperties;
  h.connection.getConnectionProperties = () => { started.resolve(); return blocked.promise; };
  const old = h.tick();
  await started.promise;
  h.connection.getConnectionProperties = properties;
  Object.assign(h.state, { id: 102, iface: 'eth0', types: [3] });
  sub.callbacks.netConnectionPropertiesChange();
  h.bridge.foreground();
  await h.tick(60);
  assert.deepEqual(h.events, [{ wifi: false, vpn: false, uplink: '102:eth0' }]);
  blocked.resolve({ interfaceName: 'stale' });
  await old;
  assert.equal(h.events.length, 1);
  assert.equal(h.timers.size, 0);
  assert.equal(h.observers.length, 1);
  h.bridge.detach();
});

test('detach stops the remaining SDK calls of an in-flight snapshot', async () => {
  const h = fixture();
  const sub = h.listen();
  sub.done();
  let calls = 0;
  h.connection.getNetCapabilities = async () => { calls++; throw new Error('closed'); };
  const read = h.tick();
  h.bridge.detach();
  sub.callbacks.netConnectionPropertiesChange();
  await read;
  assert.equal(calls, 0);
  assert.deepEqual(h.events, []);
  assert.equal(h.timers.size, 0);
});

test('cancellation drops both pending retries before a new stream subscribes', async () => {
  const h = fixture();
  const failed = h.listen();
  failed.done(new Error('busy'));
  h.state.iface = '';
  await h.tick(60);
  assert.equal(h.timers.size, 2);
  h.bridge.onCancel(null);
  assert.equal(h.timers.size, 0);
  h.state.iface = 'wlan0';
  h.listen().done();
  await h.tick();
  failed.callbacks.netConnectionPropertiesChange();
  assert.equal(h.timers.size, 0);
  assert.equal(h.observers.length, 2);
  assert.equal(h.events.length, 1);
  h.bridge.detach();
});

test('a DNS change supersedes the final check even when the default network ID stays the same', async () => {
  const h = fixture();
  const sub = h.listen();
  sub.done();
  await h.tick();
  const blocked = Promise.withResolvers();
  const started = Promise.withResolvers();
  const getDefault = h.connection.getDefaultNet;
  let reads = 0;
  h.connection.getDefaultNet = () => {
    if (++reads !== 2) return getDefault();
    started.resolve();
    return blocked.promise;
  };
  h.state.iface = 'stale';
  sub.callbacks.netAvailable();
  const old = h.tick();
  await started.promise;
  h.state.iface = 'wlan0';
  const properties = { interfaceName: 'wlan0', dnses: [{ address: '192.0.2.54' }] };
  h.connection.getConnectionProperties = async () => properties;
  sub.callbacks.netConnectionPropertiesChange({ netHandle: { netId: 101 }, connectionProperties: properties });
  const [timer] = h.timers.keys();
  for (let i = 0; i < 50; i++) sub.callbacks.netConnectionPropertiesChange();
  assert.deepEqual([...h.timers.keys()], [timer]);
  await h.tick(60);
  blocked.resolve({ netId: 101 });
  await old;
  assert.deepEqual(h.events.map(e => e.uplink), ['101:wlan0', '101:wlan0']);
  assert.equal(h.timers.size, 0);
  h.bridge.detach();
});
