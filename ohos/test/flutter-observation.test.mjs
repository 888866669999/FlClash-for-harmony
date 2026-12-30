import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { compile } from './ets.mjs';
import { sandbox } from './service-fixture.mjs';

const loadObservation = compile(new URL('../flutter/vpn/CoreObservation.ets', import.meta.url));
const rpc = (id, method, params) => JSON.stringify({ jsonrpc: '2.0', id, method, params });
const result = (id, value) => JSON.stringify({ jsonrpc: '2.0', id, result: value });
const credit = (sub, n) => rpc(undefined, '$/credit', { sub, n });
const cancel = id => rpc(undefined, '$/cancel', { id });
const encoder = new TextEncoder();
const bytes = raw => encoder.encode(raw);
const emptyFrame = new Uint8Array();
const client = { protocol: { min: 1, max: 1 }, client: { name: 'flclash', version: '' } };
const hello = (id = 1) => rpc(id, 'core.hello', client);
const engine = { state: 'running', faults: [] };
const traffic = seq => ({ up: 10, down: 20, totalUp: 100 + seq * 10, totalDown: 200 + seq * 20 });
const event = seq => rpc(undefined, '$/event', { sub: 35, seq, data: [traffic(seq)], dropped: 0 });

function endpoint() {
  return {
    sent: [], closes: 0, writable: true,
    close() { this.closes++; },
  };
}

function observationPort() {
  const queue = [];
  let pending;
  return {
    ...endpoint(),
    send(frame) {
      assert(frame instanceof Uint8Array, 'ObservationPort.send requires Uint8Array');
      this.sent.push(frame);
      return this.writable && this.closes === 0;
    },
    receive() {
      if (this.closes || pending) throw new Error('Unavailable read');
      if (queue.length) return Promise.resolve(queue.shift());
      pending = Promise.withResolvers();
      return pending.promise;
    },
    write(...frames) {
      for (const frame of frames) assert.equal(typeof frame, 'string', 'ObservationPort.receive requires string');
      if (pending) {
        pending.resolve(frames.shift());
        pending = undefined;
      }
      queue.push(...frames);
    },
    fail() {
      pending.reject(new Error('Read failed'));
      pending = undefined;
    },
    close() {
      this.closes++;
      if (!this.delayRead) pending?.resolve('');
    },
  };
}

function owner(t, { enabled = true, ready } = {}) {
  const instance = randomUUID(), ticket = randomUUID();
  const commands = [], replies = [], ports = [], streams = [];
  let starts = 0, samples = 0, exits = 0;
  const socket = {
    read: () => commands.shift() ?? '',
    reply(raw) { replies.push(raw); return true; },
    replyObservation(id) {
      const port = observationPort();
      ports.push(port);
      replies.push({ id, port });
      return port;
    },
    markPending: () => true,
    confirmCleanup: () => true,
    close() {},
  };
  const bridge = {
    listenControl: () => socket,
    openObservationStream(deliver) {
      const stream = {
        ...endpoint(),
        send(raw) {
          assert.equal(typeof raw, 'string', 'ServiceStream.send requires string');
          this.sent.push(raw);
          return this.writable && this.closes === 0;
        },
        deliver,
      };
      streams.push(stream);
      return stream;
    },
  };
  const x = sandbox({
    'libflclash_bridge.so': { default: bridge },
    '@kit.BasicServicesKit': { systemDateTime: { TimeType: { STARTUP: 0 }, getUptime: () => x.now() } },
    '@kit.PerformanceAnalysisKit': { hilog: { info() {}, warn() {} } },
  });
  x.modules['../service/TunnelSnapshot'] = x.types;
  x.modules['../service/TunnelCoordinator'] = x.modules['./TunnelCoordinator'];
  const api = x.load('service/ControlProtocol', '../service/ControlProtocol');
  const { LocalService } = x.load('extension/LocalService');
  const observation = {};
  loadObservation(observation, key => x.modules[key]);
  const service = new LocalService('fixture', instance, ticket, () => exits++, async lease => {
    starts++;
    lease.attaching();
    if (ready) await ready.promise;
    await lease.hold(12, async () => 13, async () => ({ upload: ++samples, download: 0 }));
  }, false, enabled ? new observation.CoreObservation() : undefined);
  t.after(async () => {
    ready?.resolve();
    assert.equal(await service.close(), true);
    assert.equal(x.timers.size, 0);
  });

  async function exchange(raw) {
    commands.push(raw);
    await x.advance(50);
    assert.equal(exits, 0);
    assert.equal(replies.length, 1, 'one control reply or one observation port, never both');
    return replies.shift();
  }
  async function state(op = 'Attach', previous) {
    const id = randomUUID();
    const raw = api.request(id, op, op === 'Attach' ? '' : instance, op === 'Stop' ? 1 : 0,
      op === 'Start' ? ticket : '');
    const snapshot = api.response(await exchange(raw), id, instance, previous);
    assert.equal(starts, 1);
    assert.equal(samples, 0);
    return snapshot;
  }
  async function start() {
    const snapshot = await state('Start');
    assert.deepEqual([snapshot.phase, snapshot.generation, snapshot.checks], ['running', 1, 1]);
    return snapshot;
  }
  function request({ id = randomUUID(), key = instance, generation = 1, permit = '' } = {}) {
    return api.request(id, 'Observe', key, generation, permit);
  }
  async function observe() {
    const id = randomUUID(), index = ports.length;
    const reply = await exchange(request({ id }));
    assert.equal(reply.id, id);
    assert.equal(ports.length, index + 1);
    assert.equal(streams.length, index + 1);
    assert.equal(reply.port, ports[index]);
    return { id, port: reply.port, stream: streams[index] };
  }
  return { instance, ticket, ports, streams, exchange, request, state, start, observe, advance: x.advance };
}

