import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { sandbox } from './service-fixture.mjs';

const FIRST_DELAY = 90;
const PRIMARY_DELAY = 180;
const ALTERNATE_DELAY = 420;
const nodeDelay = alternate => alternate ? ALTERNATE_DELAY : PRIMARY_DELAY;

function setup(run) {
  const instance = randomUUID(), ticket = randomUUID();
  const x = sandbox();
  const api = x.load('service/ControlProtocol');
  const coordinator = new x.TunnelCoordinator(instance, run ?? (async lease => {
    lease.attaching();
    await lease.hold(FIRST_DELAY, async alternate => nodeDelay(alternate));
  }), x.now);
  const protocol = new api.ControlProtocol(coordinator, ticket);
  function frame(op, generation = 0, permit = '', key = instance) {
    return api.request(randomUUID(), op, key, generation, permit);
  }
  function send(...args) {
    const raw = frame(...args);
    return api.response(protocol.handle(raw), JSON.parse(raw).id, instance);
  }
  return { ...x, ...api, instance, ticket, coordinator, protocol, frame, send };
}

test('the only start is bound to this extension, this generation and its unused ticket', async () => {
  const x = setup();
  const { protocol, frame, ticket, send } = x;
  assert.equal(send('Attach', 0, '', '').phase, 'idle');
  for (const raw of [frame('Start', 0, randomUUID()), frame('Start', 0, ticket, randomUUID()),
    frame('Start', 1, ticket), frame('Stop', 1), frame('GetSnapshot', 1)]) {
    assert.equal(protocol.handle(raw), 'stale');
  }
  const start = frame('Start', 0, ticket);
  const running = JSON.parse(protocol.handle(start)).state;
  assert.deepEqual([running.phase, running.checks, running.delayMs], ['running', 1, FIRST_DELAY]);
  assert.equal(protocol.handle(start), 'invalid');
  assert.equal(protocol.handle(frame('Start', 1, ticket)), 'stale');
  assert.equal(protocol.handle(frame('Stop', 0)), 'stale');
  assert.equal(send('GetSnapshot', 1).checks, 1);
  const stopping = send('Stop', 1);
  assert.deepEqual([stopping.phase, stopping.delayMs], ['stopping', 0]);
  await x.advance(0);
  const idle = send('GetSnapshot', 1);
  assert.deepEqual([idle.phase, idle.delayMs], ['idle', 0]);
  assert.equal(protocol.handle(frame('Start', 1, ticket)), 'stale');
  assert.equal(x.timers.size, 0);
});

test('malformed or noncanonical messages never reach the coordinator', () => {
  const { protocol, frame, ticket, coordinator } = setup();
  const start = frame('Start', 0, ticket);
  for (const raw of ['', 'invalid', 'null', '{}', ' '.repeat(1025), start + ' ', start.replace('"v":1', '"v":2'),
    start.replace('"v":1', '"v":0,"v":1'), start.replace('{', '{"path":"/files",'),
    frame('Attach'), frame('Stop', 0, ticket), frame('config.apply'), frame('GetSnapshot', 0, ticket),
    frame('usePrimary'), frame('UsePrimary') + ' ']) {
    assert.equal(protocol.handle(raw), 'invalid');
  }
  assert.equal(coordinator.snapshot().seq, 0);
  assert.equal(JSON.parse(protocol.handle(frame('Stop'))).state.phase, 'idle');
  assert.equal(protocol.handle(start), 'stale');
});

test('selection modes enter auto/A with mandatory local-v5 delay fields', () => {
  const x = setup();
  assert.deepEqual([x.types.SelectionMode.Auto, x.types.SelectionMode.Primary, x.types.SelectionMode.Alternate],
    ['auto', 'primary', 'alternate']);
  const idle = x.coordinator.snapshot();
  assert.deepEqual([idle.phase, idle.revision, idle.mode, idle.alternate, idle.checking, idle.checks, idle.delayMs],
    ['idle', 'local-v5', 'auto', false, false, 0, 0]);
  x.send('Start', 0, x.ticket);
  const running = x.send('GetSnapshot', 1);
  assert.deepEqual(Object.keys(running).sort(), [
    'alternate', 'checking', 'checks', 'delayMs', 'errorCode', 'generation', 'instance', 'mode', 'phase', 'revision',
    'scope', 'seq'
  ]);
  assert.deepEqual([
    running.phase, running.revision, running.mode, running.alternate, running.checking, running.checks, running.delayMs
  ], ['running', 'local-v5', 'auto', false, false, 1, FIRST_DELAY]);
});

