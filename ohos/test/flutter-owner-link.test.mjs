import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { compile } from './ets.mjs';
import { sandbox } from './service-fixture.mjs';

const load = compile(new URL('../flutter/vpn/OwnerLink.ets', import.meta.url));
const MAX_FRAME_BYTES = 4 * 1024 * 1024;

function endpoint() {
  const read = Promise.withResolvers();
  return {
    read, sent: [], closes: 0,
    close() { ++this.closes; },
    receive() { return read.promise; },
    send(raw) { this.sent.push(raw); return true; },
  };
}

async function running(t) {
  const x = sandbox();
  const instance = randomUUID();
  const state = {
    instance, generation: 1, seq: 3, phase: 'running', checks: 1, revision: x.types.LOCAL_REVISION,
    scope: 'app-local', errorCode: 'none', delayMs: 5, mode: 'auto', alternate: false, checking: false,
  };
  const pending = [];
  const native = {
    async exchangeControl(dir, raw) {
      const { id, op } = JSON.parse(raw);
      if (op === 'Stop') Object.assign(state, { phase: 'stopping', seq: state.seq + 1, delayMs: 0 });
      return JSON.stringify({ v: 1, id, state });
    },
    requestObservation(dir, raw, expected) {
      assert.equal(dir, 'fixture');
      assert.deepEqual(JSON.parse(raw), { v: 1, id: expected, op: 'Observe', instance, generation: 1, ticket: '' });
      const next = Promise.withResolvers();
      pending.push(next);
      return next.promise;
    },
  };
  const modules = {
    '@kit.ArkTS': { util: { generateRandomUUID: () => randomUUID() } },
    'libflclash_client.so': { default: native },
    '../service/TunnelSnapshot': x.types,
    '../service/ControlProtocol': x.load('service/ControlProtocol'),
  };
  const owner = {};
  load(owner, key => modules[key]);
  const link = new owner.OwnerLink('fixture', instance);
  t.after(() => link.dispose());
  await link.attach();
  async function open() {
    const port = endpoint();
    const observing = link.observe();
    pending.shift()?.resolve(port);
    await observing;
    return port;
  }
  return { link, state, native, pending, open };
}

test('pending observation survives a refresh of the same running owner', async t => {
  const { link, state, pending } = await running(t);
  const observing = link.observe();
  await assert.rejects(link.observe());
  await link.refresh();
  state.checks++;
  state.seq++;
  await link.refresh();
  const port = endpoint();
  pending.shift().resolve(port);
  await observing;
  link.send('new');
  assert.deepEqual(port.sent, ['new']);
  assert.equal(port.closes, 0);
});

for (const failure of ['EOF', 'read rejection', 'write rejection', 'write exception']) {
  test(failure + ' permits resubscribing without detaching the control link', async t => {
    const { link, open } = await running(t);
    const old = await open();
    const first = link.receive();
    await assert.rejects(link.receive());
    if (failure === 'EOF') old.read.resolve();
    if (failure === 'read rejection') old.read.reject(new Error('read failed'));
    const write = failure.startsWith('write');
    if (write) {
      old.send = () => {
        if (failure === 'write exception') throw new Error('write failed');
        return false;
      };
      assert.throws(() => link.send('frame'));
    } else {
      await assert.rejects(first);
    }
    assert.equal(old.closes, 1);
    const port = await open();
    const current = link.receive();
    if (write) {
      old.read.resolve(Uint8Array.of(1));
      await assert.rejects(first);
      await assert.rejects(link.receive());
    }
    const fresh = Uint8Array.of(2);
    port.read.resolve(fresh);
    assert.equal(await current, fresh);
    assert.equal(port.closes, 0);
    assert.equal(link.state().phase, 'running');
  });
}

test('a late frame from a replaced observation cannot close the new one', async t => {
  const { link, open } = await running(t);
  const old = await open();
  const first = link.receive();
  old.send = () => false;
  assert.throws(() => link.send('frame'));
  const port = await open();
  const current = link.receive();
  old.read.resolve(Uint8Array.of(1, 2));
  await assert.rejects(first, /Owner read failed/);
  assert.equal(old.closes, 1);
  assert.equal(port.closes, 0);
  const fresh = Uint8Array.of(3, 4);
  port.read.resolve(fresh);
  assert.equal(await current, fresh);
  assert.equal(port.closes, 0);
});