function closed({ port, stream }, count = 1) {
  assert.deepEqual([port.closes, stream.closes], [count, count]);
}

async function connected(x, id = 1) {
  const pair = await x.observe();
  pair.port.write(hello(id));
  await x.advance(0);
  assert.deepEqual(pair.stream.sent, [hello(id)]);
  closed(pair, 0);
  return pair;
}

test('Observe is unavailable by default even for a healthy running owner', async t => {
  const x = owner(t, { enabled: false });
  const before = await x.start();
  assert.equal(await x.exchange(x.request()), 'stale');
  assert.deepEqual([x.ports.length, x.streams.length], [0, 0]);
  assert.deepEqual(await x.state(), before);
});

test('only a checked, running owner grants a port; Stop closes it and rejects further observation', async t => {
  const ready = Promise.withResolvers();
  const x = owner(t, { ready });
  assert.equal(await x.exchange(x.request({ generation: 0 })), 'stale');
  assert.equal((await x.state('Start')).phase, 'attaching');
  assert.equal(await x.exchange(x.request()), 'stale');
  assert.equal(x.ports.length, 0);
  ready.resolve();
  assert.equal((await x.state()).checks, 1);
  const pair = await connected(x);
  assert.equal((await x.state('Stop')).phase, 'stopping');
  closed(pair);
  pair.stream.deliver(bytes(event(1)));
  assert.deepEqual(pair.port.sent, []);
  assert.equal(await x.exchange(x.request()), 'stale');
  assert.equal((await x.state()).phase, 'idle');
  assert.equal(x.ports.length, 1);
  closed(pair);
});

test('Observe requires the same instance and generation, an empty ticket and a fresh request id', async t => {
  const x = owner(t);
  const before = await x.start();
  const pair = await connected(x);
  for (const options of [{ key: randomUUID() }, { generation: 0 }, { generation: 2 }]) {
    assert.equal(await x.exchange(x.request(options)), 'stale');
  }
  for (const raw of [x.request({ permit: x.ticket }), x.request({ id: pair.id }),
    JSON.stringify({ v: 1, id: randomUUID(), op: 'Observe', instance: x.instance, generation: 1 })]) {
    assert.equal(await x.exchange(raw), 'invalid');
  }
  assert.deepEqual([x.ports.length, x.streams.length], [1, 1]);
  pair.port.write(rpc(2, 'config.general'));
  await x.advance(0);
  assert.deepEqual(pair.stream.sent, [hello(), rpc(2, 'config.general')]);
  closed(pair, 0);
  assert.deepEqual(await x.state(), before);
});

