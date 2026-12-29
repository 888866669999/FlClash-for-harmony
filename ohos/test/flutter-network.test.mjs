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
    tick() {
      assert.equal(timers.size, 1);
      const [key, { fn }] = timers.entries().next().value;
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

test('registration and read failures recover without a second active listener', async () => {
  const h = fixture();
  const first = h.listen();
  first.done(new Error('unavailable'));
  const read = h.connection.getDefaultNet;
  h.connection.getDefaultNet = async () => { throw new Error(); };
  await h.tick();
  h.connection.getDefaultNet = read;
  await h.tick();
  h.bridge.foreground();
  h.observers[1].done();
  await h.tick();
  assert.equal(h.events.length, 2);
  h.bridge.detach();
  assert.deepEqual(h.observers.map(s => s.removed), [0, 1]);
});
