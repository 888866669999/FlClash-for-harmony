import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { sandbox } from './service-fixture.mjs';

const FIRST_DELAY = 90;
const PRIMARY_DELAY = 180;
const ALTERNATE_DELAY = 420;
const nodeDelay = alternate => alternate ? ALTERNATE_DELAY : PRIMARY_DELAY;

function setup(run) {
  const x = sandbox();
  const service = new x.TunnelCoordinator('process-A', run, x.now);
  return { ...x, service, snapshot: () => service.snapshot() };
}

async function hold(lease) {
  lease.attaching();
  await lease.hold(FIRST_DELAY, async alternate => nodeDelay(alternate));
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
    assert.deepEqual([a.phase, a.generation, a.delayMs], ['running', n, FIRST_DELAY]);
    service.start();
    assert.deepEqual(snapshot(), a);
    service.stop(); service.stop(); service.start(); service.stop(); service.start(); service.start();
    assert.equal(snapshot().phase, 'stopping');
    assert.equal(leases.at(-1).active(), false);
    assert.equal(leases.at(-1).cancelled(), true);
    await flush(); await flush();
    const b = snapshot();
    assert.deepEqual([b.phase, b.generation, b.delayMs], ['running', n + 1, FIRST_DELAY]);
    assert(b.seq > a.seq);
    const old = leases.at(-2);
    assert.equal(old.cancelled(), false);
    old.failed(); old.uncertain(); old.attaching(); old.releasing();
    assert.deepEqual(snapshot(), b);
  }
  service.stop();
  assert.equal(snapshot().delayMs, 0);
  await flush(); await flush();
  assert.deepEqual([snapshot().phase, snapshot().delayMs], ['idle', 0]);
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
  assert.deepEqual([state.phase, state.checks, state.delayMs], ['running', 3, PRIMARY_DELAY]);
  state.phase = 'idle';
  assert.equal(snapshot().phase, 'running');
  await advance(48999);
  assert.deepEqual([snapshot().checks, snapshot().delayMs], [12, ALTERNATE_DELAY]);
  await advance(1);
  assert.deepEqual([snapshot().phase, snapshot().errorCode, snapshot().delayMs, timers.size], ['idle', 'none', 0, 0]);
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
      try {
        await lease.hold(FIRST_DELAY, async () => { calls++; await gate.promise; return PRIMARY_DELAY; });
      } finally { closed = true; }
    });
    service.start(); await advance(18000);
    if (stop) {
      service.stop();
      assert.equal(snapshot().delayMs, 0);
    }
    assert.equal(closed, false);
    gate.reject(new Error()); await advance(10000);
    assert.deepEqual([calls, closed, snapshot().checks, snapshot().errorCode, snapshot().delayMs],
      [1, true, 1, stop ? 'none' : 'check', 0]);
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

test('hold requires an integer firstDelay in 1..1500 and seeds the running delay', async () => {
  for (const firstDelay of [1, 1500]) {
    const calls = [];
    const x = setup(async lease => {
      lease.attaching();
      await lease.hold(firstDelay, async alternate => { calls.push(alternate); return PRIMARY_DELAY; });
    });
    x.service.start(); await x.advance(0);
    const running = x.snapshot();
    assert.deepEqual([running.phase, running.checks, running.alternate, running.checking, running.delayMs],
      ['running', 1, false, false, firstDelay]);
    x.service.stop(); await x.advance(0);
    assert.deepEqual([x.snapshot().phase, x.snapshot().delayMs], ['idle', 0]);
    assert.deepEqual(calls, []);
  }
  for (const firstDelay of [undefined, null, 0, -1, 1501, 1.5, NaN, Infinity, '100', true]) {
    const x = setup(async lease => {
      lease.attaching();
      await lease.hold(firstDelay, async () => PRIMARY_DELAY);
    });
    x.service.start(); await x.advance(0);
    const failed = x.snapshot();
    assert.deepEqual([failed.phase, failed.errorCode, failed.checks, failed.delayMs, x.timers.size],
      ['idle', 'startup', 0, 0, 0], `firstDelay ${String(firstDelay)}`);
  }
});

