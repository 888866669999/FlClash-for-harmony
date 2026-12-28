import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { sandbox } from './service-fixture.mjs';

function setup(run) {
  const x = sandbox();
  const service = new x.TunnelCoordinator('process-A', run, x.now);
  return { ...x, service, snapshot: () => service.snapshot() };
}

async function hold(lease) {
  lease.attaching();
  await lease.hold(async () => {});
}

test('100 overlapping latest intents never overlap physical resources or resurrect an old generation', async () => {
  let opened = 0, closed = 0, peak = 0;
  const leases = [];
  const { service, snapshot, timers } = setup(async lease => {
    leases.push(lease);
    peak = Math.max(peak, ++opened - closed);
    try { await hold(lease); } finally { await flush(); closed++; }
  });
  service.start();
  for (let n = 1; n <= 100; ++n) {
    const a = snapshot();
    assert.equal(a.phase, 'running');
    assert.equal(a.generation, n);
    service.start();
    assert.deepEqual(snapshot(), a);
    service.stop(); service.stop(); service.start(); service.stop(); service.start(); service.start();
    assert.equal(snapshot().phase, 'stopping');
    assert.equal(leases.at(-1).active(), false);
    assert.equal(leases.at(-1).cancelled(), true);
    await flush(); await flush();
    const b = snapshot();
    assert.equal(b.generation, n + 1);
    assert(b.seq > a.seq);
    const old = leases.at(-2);
    assert.equal(old.cancelled(), false);
    old.failed(); old.uncertain(); old.attaching(); old.releasing();
    assert.deepEqual(snapshot(), b);
  }
  service.stop(); await flush(); await flush();
  assert.equal(snapshot().phase, 'idle');
  assert.deepEqual([opened, closed, peak, timers.size], [101, 101, 1, 0]);
});

test('a stop while awaiting late ownership settles first, even if start B is cancelled', async () => {
  const gate = Promise.withResolvers();
  let clean = 0;
  const { service, snapshot, advance } = setup(async lease => {
    await gate.promise;
    try { await hold(lease); } finally { ++clean; }
  });
  service.start(); service.stop(); service.start(); service.stop();
  gate.resolve(); await advance(100000);
  assert.deepEqual([clean, snapshot().phase, snapshot().generation, snapshot().errorCode], [1, 'idle', 1, 'none']);
});

test('hold timer starts at readiness, checks are serial, observers read independent full snapshots', async () => {
  const gate = Promise.withResolvers();
  const { service, snapshot, advance, timers } = setup(async lease => { await gate.promise; await hold(lease); });
  service.start(); await advance(14999);
  assert.equal(snapshot().phase, 'preparing');
  gate.resolve(); await advance(11000);
  const state = snapshot();
  assert.deepEqual([state.phase, state.checks], ['running', 3]);
  state.phase = 'idle';
  assert.equal(snapshot().phase, 'running');
  await advance(48999);
  assert.equal(snapshot().checks, 12);
  await advance(1);
  assert.deepEqual([snapshot().phase, snapshot().errorCode, timers.size], ['idle', 'none', 0]);
});

test('no known-good cleanup after the grace period, even on late success', async () => {
  const gate = Promise.withResolvers();
  const { service, snapshot, advance } = setup(async lease => { await hold(lease); await gate.promise; });
  service.start(); service.stop(); service.start(); await advance(5000);
  const result = snapshot();
  assert.equal(result.phase, 'cleanupUnknown');
  gate.resolve(); await flush(); service.start(); service.stop();
  assert.deepEqual(snapshot(), result);
});

test('startup timeout prevents a delayed attach from entering running', async () => {
  const gate = Promise.withResolvers();
  const { service, snapshot, advance } = setup(async lease => { await gate.promise; await hold(lease); });
  service.start(); await advance(15000);
  assert.equal(snapshot().phase, 'stopping');
  gate.resolve(); await flush();
  assert.deepEqual([snapshot().phase, snapshot().errorCode, snapshot().checks], ['idle', 'timeout', 0]);
});

test('failure and in-flight stop never count a late exchange or start another one', async () => {
  for (const stop of [false, true]) {
    const gate = Promise.withResolvers();
    let calls = 0, closed = false;
    const { service, snapshot, advance } = setup(async lease => {
      lease.attaching();
      try { await lease.hold(async () => { calls++; await gate.promise; }); } finally { closed = true; }
    });
    service.start(); await advance(18000);
    if (stop) service.stop();
    assert.equal(closed, false);
    gate.reject(new Error()); await advance(10000);
    assert.deepEqual([calls, closed, snapshot().checks, snapshot().errorCode], [1, true, 1, stop ? 'none' : 'check']);
  }
});

test('stop notifies every resource once, including after a throwing handler and stale registration', async () => {
  const seen = [];
  let owner;
  const x = setup(async lease => {
    owner = lease;
    lease.onStop(() => seen.push('guard'));
    lease.onStop(() => { seen.push('stream'); throw new Error('unknown'); });
    lease.onStop(() => seen.push('network'));
    await hold(lease);
  });
  x.service.start();
  x.service.stop();
  x.service.stop();
  owner.onStop(() => seen.push('late'));
  assert.deepEqual(seen, ['guard', 'stream', 'network', 'late']);
  await x.advance(6000);
  assert.deepEqual([x.snapshot().phase, x.timers.size], ['cleanupUnknown', 0]);
});