test('CoreClient hello, six outstanding owner calls, out-of-order replies, credits and cancellations', async t => {
  const x = owner(t);
  const before = await x.start();
  const pair = await connected(x);
  const { port, stream } = pair;
  // Wire order matters for CoreClient requests and the encoded proxy.watch snapshot.
  const calls = [
    rpc(2, 'engine.state', { credit: 0 }),
    rpc(3, 'config.general'),
    rpc(4, 'core.stats', { view: 'detail' }),
    rpc(5, 'traffic.watch', { intervalMs: 250, onlyProxy: false, credit: 0, maxBatchMs: 0 }),
    rpc(6, 'proxy.watch', { credit: 0 }),
    rpc(7, 'connection.watch', { credit: 0 }),
  ];
  const welcome = result(1, {
    protocol: 1, server: { implementation: 'fixture', version: '1', build: 'test' },
    platform: { os: 'ohos', privileged: false, capabilities: ['tun.inherited', 'host.protect'] },
    limits: { maxMessage: 65536, maxBatchBytes: 50000 }, features: {}, engine,
    methods: calls.map(raw => JSON.parse(raw).method),
  });
  stream.deliver(bytes(welcome));
  assert.deepEqual(port.sent, [bytes(welcome)]);
  port.write(...calls);
  await x.advance(0);
  assert.deepEqual(stream.sent, [hello(), ...calls]);
  const answers = [
    result(7, { sub: 37, snapshot: { connections: [] } }),
    result(4, { rss: 4096, tun: { rxPackets: 1 } }),
    result(6, { sub: 36, snapshot: { order: [], groups: [], nodes: [] } }),
    result(2, { sub: 32, snapshot: engine }),
    result(5, { sub: 35, snapshot: traffic(0) }),
    result(3, { seq: 1, mode: 'rule', allowLan: false, mixedPort: 0, selections: {}, logLevel: 'info',
      ipv6: false, tcpConcurrent: false, findProcessMode: 'off', fellBack: false }),
  ];
  answers.forEach(raw => stream.deliver(bytes(raw)));
  assert.deepEqual(port.sent, [bytes(welcome), ...answers.map(bytes)]);
  const initial = [credit(37, 4), cancel(7), credit(36, 4), cancel(6), credit(32, 4), cancel(2), credit(35, 4)];
  port.write(...initial);
  await x.advance(0);
  assert.deepEqual(stream.sent, [hello(), ...calls, ...initial]);
  const events = [1, 2, 3, 4, 5].map(event);
  for (const [i, raw] of events.entries()) {
    stream.deliver(bytes(raw));
    if (i % 2 === 1) port.write(credit(35, 2));
    await x.advance(0);
  }
  port.write(cancel(5), rpc(8, 'core.capabilities'));
  await x.advance(0);
  assert.deepEqual(port.sent, [bytes(welcome), ...answers.map(bytes), ...events.map(bytes)]);
  assert.deepEqual(stream.sent, [hello(), ...calls, ...initial, credit(35, 2), credit(35, 2),
    cancel(5), rpc(8, 'core.capabilities')]);
  closed(pair, 0);
  assert.deepEqual(await x.state(), before);
});

test('dns.watch opens with only a zero-credit request', async t => {
  const x = owner(t);
  const before = await x.start();
  const pair = await connected(x);
  const open = rpc(2, 'dns.watch', { credit: 0 });
  pair.port.write(open);
  await x.advance(0);
  assert.deepEqual(pair.stream.sent, [hello(), open]);
  const opened = result(2, { sub: 38, snapshot: {} });
  pair.stream.deliver(bytes(opened));
  assert.deepEqual(pair.port.sent, [bytes(opened)]);
  closed(pair, 0);
  assert.deepEqual(await x.state(), before);
});

test('accepts exact read-only watch parameters and legacy connection credit', async t => {
  const x = owner(t);
  const before = await x.start();
  const pair = await connected(x);
  const frames = [
    rpc(2, 'connection.watch', { counters: false, credit: 0, maxBatchMs: 250 }),
    rpc(3, 'connection.watch', { credit: 0, maxBatchMs: 250 }),
    rpc(4, 'events.watch', { delays: true, state: true, credit: 0 }),
    rpc(5, 'log.watch', { level: 'debug', credit: 0 }),
    rpc(6, 'connection.watch', { credit: 0 }),
    rpc(7, 'provider.list'),
    rpc(8, 'traffic.watch', { intervalMs: 1000, onlyProxy: false, credit: 0, maxBatchMs: 0 }),
  ];
  pair.port.write(...frames);
  await x.advance(0);
  assert.deepEqual(pair.stream.sent, [hello(), ...frames]);
  closed(pair, 0);
  assert.deepEqual(await x.state(), before);
});

