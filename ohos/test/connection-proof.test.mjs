import assert from 'node:assert/strict';
import test from 'node:test';
import { sandbox } from './service-fixture.mjs';

const PORT = 45001, START = 1711111110000;
const OPEN = {
  id: 1, start: START, network: 'tcp', sourceIp: '192.0.2.1', sourcePort: PORT,
  destinationIp: '192.0.2.2', destinationPort: 18080, inboundType: 'Tun', chains: ['LOCAL-A', 'GLOBAL'], rule: 'IPCIDR',
  rulePayload: '192.0.2.2/32', ruleIndex: 0, upload: 0, download: 0, mitm: false, mitmRefused: false,
};
const open = (diff = {}) => ({ ...OPEN, ...diff });
const close = (id = 1, up = 32, down = 32, reason = 'local', endedAt = START + 10) => ({
  closed: [id], counters: [{ id, upload: up, download: down }], ended: [{ id, reason, endedAt }],
});
const delta = (diff = {}, end = close()) => ({ opened: [open(diff)], ...end });
const setup = () => {
  const x = sandbox();
  const { ConnectionProof } = x.load('extension/ConnectionProof');
  return { x, ConnectionProof, p: new ConnectionProof() };
};
function watch(run) {
  const s = { v: 'pending' };
  run.then(() => { s.v = 'ok'; }, () => { s.v = 'fail'; });
  return s;
}

test('native receipt and core evidence succeed in either order, split and allowed reasons', async () => {
  for (const [early, split, reason] of [
    [false, false, 'local'], [false, true, 'remote'], [true, false, 'finished'], [true, true, 'local'],
  ]) {
    const { x, p } = setup();
    const run = p.verify('LOCAL-A', async () => PORT);
    const end = close(1, 32, 32, reason);
    const deltas = split ? [{ opened: [open()] }, end] : [{ opened: [open()], ...end }];
    if (early) for (const item of deltas) p.accept(item);
    await x.advance(0);
    if (!early) for (const item of deltas) p.accept(item);
    await run;
    assert.equal(x.timers.size, 0);
  }
});

test('1500ms wait starts at native success and timed-out deltas throw', async () => {
  const { x, p } = setup();
  const gate = Promise.withResolvers();
  const outcome = p.verify('LOCAL-A', async () => gate.promise).then(() => 'ok', () => 'fail');
  p.accept({ opened: [open()] });
  await x.advance(5000);
  assert.equal(x.timers.size, 0);
  gate.resolve(PORT);
  await x.advance(1499);
  assert.equal(x.timers.size, 1);
  await x.advance(1);
  assert.equal(await outcome, 'fail');
  assert.throws(() => p.accept(close()));
  assert.equal(x.timers.size, 0);
});

test('close cancels waits, keeps in-flight native work and rejects waiting or closed deltas', async () => {
  const native = setup();
  const gate = Promise.withResolvers();
  const run = native.p.verify('LOCAL-A', async () => gate.promise);
  native.p.close();
  const state = await Promise.race([run.then(() => 'ok', () => 'fail'), native.x.advance(5000).then(() => 'pending')]);
  assert.deepEqual([state, native.x.timers.size], ['pending', 0]);
  gate.resolve(PORT);
  await assert.rejects(run);
  const waiting = setup();
  const waitRun = waiting.p.verify('LOCAL-A', async () => PORT);
  await waiting.x.advance(0);
  waiting.p.accept({ opened: [open()] });
  assert.equal(waiting.x.timers.size, 1);
  waiting.p.close();
  await assert.rejects(waitRun);
  assert.equal(waiting.x.timers.size, 0);
  assert.throws(() => waiting.p.accept(delta()));
});