test('successful checks update checks, alternate and delay together while bad returns fail the flow', async () => {
  for (const returned of [1, 1500]) {
    const gate = Promise.withResolvers();
    const x = setup(async lease => {
      lease.attaching();
      await lease.hold(FIRST_DELAY, async alternate => alternate ? gate.promise : PRIMARY_DELAY);
    });
    x.service.start(); await x.advance(0);
    assert.deepEqual([x.snapshot().phase, x.snapshot().checks, x.snapshot().alternate, x.snapshot().checking,
      x.snapshot().delayMs], ['running', 1, false, false, FIRST_DELAY]);
    await x.advance(5000);
    assert.deepEqual([x.snapshot().mode, x.snapshot().alternate, x.snapshot().checking, x.snapshot().checks,
      x.snapshot().delayMs], ['auto', false, true, 1, FIRST_DELAY]);
    gate.resolve(returned); await x.advance(0);
    assert.deepEqual([x.snapshot().mode, x.snapshot().alternate, x.snapshot().checking, x.snapshot().checks,
      x.snapshot().delayMs], ['auto', true, false, 2, returned]);
    x.service.stop(); await x.advance(0);
    assert.equal(x.snapshot().delayMs, 0);
  }
  for (const bad of [0, -1, 1501, 1.5, NaN, Infinity, '100', null, undefined, {}, []]) {
    const x = setup(async lease => {
      lease.attaching();
      await lease.hold(FIRST_DELAY, async alternate => alternate ? bad : PRIMARY_DELAY);
    });
    x.service.start(); await x.advance(0);
    await x.advance(5000);
    const failed = x.snapshot();
    assert.deepEqual([failed.phase, failed.errorCode, failed.checks, failed.alternate, failed.delayMs, x.timers.size],
      ['idle', 'check', 1, false, 0, 0], `returned ${String(bad)}`);
  }
});

test('selection modes start auto/A and choose accepts only a live running generation', async () => {
  const checks = [];
  const ready = Promise.withResolvers(), attach = Promise.withResolvers();
  let runs = 0, x;
  x = setup(async lease => {
    runs++;
    await ready.promise;
    lease.attaching();
    await attach.promise;
    await lease.hold(FIRST_DELAY, async alternate => { checks.push(alternate); return nodeDelay(alternate); });
  });
  const { types, service, snapshot, advance, timers } = x;
  assert.deepEqual([types.SelectionMode.Auto, types.SelectionMode.Primary, types.SelectionMode.Alternate],
    ['auto', 'primary', 'alternate']);
  const idle = snapshot();
  for (const mode of ['auto', 'primary', 'alternate', 'bogus']) assert.equal(service.choose(mode), false);
  assert.deepEqual(snapshot(), idle);
  service.start();
  assert.equal(snapshot().phase, 'preparing');
  const preparing = snapshot();
  for (const mode of ['auto', 'primary', 'alternate', 'bogus']) assert.equal(service.choose(mode), false);
  assert.deepEqual(snapshot(), preparing);
  ready.resolve();
  await advance(0);
  assert.equal(snapshot().phase, 'attaching');
  const attaching = snapshot();
  for (const mode of ['auto', 'primary', 'alternate', 'bogus']) assert.equal(service.choose(mode), false);
  assert.deepEqual(snapshot(), attaching);
  attach.resolve();
  await advance(0);
  const first = snapshot();
  assert.deepEqual([
    first.phase, first.generation, first.checks, first.mode, first.alternate, first.checking,
    first.revision, first.errorCode, first.delayMs
  ], ['running', 1, 1, 'auto', false, false, 'local-v5', 'none', FIRST_DELAY]);
  assert.equal(runs, 1);
  assert.equal(service.choose('bogus'), false);
  assert.deepEqual(snapshot(), first);
  assert.equal(service.choose(types.SelectionMode.Auto), true);
  assert.deepEqual(snapshot(), first);
  assert.equal(service.choose(types.SelectionMode.Primary), true);
  const selected = snapshot();
  assert.deepEqual([selected.mode, selected.alternate, selected.checking, selected.checks, selected.generation,
    selected.delayMs], ['primary', false, true, 1, 1, FIRST_DELAY]);
  assert(selected.seq > first.seq);
  assert.equal(service.choose(types.SelectionMode.Primary), true);
  assert.deepEqual(snapshot(), selected);
  await advance(0);
  const verified = snapshot();
  assert.deepEqual([verified.mode, verified.alternate, verified.checking, verified.checks, verified.delayMs],
    ['primary', false, false, 2, PRIMARY_DELAY]);
  assert.deepEqual(checks, [false]);
  assert.equal(service.choose(types.SelectionMode.Primary), true);
  assert.deepEqual(snapshot(), verified);
  service.stop();
  const stopping = snapshot();
  assert.deepEqual([stopping.phase, stopping.checking, stopping.delayMs], ['stopping', false, 0]);
  for (const mode of ['auto', 'primary', 'alternate', 'bogus']) assert.equal(service.choose(mode), false);
  assert.deepEqual(snapshot(), stopping);
  await advance(0);
  assert.equal(snapshot().phase, 'idle');
  const stopped = snapshot();
  assert.equal(stopped.delayMs, 0);
  for (const mode of ['auto', 'primary', 'alternate', 'bogus']) assert.equal(service.choose(mode), false);
  assert.deepEqual(snapshot(), stopped);
  assert.equal(timers.size, 0);
  const unknown = setup(async lease => {
    lease.onStop(() => { throw new Error('uncertain'); });
    await hold(lease);
  });
  unknown.service.start();
  unknown.service.stop();
  const uncertain = unknown.snapshot();
  assert.equal(uncertain.phase, 'cleanupUnknown');
  for (const mode of ['auto', 'primary', 'alternate', 'bogus']) assert.equal(unknown.service.choose(mode), false);
  assert.deepEqual(unknown.snapshot(), uncertain);
});

