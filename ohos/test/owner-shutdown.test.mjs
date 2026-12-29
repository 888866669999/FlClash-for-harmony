import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setImmediate as flush } from 'node:timers/promises';
import test from 'node:test';
import { sandbox } from './service-fixture.mjs';

function harness(options = {}) {
  const instance = randomUUID(), ticket = randomUUID();
  const gate = Promise.withResolvers();
  const calls = [], receipts = [], queue = [];
  let broken = false;
  const socket = {
    markPending() { calls.push('pending'); return true; },
    read() {
      if (broken) throw new Error('unreadable endpoint');
      return queue.shift() ?? '';
    },
    reply() {},
    confirmCleanup(raw) {
      calls.push('confirm');
      if (options.failReceipt) throw new Error('write failed');
      receipts.push(JSON.parse(raw));
      return true;
    },
    close() { calls.push('close'); },
  };
  const x = sandbox({
    'libflclash_bridge.so': { default: { listenControl: () => socket } },
    '@kit.BasicServicesKit': { systemDateTime: { TimeType: { STARTUP: 0 }, getUptime: () => x.now() } },
    '@kit.PerformanceAnalysisKit': { hilog: { info() {}, warn() {} } },
  });
  x.modules['../service/TunnelCoordinator'] = x.modules['./TunnelCoordinator'];
  x.modules['../service/TunnelSnapshot'] = x.types;
  const api = x.load('service/ControlProtocol', '../service/ControlProtocol');
  const { LocalService } = x.load('extension/LocalService');
  const done = () => { calls.push('done'); service.close(); };
  const service = new LocalService('/app/files', instance, ticket, done, async lease => {
    calls.push('start');
    lease.onStop(() => {
      calls.push('cancel');
      options.cancel?.(service);
    });
    if (!options.preparing) {
      lease.attaching();
      await lease.hold(1, async () => 1);
    }
    await gate.promise;
    if (options.uncertain) lease.uncertain();
    calls.push('released');
  });
  return { ...x, service, calls, receipts, gate, failRead() { broken = true; },
    async start() {
      queue.push(api.request(randomUUID(), 'Start', instance, 0, ticket));
      await x.advance(50);
    },
  };
}

for (const preparing of [true, false]) {
  test('external destruction waits for release and persists exactly one receipt: ' + (preparing ? 'starting' : 'running'), async () => {
    const x = harness({ preparing });
    await x.start();
    const first = x.service.close();
    assert.equal(x.service.close(), first);
    assert.deepEqual(x.calls, ['pending', 'start', 'cancel']);
    await x.advance(4999);
    assert.deepEqual(x.receipts, []);
    assert(!x.calls.includes('close'));
    x.gate.resolve();
    assert.equal(await first, true);
    assert.equal(await x.service.close(), true);
    assert.deepEqual(x.calls, ['pending', 'start', 'cancel', 'released', 'confirm', 'close']);
    assert.equal(x.receipts.length, 1);
    assert.deepEqual([x.receipts[0].phase, x.receipts[0].generation, x.receipts[0].checks], ['idle', 1, preparing ? 0 : 1]);
    assert.equal(x.timers.size, 0);
  });
}

test('synchronous cancellation reentry shares the pending receipt and socket release', async () => {
  let nested;
  const x = harness({ cancel(service) { nested = service.close(); } });
  await x.start();
  const closing = x.service.close();
  assert.equal(nested, closing);
  x.gate.resolve();
  assert.equal(await closing, true);
  assert.deepEqual(x.calls, ['pending', 'start', 'cancel', 'released', 'confirm', 'close']);
});

test('a frozen engine never confirms cleanup or revives after the five-second boundary', async () => {
  const x = harness();
  await x.start();
  const closing = x.service.close();
  await x.advance(5000);
  assert.equal(await closing, false);
  assert.deepEqual(x.calls, ['pending', 'start', 'cancel', 'close']);
  x.gate.resolve();
  await x.advance(20000);
  assert.deepEqual(x.calls.slice(-2), ['close', 'released']);
  assert.deepEqual(x.receipts, []);
  assert.equal(x.timers.size, 0);
});

test('a broken control stream initiates a single bounded shutdown instead of polling forever', async () => {
  const x = harness();
  await x.start();
  x.failRead();
  await x.advance(50);
  assert.deepEqual(x.calls, ['pending', 'start', 'done', 'cancel']);
  x.gate.resolve();
  await x.advance(10000);
  assert.equal(await x.service.close(), true);
  assert.deepEqual(x.calls.slice(4), ['released', 'confirm', 'close']);
  assert.equal(x.timers.size, 0);
});

for (const fault of ['failReceipt', 'uncertain']) {
  test('an incomplete shutdown remains unconfirmed: ' + fault, async () => {
    const x = harness({ [fault]: true });
    await x.start();
    const closing = x.service.close();
    x.gate.resolve();
    assert.equal(await closing, false);
    assert.deepEqual(x.receipts, []);
    assert.equal(x.calls.filter(call => call === 'close').length, 1);
    assert.equal(x.timers.size, 0);
  });
}

test('an unclaimed endpoint expires without forging a generation-one receipt', async () => {
  const x = harness();
  await x.advance(10000);
  assert.equal(await x.service.close(), false);
  assert.deepEqual(x.calls, ['done', 'close']);
  assert.equal(x.timers.size, 0);
});

test('terminal shutdown supersedes a queued restart and cannot be reopened by a late intent', async () => {
  const x = sandbox();
  const gate = Promise.withResolvers();
  let starts = 0;
  const coordinator = new x.TunnelCoordinator(randomUUID(), async lease => {
    starts++;
    lease.attaching();
    await lease.hold(1, async () => 1);
    await gate.promise;
  }, x.now);
  coordinator.start();
  coordinator.stop();
  coordinator.start();
  const ending = coordinator.shutdown();
  assert.equal(ending, coordinator.shutdown());
  coordinator.start();
  gate.resolve();
  await ending;
  coordinator.start();
  await flush();
  assert.equal(starts, 1);
  assert.equal(coordinator.snapshot().phase, 'idle');
  assert.equal(x.timers.size, 0);
});