for (const [name, method, cases] of [
  ['connection.watch counters:false', 'connection.watch', [
    { counters: true, credit: 0, maxBatchMs: 250 },
    { counters: false, credit: 1, maxBatchMs: 250 },
    { counters: false, credit: '0', maxBatchMs: 250 },
    { counters: false, credit: 0, maxBatchMs: 0 },
    { counters: false, maxBatchMs: 250 },
    { counters: false, credit: 0 },
    { credit: 0, counters: false, maxBatchMs: 250 },
    { counters: false, maxBatchMs: 250, credit: 0 },
  ]],
  ['connection.watch counters omitted', 'connection.watch', [
    { credit: 1, maxBatchMs: 250 },
    { credit: 0, maxBatchMs: 0 },
    { credit: 0, maxBatchMs: 250, counters: true },
    { credit: 0, maxBatchMs: 250, extra: true },
    { maxBatchMs: 250 },
    { maxBatchMs: 250, credit: 0 },
    undefined,
  ]],
  ['events.watch', 'events.watch', [
    { delays: false, state: true, credit: 0 },
    { delays: true, state: false, credit: 0 },
    { delays: true, state: true, credit: 1 },
    { delays: 'true', state: true, credit: 0 },
    { delays: true, state: true },
    { delays: true, credit: 0 },
    { state: true, credit: 0 },
    { delays: true, state: true, credit: 0, extra: true },
    { state: true, delays: true, credit: 0 },
    { delays: true, credit: 0, state: true },
  ]],
  ['log.watch', 'log.watch', [
    { level: 'info', credit: 0 },
    { level: 'Debug', credit: 0 },
    { level: 'debug', credit: 1 },
    { level: 0, credit: 0 },
    { level: 'debug' },
    { credit: 0 },
    { level: 'debug', credit: 0, extra: true },
    { credit: 0, level: 'debug' },
    undefined,
  ]],
]) {
  test('rejects wrong, omitted or reordered ' + name + ' parameters', async t => {
    const x = owner(t);
    const before = await x.start();
    for (const params of cases) {
      const pair = await connected(x);
      pair.port.write(rpc(2, method, params), rpc(3, 'core.stats'));
      await x.advance(0);
      assert.deepEqual(pair.stream.sent, [hello()]);
      closed(pair);
    }
    assert.deepEqual(await x.state(), before);
    await connected(x);
  });
}

test('observation frames preserve exact Uint8Array bytes, including multibyte UTF-8', async t => {
  const x = owner(t);
  const before = await x.start();
  const pair = await connected(x);
  const raw = '{"jsonrpc":"2.0","method":"$/event","params":{"text":"多字节🙂"}}';
  const frame = bytes(raw);
  assert(frame.byteLength > raw.length);
  pair.stream.deliver(frame);
  assert.equal(pair.port.sent.length, 1);
  assert.equal(pair.port.sent[0], frame);
  assert.deepEqual(pair.port.sent[0], bytes(raw));
  closed(pair, 0);
  assert.deepEqual(await x.state(), before);
});

test('observation frames accept 1 byte, 64 KiB + 1 and 4 MiB boundaries', async t => {
  const x = owner(t);
  const before = await x.start();
  for (const size of [1, 64 * 1024 + 1, 4 * 1024 * 1024]) {
    const pair = await connected(x);
    const frame = new Uint8Array(size);
    frame[0] = 0x11;
    frame[size - 1] = 0x22;
    pair.stream.deliver(frame);
    assert.equal(pair.port.sent.length, 1);
    assert.equal(pair.port.sent[0], frame);
    closed(pair, 0);
  }
  assert.deepEqual(await x.state(), before);
});

for (const [name, make] of [
  ['empty frame', () => emptyFrame],
  ['oversized frame', () => new Uint8Array(4 * 1024 * 1024 + 1)],
  ['string frame', () => hello()],
  ['ArrayBuffer frame', () => new ArrayBuffer(1)],
  ['Uint16Array frame', () => new Uint16Array([1])],
  ['Uint8ClampedArray frame', () => new Uint8ClampedArray([1])],
  ['ordinary array frame', () => [1]],
  ['null frame', () => null],
]) {
  test('invalid observation ' + name + ' closes both ends without forwarding', async t => {
    const x = owner(t);
    const before = await x.start();
    const pair = await connected(x);
    pair.stream.deliver(make());
    await x.advance(0);
    assert.deepEqual(pair.port.sent, []);
    closed(pair);
    assert.deepEqual(await x.state(), before);
    const next = await connected(x);
    closed(pair);
    closed(next, 0);
  });
}