test('manual selection verifies immediately and rechecks the same node while auto waits before alternating', async () => {
  const checks = [];
  let x;
  x = setup(async lease => {
    lease.attaching();
    await lease.hold(FIRST_DELAY, async alternate => {
      checks.push({ alternate, time: x.now() });
      return nodeDelay(alternate);
    });
  });
  const { types, service, snapshot, advance } = x;
  service.start();
  const initial = snapshot();
  assert.deepEqual([initial.phase, initial.mode, initial.alternate, initial.checks, initial.checking, initial.delayMs],
    ['running', 'auto', false, 1, false, FIRST_DELAY]);
  await advance(5000);
  assert.deepEqual(checks, [{ alternate: true, time: 5000 }]);
  assert.deepEqual([snapshot().mode, snapshot().alternate, snapshot().checks, snapshot().checking, snapshot().delayMs],
    ['auto', true, 2, false, ALTERNATE_DELAY]);
  assert.equal(service.choose(types.SelectionMode.Alternate), true);
  assert.deepEqual([snapshot().mode, snapshot().alternate, snapshot().checking, snapshot().checks, snapshot().delayMs],
    ['alternate', true, true, 2, ALTERNATE_DELAY]);
  assert.equal(service.choose(types.SelectionMode.Alternate), true);
  await advance(0);
  assert.deepEqual(checks.at(-1), { alternate: true, time: 5000 });
  assert.deepEqual([snapshot().mode, snapshot().alternate, snapshot().checks, snapshot().checking],
    ['alternate', true, 3, false]);
  await advance(4999);
  assert.equal(checks.length, 2);
  await advance(1);
  assert.equal(checks.length, 3);
  assert.deepEqual(checks.at(-1), { alternate: true, time: 10000 });
  assert.deepEqual([snapshot().alternate, snapshot().checks, snapshot().delayMs], [true, 4, ALTERNATE_DELAY]);
  assert.equal(service.choose(types.SelectionMode.Auto), true);
  assert.deepEqual([snapshot().mode, snapshot().alternate, snapshot().checking, snapshot().checks, snapshot().delayMs],
    ['auto', true, false, 4, ALTERNATE_DELAY]);
  await advance(4999);
  assert.equal(checks.length, 3);
  await advance(1);
  assert.equal(checks.length, 4);
  assert.deepEqual(checks.at(-1), { alternate: false, time: 15000 });
  assert.deepEqual([snapshot().mode, snapshot().alternate, snapshot().checks, snapshot().checking, snapshot().delayMs],
    ['auto', false, 5, false, PRIMARY_DELAY]);
  assert.equal(service.choose(types.SelectionMode.Primary), true);
  assert.deepEqual([snapshot().mode, snapshot().alternate, snapshot().checking, snapshot().checks, snapshot().delayMs],
    ['primary', false, true, 5, PRIMARY_DELAY]);
  await advance(0);
  assert.deepEqual(checks.at(-1), { alternate: false, time: 15000 });
  assert.deepEqual([snapshot().mode, snapshot().alternate, snapshot().checks, snapshot().checking],
    ['primary', false, 6, false]);
  await advance(5000);
  assert.deepEqual(checks.at(-1), { alternate: false, time: 20000 });
  assert.deepEqual([snapshot().alternate, snapshot().checks], [false, 7]);
  const stablePrimary = snapshot();
  assert.equal(service.choose(types.SelectionMode.Primary), true);
  assert.deepEqual(snapshot(), stablePrimary);
  await advance(4999);
  assert.equal(checks.length, 6);
  await advance(1);
  assert.equal(checks.length, 7);
  assert.deepEqual(checks.at(-1), { alternate: false, time: 25000 });
  assert.equal(snapshot().checks, 8);
  assert.equal(service.choose(types.SelectionMode.Auto), true);
  assert.deepEqual([snapshot().mode, snapshot().alternate, snapshot().checking, snapshot().checks],
    ['auto', false, false, 8]);
  await advance(4999);
  assert.equal(checks.length, 7);
  await advance(1);
  assert.equal(checks.length, 8);
  assert.deepEqual(checks.at(-1), { alternate: true, time: 30000 });
  assert.deepEqual([snapshot().alternate, snapshot().checks], [true, 9]);
});