test('selection operations keep the v1 envelope and distinguish stale, invalid and idempotent choices', async () => {
  const x = setup();
  const { protocol, frame, instance, ticket, send } = x;
  for (const op of ['UsePrimary', 'UseAlternate', 'UseAuto']) {
    assert.equal(protocol.handle(frame(op)), 'stale');
    assert.equal(protocol.handle(frame(op, 0, '', randomUUID())), 'stale');
    assert.equal(protocol.handle(frame(op, 0, ticket)), 'invalid');
  }
  const extra = JSON.parse(frame('UsePrimary'));
  extra.mode = 'primary';
  assert.equal(protocol.handle(JSON.stringify(extra)), 'invalid');
  assert.equal(protocol.handle(frame('usePrimary')), 'invalid');
  send('Start', 0, ticket);
  for (const op of ['UsePrimary', 'UseAlternate', 'UseAuto']) {
    for (const raw of [frame(op, 0), frame(op, 2), frame(op, 1, '', randomUUID())]) {
      assert.equal(protocol.handle(raw), 'stale');
    }
    for (const permit of [randomUUID(), ticket]) assert.equal(protocol.handle(frame(op, 1, permit)), 'invalid');
  }
  const before = send('GetSnapshot', 1);
  const primaryFrame = frame('UsePrimary', 1);
  const primary = x.response(protocol.handle(primaryFrame), JSON.parse(primaryFrame).id, instance, before);
  assert(primary.seq > before.seq);
  assert.deepEqual([
    primary.generation, primary.mode, primary.alternate, primary.checking, primary.checks, primary.delayMs
  ], [before.generation, 'primary', false, true, before.checks, FIRST_DELAY]);
  assert.equal(protocol.handle(primaryFrame), 'invalid');
  assert.deepEqual(send('UsePrimary', 1), primary);
  await x.advance(0);
  const settledPrimary = send('GetSnapshot', 1);
  assert.deepEqual([
    settledPrimary.mode, settledPrimary.alternate, settledPrimary.checking, settledPrimary.checks, settledPrimary.delayMs
  ], ['primary', false, false, before.checks + 1, PRIMARY_DELAY]);
  const alternateFrame = frame('UseAlternate', 1);
  const alternate = x.response(protocol.handle(alternateFrame), JSON.parse(alternateFrame).id, instance, settledPrimary);
  assert.deepEqual([alternate.mode, alternate.alternate, alternate.checking, alternate.checks, alternate.delayMs],
    ['alternate', false, true, settledPrimary.checks, PRIMARY_DELAY]);
  await x.advance(0);
  const settledAlternate = send('GetSnapshot', 1);
  assert.deepEqual([
    settledAlternate.mode, settledAlternate.alternate, settledAlternate.checking, settledAlternate.checks,
    settledAlternate.delayMs
  ], ['alternate', true, false, settledPrimary.checks + 1, ALTERNATE_DELAY]);
  const autoFrame = frame('UseAuto', 1);
  const auto = x.response(protocol.handle(autoFrame), JSON.parse(autoFrame).id, instance, settledAlternate);
  assert.deepEqual([auto.mode, auto.alternate, auto.checking, auto.checks, auto.delayMs],
    ['auto', true, false, settledAlternate.checks, ALTERNATE_DELAY]);
  assert(auto.seq > settledAlternate.seq);
  await x.advance(4999);
  assert.equal(send('GetSnapshot', 1).checks, settledAlternate.checks);
  await x.advance(1);
  const settledAuto = send('GetSnapshot', 1);
  assert.deepEqual([settledAuto.mode, settledAuto.alternate, settledAuto.checking, settledAuto.checks, settledAuto.delayMs],
    ['auto', false, false, settledAlternate.checks + 1, PRIMARY_DELAY]);
  const stopping = send('Stop', 1);
  assert.deepEqual([stopping.phase, stopping.checking], ['stopping', false]);
  for (const op of ['UsePrimary', 'UseAlternate', 'UseAuto']) assert.equal(protocol.handle(frame(op, 1)), 'stale');
  await x.advance(0);
  for (const op of ['UsePrimary', 'UseAlternate', 'UseAuto']) assert.equal(protocol.handle(frame(op, 1)), 'stale');
});