test('peer EOF releases only the observation; reattach sees advancing checks without another Start', async t => {
  const x = owner(t);
  const before = await x.start();
  const first = await connected(x);
  first.port.write(rpc(2, 'engine.state'), cancel(2), '');
  await x.advance(0);
  assert.deepEqual(first.stream.sent, [hello(), rpc(2, 'engine.state'), cancel(2)]);
  closed(first);
  await x.advance(5800);
  const after = await x.state('Attach', before);
  assert.deepEqual([after.instance, after.generation, after.phase], [before.instance, before.generation, 'running']);
  assert(after.checks > before.checks && after.seq > before.seq);
  const next = await connected(x, 3);
  next.port.write(rpc(4, 'core.stats'));
  await x.advance(0);
  assert.deepEqual(next.stream.sent, [hello(3), rpc(4, 'core.stats')]);
  const reply = result(4, { rss: 4096, tun: { rxPackets: after.checks } });
  next.stream.deliver(bytes(reply));
  assert.deepEqual(next.port.sent, [bytes(reply)]);
  assert.deepEqual(first.port.sent, []);
  closed(first);
  closed(next, 0);
});

for (const completion of ['frame', 'rejection']) {
  test('replacement ignores late stream data, EOF and old receive ' + completion, async t => {
    const x = owner(t);
    const before = await x.start();
    const old = await connected(x, 10);
    old.port.delayRead = true;
    const current = await connected(x);
    closed(old);
    old.stream.deliver(bytes(event(1)));
    old.stream.deliver(emptyFrame);
    old.stream.deliver('late string');
    old.stream.deliver(new Uint8Array(4 * 1024 * 1024 + 1));
    if (completion === 'frame') old.port.write(rpc(99, 'core.stats'));
    else old.port.fail();
    await x.advance(0);
    assert.deepEqual(old.stream.sent, [hello(10)]);
    assert.deepEqual(old.port.sent, []);
    assert.deepEqual(current.port.sent, []);
    current.port.write(rpc(2, 'config.general'));
    await x.advance(0);
    assert.deepEqual(current.stream.sent, [hello(), rpc(2, 'config.general')]);
    const reply = result(2, { seq: 2 });
    current.stream.deliver(bytes(reply));
    assert.deepEqual(current.port.sent, [bytes(reply)]);
    closed(old);
    closed(current, 0);
    assert.deepEqual(await x.state(), before);
  });
}

for (const [name, interrupt] of [
  ['read failure', port => port.fail()],
  ['stream EOF', (_, stream) => stream.deliver(emptyFrame)],
  ['port send refusal', (port, stream) => { port.writable = false; stream.deliver(bytes(event(1))); }],
  ['stream send refusal', (port, stream) => { stream.writable = false; port.write(rpc(2, 'core.stats')); }],
]) {
  test(name + ' closes both ends once and leaves the owner available', async t => {
    const x = owner(t);
    const before = await x.start();
    const pair = await connected(x);
    const { port, stream } = pair;
    interrupt(port, stream);
    await x.advance(0);
    closed(pair);
    stream.deliver(bytes(event(2)));
    stream.deliver(emptyFrame);
    assert.deepEqual(port.sent, port.writable ? [] : [bytes(event(1))]);
    assert.deepEqual(stream.sent, stream.writable ? [hello()] : [hello(), rpc(2, 'core.stats')]);
    assert.deepEqual(await x.state(), before);
    const next = await connected(x);
    closed(pair);
    closed(next, 0);
  });
}