function gatedSelection() {
  const calls = [], gates = new Map();
  let active = 0, peak = 0, x;
  x = setup(async lease => {
    lease.attaching();
    await lease.hold(FIRST_DELAY, async alternate => {
      const index = calls.length;
      calls.push({ alternate, time: x.now() });
      peak = Math.max(peak, ++active);
      try {
        const gate = gates.get(index);
        if (gate) await gate.promise;
      } finally { --active; }
      return nodeDelay(alternate);
    });
  });
  return { x, calls, gates, concurrency: () => [peak, active] };
}

test('selection changes during verification converge to the latest intent without overlap', async () => {
  const { x, calls, gates, concurrency } = gatedSelection();
  const { types, service, snapshot, advance } = x;
  service.start();
  const first = Promise.withResolvers();
  gates.set(0, first);
  assert.equal(service.choose(types.SelectionMode.Primary), true);
  await advance(0);
  assert.deepEqual(calls, [{ alternate: false, time: 0 }]);
  assert.deepEqual([snapshot().mode, snapshot().alternate, snapshot().checking, snapshot().checks, snapshot().delayMs],
    ['primary', false, true, 1, FIRST_DELAY]);
  for (const mode of [types.SelectionMode.Alternate, types.SelectionMode.Auto, types.SelectionMode.Primary,
    types.SelectionMode.Alternate]) assert.equal(service.choose(mode), true);
  assert.equal(calls.length, 1);
  assert.deepEqual([snapshot().mode, snapshot().alternate, snapshot().checking, snapshot().checks, snapshot().delayMs],
    ['alternate', false, true, 1, FIRST_DELAY]);
  const second = Promise.withResolvers();
  gates.set(1, second);
  first.resolve();
  await advance(0);
  assert.deepEqual(calls.map(item => item.alternate), [false, true]);
  assert.deepEqual([snapshot().mode, snapshot().alternate, snapshot().checking, snapshot().checks, snapshot().delayMs],
    ['alternate', false, true, 2, PRIMARY_DELAY]);
  assert.deepEqual(concurrency(), [1, 1]);
  second.resolve();
  await advance(0);
  assert.deepEqual([snapshot().mode, snapshot().alternate, snapshot().checking, snapshot().checks, snapshot().delayMs],
    ['alternate', true, false, 3, ALTERNATE_DELAY]);
  assert.deepEqual(concurrency(), [1, 0]);
  const third = Promise.withResolvers();
  gates.set(2, third);
  assert.equal(service.choose(types.SelectionMode.Primary), true);
  await advance(0);
  assert.deepEqual(calls.map(item => item.alternate), [false, true, false]);
  assert.deepEqual([snapshot().mode, snapshot().checking, snapshot().delayMs], ['primary', true, ALTERNATE_DELAY]);
  assert.equal(service.choose(types.SelectionMode.Alternate), true);
  assert.equal(service.choose(types.SelectionMode.Primary), true);
  third.resolve();
  await advance(0);
  assert.deepEqual(calls.map(item => item.alternate), [false, true, false]);
  assert.deepEqual([snapshot().mode, snapshot().alternate, snapshot().checking, snapshot().checks, snapshot().delayMs],
    ['primary', false, false, 4, PRIMARY_DELAY]);
  assert.deepEqual([...concurrency(), calls.length], [1, 0, 3]);
  const fourth = Promise.withResolvers();
  gates.set(3, fourth);
  assert.equal(service.choose(types.SelectionMode.Alternate), true);
  await advance(0);
  assert.deepEqual(calls.at(-1), { alternate: true, time: 0 });
  assert.deepEqual([snapshot().checking, snapshot().delayMs], [true, PRIMARY_DELAY]);
  assert.equal(service.choose(types.SelectionMode.Auto), true);
  assert.deepEqual([snapshot().mode, snapshot().checking, snapshot().checks, snapshot().delayMs],
    ['auto', true, 4, PRIMARY_DELAY]);
  fourth.resolve();
  await advance(0);
  assert.deepEqual([snapshot().mode, snapshot().alternate, snapshot().checking, snapshot().checks, snapshot().delayMs],
    ['auto', true, false, 5, ALTERNATE_DELAY]);
  assert.equal(calls.length, 4);
  await advance(4999);
  assert.equal(calls.length, 4);
  await advance(1);
  assert.deepEqual([calls.length, calls.at(-1)], [5, { alternate: false, time: 5000 }]);
  assert.deepEqual([snapshot().mode, snapshot().alternate, snapshot().checking, snapshot().checks, snapshot().delayMs],
    ['auto', false, false, 6, PRIMARY_DELAY]);
  assert.deepEqual([...concurrency(), calls.length], [1, 0, 5]);
});

