import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { sandbox } from './service-fixture.mjs';

function setup() {
  const instance = randomUUID(), ticket = randomUUID();
  const x = sandbox();
  const api = x.load('service/ControlProtocol');
  const coordinator = new x.TunnelCoordinator(instance, async lease => {
    lease.attaching();
    await lease.hold(async () => {});
  }, x.now);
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
  assert.equal(JSON.parse(protocol.handle(start)).state.phase, 'running');
  assert.equal(protocol.handle(start), 'invalid');
  assert.equal(protocol.handle(frame('Start', 1, ticket)), 'stale');
  assert.equal(protocol.handle(frame('Stop', 0)), 'stale');
  assert.equal(send('GetSnapshot', 1).checks, 1);
  assert.equal(send('Stop', 1).phase, 'stopping');
  await x.advance(0);
  assert.equal(send('GetSnapshot', 1).phase, 'idle');
  assert.equal(protocol.handle(frame('Start', 1, ticket)), 'stale');
  assert.equal(x.timers.size, 0);
});

test('malformed or noncanonical messages never reach the coordinator', () => {
  const { protocol, frame, ticket, coordinator } = setup();
  const start = frame('Start', 0, ticket);
  for (const raw of ['', 'invalid', 'null', '{}', ' '.repeat(1025), start + ' ', start.replace('"v":1', '"v":2'),
    start.replace('"v":1', '"v":0,"v":1'), start.replace('{', '{"path":"/files",'),
    frame('Attach'), frame('Stop', 0, ticket), frame('config.apply'), frame('GetSnapshot', 0, ticket)]) {
    assert.equal(protocol.handle(raw), 'invalid');
  }
  assert.equal(coordinator.snapshot().seq, 0);
  assert.equal(JSON.parse(protocol.handle(frame('Stop'))).state.phase, 'idle');
  assert.equal(protocol.handle(start), 'stale');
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

test('snapshots reject unknown fields, cross-instance replies and regressing or conflicting state', async () => {
  const x = setup();
  const id = randomUUID();
  x.send('Start', 0, x.ticket);
  await x.advance(5000);
  const previous = x.send('GetSnapshot', 1);
  const read = data => x.response(JSON.stringify(data), id, x.instance, previous);
  const original = { v: 1, id, state: previous };
  assert.deepEqual(read(original), previous);
  for (const diff of [{ instance: randomUUID() }, { generation: 0 }, { generation: 2 }, { seq: previous.seq - 1 },
    { checks: previous.checks - 1, seq: previous.seq + 1 }, { checks: 0 }, { phase: 'idle' }, { phase: 'fake' },
    { phase: 'cleanupUnknown' }, { scope: 'global' }, { revision: 'local-v1' }, { revision: 'other' }, { extra: 1 }, { errorCode: 'check' }]) {
    assert.throws(() => read({ ...original, state: { ...previous, ...diff } }));
  }
  for (const diff of [{ id: randomUUID() }, { v: 0 }, { extra: true }]) assert.throws(() => read({ ...original, ...diff }));
});

test('a cleanup result cannot replace the checks or fault observed at Stop', async () => {
  const x = setup();
  x.send('Start', 0, x.ticket);
  const stopping = x.send('Stop', 1);
  await x.advance(0);
  const idle = x.coordinator.snapshot();
  const read = diff => x.cleanupResult(JSON.stringify({ ...idle, ...diff }), stopping);
  assert.deepEqual(read({}), idle);
  for (const diff of [{ checks: stopping.checks + 1 }, { errorCode: 'check' }, { seq: stopping.seq }, { ticket: x.ticket }]) {
    assert.throws(() => read(diff));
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