test('selection operations return stale in every unavailable phase including timeout', async () => {
  const ready = Promise.withResolvers(), attach = Promise.withResolvers();
  const x = setup(async lease => {
    await ready.promise;
    lease.attaching();
    await attach.promise;
    await lease.hold(FIRST_DELAY, async () => PRIMARY_DELAY);
  });
  x.send('Start', 0, x.ticket);
  assert.equal(x.coordinator.snapshot().phase, 'preparing');
  for (const op of ['UsePrimary', 'UseAlternate', 'UseAuto']) {
    assert.equal(x.protocol.handle(x.frame(op, 1)), 'stale');
  }
  ready.resolve();
  await x.advance(0);
  assert.equal(x.coordinator.snapshot().phase, 'attaching');
  for (const op of ['UsePrimary', 'UseAlternate', 'UseAuto']) {
    assert.equal(x.protocol.handle(x.frame(op, 1)), 'stale');
  }
  attach.resolve();
  await x.advance(0);
  assert.equal(x.coordinator.snapshot().phase, 'running');
  assert.equal(x.send('UseAuto', 1).mode, 'auto');
  const timed = setup();
  timed.send('Start', 0, timed.ticket);
  await timed.advance(60000);
  assert.equal(timed.coordinator.snapshot().phase, 'idle');
  for (const op of ['UsePrimary', 'UseAlternate', 'UseAuto']) {
    assert.equal(timed.protocol.handle(timed.frame(op, 1)), 'stale');
  }
});

test('the bounded duplicate window cannot lock out a stop or rearm a spent ticket', async () => {
  const x = setup();
  const start = x.frame('Start', 0, x.ticket);
  x.protocol.handle(start);
  for (let i = 0; i < 300; i++) assert.equal(x.send('GetSnapshot', 1).phase, 'running');
  assert.equal(x.protocol.handle(start), 'stale');
  x.send('Stop', 1);
  await x.advance(0);
  assert.equal(x.coordinator.snapshot().phase, 'idle');
});