for (const [name, make] of [
  ['zero length', () => new Uint8Array(0)],
  ['offset subview', () => new Uint8Array(new ArrayBuffer(4), 1, 2)],
  ['short subview', () => new Uint8Array(new ArrayBuffer(4), 0, 2)],
  ['other view', () => new Uint16Array(1)],
  ['over limit', () => new Uint8Array(MAX_FRAME_BYTES + 1)],
]) {
  test(name + ' closes the observation like EOF', async t => {
    const { link, open } = await running(t);
    const old = await open();
    const reading = link.receive();
    old.read.resolve(make());
    await assert.rejects(reading, /Owner read failed/);
    assert.equal(old.closes, 1);
    assert.equal(link.state().phase, 'running');
    const port = await open();
    const current = link.receive();
    const fresh = Uint8Array.of(5, 6);
    port.read.resolve(fresh);
    assert.equal(await current, fresh);
    assert.equal(port.closes, 0);
  });
}

for (const size of [1, 64 * 1024 + 1, MAX_FRAME_BYTES]) {
  test(size + '-byte full Uint8Array is delivered', async t => {
    const { link, open } = await running(t);
    const port = await open();
    const reading = link.receive();
    const frame = new Uint8Array(size);
    frame[0] = 0x5a;
    frame[frame.length - 1] = 0xa5;
    port.read.resolve(frame);
    const received = await reading;
    assert.equal(received, frame);
    assert.equal(received.byteOffset, 0);
    assert.equal(received.byteLength, received.buffer.byteLength);
    assert.equal(port.closes, 0);
    assert.equal(link.state().phase, 'running');
  });
}

test('stop fences new observations and reads through an unconfirmed reply', async t => {
  const { link, native, pending, open } = await running(t);
  const port = await open();
  const response = Promise.withResolvers();
  let calls = 0;
  native.exchangeControl = () => { ++calls; return response.promise; };
  const stopping = link.stop();
  const opening = link.observe();
  const count = pending.length;
  pending.shift()?.resolve(endpoint());
  response.resolve('');
  const [stopped, observed] = await Promise.allSettled([stopping, opening]);
  assert.equal(stopped.status, 'rejected');
  assert.equal(count, 0);
  assert.equal(observed.status, 'rejected');
  assert.equal(port.closes, 1);
  await assert.rejects(link.receive());
  await assert.rejects(link.refresh());
  await assert.rejects(link.observe());
  await assert.rejects(link.stop());
  assert.equal(calls, 1);
});

test('ending a pending or active observation preserves control and fences late reads', async t => {
  const { link, pending, open } = await running(t);
  const first = link.observe();
  const old = endpoint();
  const late = pending.shift();
  link.endObservation();
  const second = await open();
  late.resolve(old);
  await assert.rejects(first);
  assert.equal(old.closes, 1);
  const reading = link.receive();
  link.endObservation();
  link.endObservation();
  assert.equal(second.closes, 1);
  const third = await open();
  const current = link.receive();
  second.read.resolve(Uint8Array.of(1));
  await assert.rejects(reading);
  third.read.resolve(Uint8Array.of(2));
  assert.deepEqual(await current, Uint8Array.of(2));
  assert.equal(third.closes, 0);
  assert.equal((await link.refresh()).phase, 'running');
});

for (const end of ['dispose', 'stop', 'terminal snapshot']) {
  test(end + ' discards a late descriptor exactly once', async t => {
    const { link, state, pending } = await running(t);
    const opening = link.observe();
    const port = endpoint();
    if (end === 'dispose') link.dispose();
    if (end === 'stop') await link.stop();
    if (end === 'terminal snapshot') {
      Object.assign(state, { phase: 'stopping', seq: state.seq + 1, delayMs: 0 });
      await link.refresh();
    }
    pending.shift().resolve(port);
    await assert.rejects(opening);
    link.dispose();
    assert.equal(port.closes, 1);
  });
}

test('a late snapshot cannot invalidate the stop receipt', async t => {
  const { link, native, open } = await running(t);
  const port = await open();
  const exchange = native.exchangeControl;
  const snapshot = Promise.withResolvers();
  const stop = Promise.withResolvers();
  native.exchangeControl = async (directory, raw) => {
    const result = await exchange(directory, raw);
    await (JSON.parse(raw).op === 'Stop' ? stop : snapshot).promise;
    return result;
  };
  const refreshing = link.refresh();
  const stopping = link.stop();
  snapshot.resolve();
  const refreshed = await Promise.allSettled([refreshing]);
  stop.resolve();
  assert.equal((await stopping).phase, 'stopping');
  assert.equal(refreshed[0].status, 'rejected');
  assert.equal(port.closes, 1);
});