test('invalid deltas throw synchronously and outer close rejects a waiting verify', async () => {
  const routes = [
    ...[0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1].map(id => ({ id })),
    ...[0, -1, 1.5, 65536, '45001'].map(sourcePort => ({ sourcePort })),
    ...[-1, 1.5, 33].flatMap(value => [{ upload: value }, { download: value }]),
    { network: 'udp' }, { sourceIp: '192.0.2.9' }, { destinationIp: '192.0.2.9' }, { destinationPort: 18081 }, { inboundType: 'socks5' },
    { chains: ['LOCAL-A'] }, { chains: ['LOCAL-B', 'GLOBAL'] }, { chains: ['GLOBAL', 'LOCAL-A'] },
    { chains: ['LOCAL-A', 'DIRECT'] }, { chains: ['LOCAL-A', 'GLOBAL', 'DIRECT'] }, { rule: 'MATCH' }, { rulePayload: '192.0.2.3/32' }, { ruleIndex: 1 },
    { mitm: true }, { mitmRefused: true }, { start: 1.5 }, { failure: { kind: 'timeout', message: '' } },
  ];
  const closes = [
    { ...close(), ended: [{ ...close().ended[0], message: 'failed' }] },
    { ...close(), ended: close(2).ended }, { ...close(), counters: close(2).counters },
    close(2), close(1, 0, 0), close(1, 31, 32), close(1, 32, 31), close(1, 33, 33), close(1, 32, 32, 'timeout'), close(1, 32, 32, 'reset'),
    close(1, 32, 32, 'core'), close(1, 32, 32, 'error'), close(1, 32, 32, 'failed'), close(1, 32, 32, 'other'),
    close(1, 32, 32, 'local', START - 1), close(1, 32, 32, 'local', START + 10.5),
  ];
  const bads = [
    undefined, null, 1, 'x', {}, [], [delta()], { opened: {} }, { opened: [null] }, { opened: [open(), open({ id: 2 })] },
    { closed: 1 }, { closed: [1] }, { closed: [1], counters: close().counters }, { closed: [1], ended: close().ended },
    { closed: [1], counters: close().counters, ended: [] }, { closed: ['1'], counters: close().counters, ended: close().ended },
    { ...delta(), extra: true }, ...routes.map(diff => delta(diff)), ...closes.map(item => ({ opened: [open()], ...item })),
  ];
  for (const bad of bads) {
    const { x, p } = setup();
    const gate = Promise.withResolvers();
    const run = p.verify('LOCAL-A', async () => gate.promise);
    assert.throws(() => p.accept(bad));
    p.close();
    gate.resolve(PORT);
    await assert.rejects(run);
    assert.equal(x.timers.size, 0);
  }
  const idle = setup().p;
  assert.throws(() => idle.accept(delta()));
});

test('duplicate opens and closes abort even when the native receipt is late', async () => {
  for (const first of [{ opened: [open()] }, delta()]) {
    const { p } = setup();
    const gate = Promise.withResolvers();
    const run = p.verify('LOCAL-A', () => gate.promise);
    p.accept(first);
    assert.throws(() => p.accept(first.closed ? close() : first));
    p.close();
    gate.resolve(PORT);
    await assert.rejects(run);
  }
});

test('native failures, invalid ports and mismatched source ports reject', async () => {
  for (const native of [
    () => { throw new Error(); }, async () => { throw new Error(); }, async () => 1.5, async () => '45001',
    async () => NaN, async () => -1, async () => 0, async () => 65536, async () => undefined,
  ]) {
    const { x, p } = setup();
    await assert.rejects(p.verify('LOCAL-A', native));
    assert.equal(x.timers.size, 0);
  }
  const { x, p } = setup();
  const run = p.verify('LOCAL-A', async () => PORT);
  await x.advance(0);
  assert.doesNotThrow(() => p.accept(delta({ sourcePort: 45002 })));
  await assert.rejects(run);
  assert.equal(x.timers.size, 0);
});

test('proofs isolate concurrent evidence and reuse requires increasing ids', async () => {
  const { x, ConnectionProof } = setup();
  const a = new ConnectionProof();
  const b = new ConnectionProof();
  const sa = watch(a.verify('LOCAL-A', async () => PORT));
  const sb = watch(b.verify('LOCAL-B', async () => 45002));
  a.accept({ opened: [open()] });
  b.accept({ opened: [open({ id: 2, sourcePort: 45002, chains: ['LOCAL-B', 'GLOBAL'] })], ...close(2) });
  await x.advance(0);
  assert.deepEqual([sa.v, sb.v], ['pending', 'ok']);
  a.accept(close(1));
  await x.advance(0);
  assert.deepEqual([sa.v, sb.v], ['ok', 'ok']);
  const reuse = new ConnectionProof();
  const r1 = reuse.verify('LOCAL-A', async () => PORT);
  reuse.accept(delta());
  await r1;
  assert.throws(() => reuse.accept(delta()));
  const r2 = reuse.verify('LOCAL-A', async () => PORT);
  reuse.accept(delta({ id: 2 }, close(2)));
  await r2;
  const r3 = reuse.verify('LOCAL-A', async () => PORT);
  assert.throws(() => reuse.accept(delta()));
  reuse.close();
  await assert.rejects(r3);
  const gate = Promise.withResolvers();
  const busy = new ConnectionProof();
  const b1 = busy.verify('LOCAL-A', async () => gate.promise);
  await assert.rejects(busy.verify('LOCAL-A', async () => PORT));
  busy.close();
  gate.resolve(PORT);
  await assert.rejects(b1);
  assert.equal(x.timers.size, 0);
});