test('snapshots enforce local-v5 delay and selection fields across phases and checks', async () => {
  const x = setup();
  const id = randomUUID();
  x.send('Start', 0, x.ticket);
  await x.advance(5000);
  const previous = x.send('GetSnapshot', 1);
  assert.deepEqual([
    previous.revision, previous.mode, previous.alternate, previous.checking, previous.checks, previous.delayMs
  ], ['local-v5', 'auto', true, false, 2, ALTERNATE_DELAY]);
  const read = (data, before = previous) => x.response(JSON.stringify(data), id, x.instance, before);
  const original = { v: 1, id, state: previous };
  const next = (diff, delayMs = previous.delayMs) => ({
    ...previous, seq: previous.seq + 1, delayMs, ...diff,
  });
  assert.deepEqual(read(original), previous);
  assert.equal(read({ ...original, state: next({ checking: true }) }).checking, true);
  assert.equal(read({ ...original, state: next({ mode: 'primary', checking: true }) }).mode, 'primary');
  assert.equal(read({ ...original, state: next({
    checks: previous.checks + 1, alternate: false, mode: 'primary', checking: false, delayMs: PRIMARY_DELAY,
  }) }).mode, 'primary');
  assert.equal(read({ ...original, state: next({
    checks: previous.checks + 1, alternate: true, mode: 'alternate', checking: false, delayMs: ALTERNATE_DELAY,
  }) }).alternate, true);
  for (const state of [
    next({ checking: true }),
    next({ mode: 'primary', checking: true }),
    next({ checks: previous.checks + 1, alternate: false, mode: 'primary', delayMs: 1 }),
    next({ checks: previous.checks + 1, alternate: false, mode: 'primary', delayMs: 1500 }),
    next({ checks: previous.checks + 1, alternate: true, mode: 'alternate', delayMs: ALTERNATE_DELAY }),
  ]) assert.deepEqual(read({ ...original, state }), state);
  for (const diff of [{ instance: randomUUID() }, { generation: 0 }, { generation: 2 }, { seq: previous.seq - 1 },
    { checks: previous.checks - 1, seq: previous.seq + 1 }, { checks: 0 }, { phase: 'idle' }, { phase: 'fake' },
    { phase: 'cleanupUnknown' }, { scope: 'global' }, { revision: 'local-v1' }, { revision: 'local-v2' },
    { revision: 'local-v3' }, { revision: 'local-v4' }, { revision: 'other' }, { extra: 1 }, { errorCode: 'check' },
    { mode: 'other' }, { mode: null }, { alternate: 0 }, { alternate: 'true' }, { checking: 0 }, { checking: 'false' },
    { delayMs: 0 }, { delayMs: -1 }, { delayMs: 1501 }, { delayMs: 1.5 }, { delayMs: '420' }, { delayMs: true }]) {
    assert.throws(() => read({ ...original, state: { ...previous, ...diff } }));
  }
  for (const delayMs of [0, -1, 1501, 1.5, '420', true, null, undefined]) {
    assert.throws(() => read({ ...original, state: next({ checks: previous.checks + 1, alternate: false, mode: 'primary',
      checking: false, delayMs }, delayMs) }));
  }
  for (const state of [
    next({ phase: 'idle', checking: true }),
    next({ alternate: false }),
    next({ phase: 'idle', checking: false, delayMs: 1 }),
    next({ phase: 'preparing', checking: false, delayMs: 1 }),
    next({ phase: 'attaching', checking: false, delayMs: 1 }),
    next({ phase: 'stopping', checking: false, delayMs: 1 }),
    next({ phase: 'cleanupUnknown', errorCode: 'cleanup', checking: false, delayMs: 1 }),
    next({ checks: previous.checks + 1, alternate: false, mode: 'primary', checking: false, delayMs: 1.5 }),
    next({ checking: true, delayMs: previous.delayMs - 1 }),
    next({ delayMs: previous.delayMs - 1 }),
    next({ mode: 'primary', checking: true, delayMs: previous.delayMs - 1 }),
    next({ checks: previous.checks + 1, mode: 'primary', alternate: true, checking: false, delayMs: PRIMARY_DELAY }),
    next({ checks: previous.checks + 1, mode: 'alternate', alternate: false, checking: false, delayMs: ALTERNATE_DELAY }),
  ]) assert.throws(() => read({ ...original, state }));
  for (const key of ['mode', 'alternate', 'checking', 'delayMs']) {
    const state = { ...previous };
    delete state[key];
    assert.throws(() => read({ v: 1, id, state }));
  }
  for (const diff of [{ id: randomUUID() }, { v: 0 }, { extra: true }]) assert.throws(() => read({ ...original, ...diff }));
  const idle = setup();
  const idleId = randomUUID();
  const zero = idle.coordinator.snapshot();
  assert.equal(zero.delayMs, 0);
  const readZero = state => idle.response(JSON.stringify({ v: 1, id: idleId, state }), idleId, idle.instance);
  assert.deepEqual(readZero(zero), zero);
  assert.throws(() => readZero({ ...zero, alternate: true }));
  assert.throws(() => readZero({ ...zero, checking: true }));
  assert.throws(() => readZero({ ...zero, delayMs: 1 }));
  const missingDelay = { ...zero };
  delete missingDelay.delayMs;
  assert.throws(() => readZero(missingDelay));
});

test('a cleanup result cannot replace the checks or fault observed at Stop', async () => {
  const x = setup();
  x.send('Start', 0, x.ticket);
  const stopping = x.send('Stop', 1);
  await x.advance(0);
  const idle = x.coordinator.snapshot();
  const read = diff => x.cleanupResult(JSON.stringify({ ...idle, ...diff }), stopping);
  assert.deepEqual(read({}), idle);
  for (const diff of [{ checks: stopping.checks + 1 }, { errorCode: 'check' }, { seq: stopping.seq }, { ticket: x.ticket },
    { alternate: !idle.alternate }, { checking: true }, { delayMs: 1 }]) {
    assert.throws(() => read(diff));
  }
  for (const key of ['mode', 'alternate', 'checking', 'delayMs']) {
    const state = { ...idle };
    delete state[key];
    assert.throws(() => x.cleanupResult(JSON.stringify(state), stopping));
  }
});