for (const [name, frames, handshake = true] of [
  ['missing or invalid hello', [rpc(1, 'config.general'), credit(1, 4), cancel(1), hello(0),
    rpc(1, 'core.hello', { ...client, capabilities: ['debug'] }),
    rpc(1, 'core.hello', { ...client, protocol: { min: 1, max: 2 } })], false],
  ['repeated hello or invalid request id', [hello(2), rpc(1, 'core.stats'), rpc(0, 'core.stats'),
    rpc(1.5, 'core.stats'), rpc('2', 'core.stats'), rpc(2 ** 53, 'core.stats')]],
  ['invalid credit or cancel', [credit(35, 0), credit(35, 5), credit(35, 1.5), credit(0, 1), credit('35', 4),
    cancel(0), cancel('1'), cancel(2 ** 53), rpc(2, '$/credit', { sub: 35, n: 1 }), rpc(2, '$/cancel', { id: 1 }),
    rpc(undefined, '$/credit', { sub: 35, n: 1, extra: true }), rpc(undefined, '$/cancel', { id: 1, extra: true })]],
  ['noncanonical or malformed envelope', ['{', 'null', '[]', rpc(2, 'core.stats') + ' ',
    JSON.stringify({ jsonrpc: '2.0', method: 'config.general', id: 2 }),
    JSON.stringify({ jsonrpc: '1.0', id: 2, method: 'core.stats' }),
    JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'core.stats', extra: true }),
    rpc(2, 'config.general', { data: 'a'.repeat(1024) })]],
  ['different query or subscription options', [rpc(2, 'config.general', {}), rpc(2, 'core.stats', { view: 'summary' }),
    rpc(2, 'engine.state', { credit: 4 }), rpc(2, 'proxy.watch'), rpc(2, 'connection.watch', { credit: 1 }),
    rpc(2, 'traffic.watch', { intervalMs: 1, onlyProxy: false, credit: 0, maxBatchMs: 0 }),
    rpc(2, 'traffic.watch', { intervalMs: 250, onlyProxy: true, credit: 0, maxBatchMs: 0 }),
    rpc(2, 'traffic.watch', { intervalMs: 1000, onlyProxy: false, changesOnly: true, credit: 0, maxBatchMs: 0 }),
    rpc(2, 'traffic.watch', { intervalMs: 1000, onlyProxy: true, credit: 0, maxBatchMs: 0 }),
    rpc(2, 'traffic.watch', { intervalMs: 1000, onlyProxy: false, credit: 1, maxBatchMs: 0 }),
    rpc(2, 'traffic.watch', { intervalMs: 1000, onlyProxy: false, credit: 0, maxBatchMs: 250 }),
    rpc(2, 'dns.watch'), rpc(2, 'dns.watch', {}), rpc(2, 'dns.watch', { credit: 1 }),
    rpc(2, 'dns.watch', { credit: 0, maxBatchMs: 0 }), rpc(2, 'dns.watch', { credit: 0, maxBatchBytes: 0 }),
    rpc(2, 'dns.watch', { credit: 0, extra: true })]],
  ['non-observation RPC', [rpc(2, 'core.init', { home: 'fixture' }), rpc(2, 'config.apply', {}),
    rpc(2, 'config.patch', { mode: 'direct' }), rpc(2, 'engine.start'), rpc(2, 'engine.stop'), rpc(2, 'tun.start'),
    rpc(2, 'tun.stop'), rpc(2, 'proxy.select', { group: 'fixture', proxy: 'sample' }), rpc(2, 'traffic.reset'),
    rpc(2, 'connection.close', { all: true }), rpc(2, 'network.reset'), rpc(2, 'delay.test', { proxy: 'sample' }),
    rpc(2, 'usage.take'), rpc(2, 'usage.ack', { id: 1 }), rpc(2, 'usage.stop'), rpc(2, 'route.watch', { credit: 0 }),
    rpc(2, 'provider.list', {}), rpc(2, 'provider.list', { name: 'fixture' }), rpc(2, 'provider.update'),
    rpc(2, 'provider.sideLoad'),
    rpc(2, 'dns.query', { name: 'example.com' }), rpc(2, 'dns.clearCache', {}), rpc(2, 'dns.flushFakeIp', {}),
    rpc(undefined, 'dns.watch', { credit: 0 }), rpc(undefined, 'engine.stop', {}), rpc(2, 'Stop')]],
]) {
  test('rejects ' + name + ' before forwarding, without stopping the owner', async t => {
    const x = owner(t);
    const before = await x.start();
    for (const [index, raw] of frames.entries()) {
      const pair = handshake ? await connected(x) : await x.observe();
      pair.port.write(raw, rpc(3, 'core.stats'));
      await x.advance(0);
      assert.deepEqual(pair.stream.sent, handshake ? [hello()] : [], 'case ' + (index + 1));
      closed(pair);
      pair.stream.deliver(bytes(event(1)));
      assert.deepEqual(pair.port.sent, []);
    }
    assert.deepEqual(await x.state(), before);
    await connected(x);
  });
}