test('selection work never overlaps or extends the running deadline, and stop or timeout discards late verification', async () => {
  for (const kind of ['stop', 'timeout']) {
    const { x, calls, gates, concurrency } = gatedSelection();
    const { types, service, snapshot, advance, timers } = x;
    service.start();
    await advance(5000);
    assert.deepEqual([snapshot().mode, snapshot().alternate, snapshot().checks, snapshot().delayMs],
      ['auto', true, 2, ALTERNATE_DELAY]);
    const late = Promise.withResolvers();
    gates.set(1, late);
    assert.equal(service.choose(types.SelectionMode.Primary), true);
    await advance(0);
    assert.deepEqual([snapshot().mode, snapshot().alternate, snapshot().checking, snapshot().checks, snapshot().delayMs],
      ['primary', true, true, 2, ALTERNATE_DELAY]);
    assert.deepEqual(calls.map(item => item.alternate), [true, false]);
    if (kind === 'stop') {
      await advance(1000);
      service.stop();
    } else {
      await advance(54999);
      assert.equal(service.choose(types.SelectionMode.Alternate), true);
      assert.equal(snapshot().phase, 'running');
      await advance(1);
      assert.equal(x.now(), 60000);
    }
    assert.equal(snapshot().phase, 'stopping');
    assert.deepEqual([snapshot().checking, snapshot().alternate, snapshot().checks, snapshot().errorCode,
      snapshot().delayMs], [false, true, 2, 'none', 0]);
    const interrupted = snapshot();
    for (const mode of ['auto', 'primary', 'alternate']) assert.equal(service.choose(mode), false);
    assert.deepEqual(snapshot(), interrupted);
    late.resolve();
    await advance(0);
    const settled = snapshot();
    assert.equal(settled.phase, 'idle');
    assert.deepEqual([settled.alternate, settled.checks, settled.checking, settled.errorCode, settled.delayMs],
      [true, 2, false, 'none', 0]);
    for (const mode of ['auto', 'primary', 'alternate']) assert.equal(service.choose(mode), false);
    assert.deepEqual(snapshot(), settled);
    assert.deepEqual(calls.map(item => item.alternate), [true, false]);
    assert.deepEqual([...concurrency(), timers.size], [1, 0, 0]);
  }
});

test('one nonblocking sample per second; old generations cannot write or release the new reader', async () => {
  for (const failure of [true, false]) {
    const calls = [];
    const x = setup(async lease => {
      lease.attaching();
      await lease.hold(FIRST_DELAY, async () => PRIMARY_DELAY, () => {
        const next = Promise.withResolvers();
        calls.push(next);
        return next.promise;
      });
    });
    const { service, advance, snapshot } = x;
    service.start();
    service.requestTraffic();
    await advance(1300);
    service.requestTraffic();
    assert.equal(calls.length, 1);
    service.stop(); service.start();
    await advance(0);
    service.requestTraffic();
    if (failure) calls[0].reject(new Error('stale'));
    else calls[0].resolve({ upload: 888, download: 777 });
    await advance(0);
    service.requestTraffic();
    assert.equal(calls.length, 2);
    assert.equal(snapshot().traffic, undefined);
    calls[1].resolve({ upload: 7, download: 99 });
    await advance(999);
    snapshot().traffic.upload = 77;
    assert.deepEqual(snapshot().traffic, { at: 1300, upload: 7, download: 99 });
    service.requestTraffic();
    assert.equal(calls.length, 2);
    await advance(1);
    service.requestTraffic();
    calls[2].resolve({ upload: 9, download: 98 });
    await advance(0);
    assert.deepEqual([snapshot().phase, snapshot().errorCode, snapshot().traffic, snapshot().delayMs, x.timers.size],
      ['idle', 'check', undefined, 0, 0]);
  }
});