test('cleanup results preserve a verified alternate selection and mandatory fields', async () => {
  const x = setup();
  x.send('Start', 0, x.ticket);
  await x.advance(5000);
  const choosing = x.send('UsePrimary', 1);
  assert.deepEqual([choosing.mode, choosing.alternate, choosing.checks, choosing.checking, choosing.delayMs],
    ['primary', true, 2, true, ALTERNATE_DELAY]);
  const stopping = x.send('Stop', 1);
  assert.deepEqual([stopping.mode, stopping.alternate, stopping.checks, stopping.checking, stopping.delayMs],
    ['primary', true, 2, false, 0]);
  await x.advance(0);
  const idle = x.coordinator.snapshot();
  assert.deepEqual(x.cleanupResult(JSON.stringify(idle), stopping), idle);
  assert.deepEqual([idle.phase, idle.mode, idle.alternate, idle.checks, idle.checking, idle.delayMs],
    ['idle', 'primary', true, 2, false, 0]);
  for (const mode of ['auto', 'alternate']) {
    assert.throws(() => x.cleanupResult(JSON.stringify({ ...idle, mode, seq: idle.seq + 1 }), stopping));
  }
});

test('an uncertain release stays uncertain even with a newer idle result for that instance', async () => {
  const x = setup();
  x.send('Start', 0, x.ticket);
  const stopping = x.send('Stop', 1);
  await x.advance(0);
  const unknown = { ...stopping, phase: 'cleanupUnknown', errorCode: 'cleanup' };
  assert.throws(() => x.cleanupResult(JSON.stringify(x.coordinator.snapshot()), unknown));
});

test('only an accepted GetSnapshot asks for traffic; samples stay private to the live generation', async () => {
  let reads = 0;
  const x = setup(async lease => {
    lease.attaching();
    await lease.hold(FIRST_DELAY, async () => PRIMARY_DELAY,
      async () => ({ upload: ++reads * 47, download: reads * 13 }));
  });
  x.send('Start', 0, x.ticket);
  x.send('UsePrimary', 1);
  x.send('Attach', 0, '', '');
  assert.equal(x.protocol.handle(x.frame('GetSnapshot', 0)), 'stale');
  assert.equal(x.protocol.handle(x.frame('GetSnapshot', 1, x.ticket)), 'invalid');
  await x.advance(2000);
  assert.equal(reads, 0);
  const raw = x.frame('GetSnapshot', 1);
  const first = JSON.parse(x.protocol.handle(raw)).state;
  assert.equal(first.traffic, undefined);
  assert.equal(first.delayMs, PRIMARY_DELAY);
  await x.advance(1000);
  assert.equal(x.protocol.handle(raw), 'invalid');
  const next = x.send('Attach', 0, '', '');
  assert.equal(reads, 1);
  assert.deepEqual(next.traffic, { at: 2000, upload: 47, download: 13 });
  assert.equal(next.seq, first.seq + 1);
  const id = randomUUID();
  const read = (traffic, phase = 'running') => x.response(JSON.stringify({
    v: 1, id, state: { ...next, phase, seq: next.seq + 1, traffic },
  }), id, x.instance, next);
  const valid = { ...next.traffic, at: 3000 };
  for (const t of [null, [], {}, undefined, { ...valid, secret: 'unexpected' }, { ...valid, at: 1999 },
    { ...valid, at: 2999 }, { ...valid, upload: 46 }, { ...valid, download: 12 }, { ...next.traffic, download: 14 }]) {
    assert.throws(() => read(t));
  }
  for (const key of ['at', 'upload', 'download']) {
    for (const bad of [-1, '1', 4000.25, Number.MAX_SAFE_INTEGER + 1, undefined]) {
      assert.throws(() => read({ ...valid, [key]: bad }));
    }
  }
  assert.deepEqual(read(valid).traffic, valid);
  assert.deepEqual(read(next.traffic).traffic, next.traffic);
  assert.throws(() => read(valid, 'stopping'));
  const stopped = x.send('Stop', 1);
  assert(!('traffic' in stopped));
  assert.equal(stopped.delayMs, 0);
  await x.advance(0);
  const idle = x.send('GetSnapshot', 1);
  assert(!('traffic' in idle));
  assert.equal(idle.delayMs, 0);
  assert.equal(reads, 1);
  assert.throws(() => x.cleanupResult(JSON.stringify({ ...idle, traffic: valid }), stopped));
});
