import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { sandbox } from './service-fixture.mjs';

const version = 'test-version';
const schema = JSON.parse(readFileSync(new URL('../../concord/schema/api.json', import.meta.url)));
const requiredMethods = schema.methods.map(method => method.name);

test('the pinned core exposes the connection stream and evidence fields consumed by the lab', () => {
  const watch = schema.methods.find(method => method.name === 'connection.watch');
  assert.equal(watch.kind, 'stream');
  assert.equal(watch.params.$ref, '#/$defs/ConnectionWatchParams');
  assert.equal(watch.snapshot.$ref, '#/$defs/ConnectionSnapshot');
  assert.equal(watch.stream.policy, 'resync');
  assert.equal(watch.stream.event.$ref, '#/$defs/ConnectionDelta');
  const defs = schema.$defs;
  assert.equal(defs.ConnectionWatchParams.properties.credit.format, 'uint32');
  assert(defs.ConnectionWatchParams.properties.counters.type.includes('boolean'));
  assert.equal(defs.ConnectionSnapshot.properties.connections.items.$ref, '#/$defs/ConnectionInfo');
  const fields = defs.ConnectionDelta.properties;
  assert.equal(fields.opened.items.$ref, '#/$defs/ConnectionInfo');
  assert.equal(fields.closed.items.format, 'uint64');
  assert.equal(fields.counters.items.$ref, '#/$defs/ConnectionCounter');
  assert.equal(fields.ended.items.$ref, '#/$defs/ConnectionEnd');
  for (const name of [
    'id', 'start', 'network', 'sourceIp', 'sourcePort', 'destinationIp', 'destinationPort', 'remoteDestination',
    'inboundType', 'chains', 'rule', 'ruleIndex', 'rulePayload', 'mitm', 'mitmRefused', 'failure', 'upload', 'download',
  ]) assert(Object.hasOwn(defs.ConnectionInfo.properties, name), name);
  for (const name of ['id', 'upload', 'download']) assert(defs.ConnectionCounter.required.includes(name));
  for (const name of ['id', 'reason', 'endedAt']) assert(defs.ConnectionEnd.required.includes(name));
  assert.equal(defs.ConnectionEnd.properties.reason.$ref, '#/$defs/ConnectionEndReason');
  for (const reason of ['local', 'remote', 'finished']) assert(defs.ConnectionEndReason.enum.includes(reason));
});

function hello(overrides = {}) {
  return {
    protocol: 1,
    platform: { os: 'ohos', privileged: false, capabilities: ['host.protect', 'tun.inherited'] },
    methods: [...requiredMethods],
    engine: { state: 'running' },
    ...overrides,
  };
}

function general(overrides = {}) {
  return {
    port: 0, socksPort: 0, redirPort: 0, tproxyPort: 0, mixedPort: 0,
    allowLan: false, mode: 'rule', geoAutoUpdate: false, tun: { enable: false },
    ...overrides,
  };
}

function status(overrides = {}) {
  return { state: 'running', ...overrides };
}

function outcome(promise) {
  return promise.then(
    value => ({ ok: true, value }),
    error => ({ ok: false, error }),
  );
}

function setup() {
  const sent = [];
  const rawSent = [];
  let callback;
  let closeCount = 0;
  let openCount = 0;
  let sendHook;
  const stream = {
    send(raw) {
      rawSent.push(raw);
      const frame = JSON.parse(raw);
      sent.push(frame);
      return sendHook ? sendHook(frame, raw, sent.length) : true;
    },
    close() { closeCount++; },
  };
  const bridge = {
    version,
    openServiceStream(next) {
      assert.equal(typeof next, 'function');
      openCount++;
      callback = next;
      return stream;
    },
    open() { throw new Error('CoreClient session is not used'); },
  };
  const x = sandbox({ 'libflclash_bridge.so': { default: bridge } });
  x.load('extension/CoreClient');
  x.load('extension/ConnectionProof');
  const { ServiceClient } = x.load('extension/ServiceClient');
  const failures = [];
  const client = new ServiceClient(() => failures.push('failed'));
  const receive = value => {
    assert.equal(typeof callback, 'function');
    callback(typeof value === 'string' ? value : JSON.stringify(value));
  };
  return {
    x, client, sent, rawSent, failures, stream,
    get closed() { return closeCount; },
    get opens() { return openCount; },
    setSend(next) { sendHook = next; },
    receive,
    reply(id, result) {
      receive({ jsonrpc: '2.0', id, result });
    },
    error(id, error = { code: -32000, message: 'failed' }) {
      receive({ jsonrpc: '2.0', id, error });
    },
    event(params) {
      receive({ jsonrpc: '2.0', method: '$/event', params });
    },
  };
}

async function begin(h) {
  const result = outcome(h.client.watch());
  await flush();
  assert.deepEqual(h.sent, [{
    jsonrpc: '2.0', method: 'core.hello', id: 1,
    params: { protocol: { min: 1, max: 1 }, client: { name: 'FlClash', version } },
  }]);
  h.reply(1, hello());
  await flush();
  assert.deepEqual(h.sent.slice(1), [
    { jsonrpc: '2.0', method: 'engine.state', id: 2, params: { credit: 4 } },
    { jsonrpc: '2.0', method: 'config.general', id: 3, params: {} },
  ]);
  return { result, stateId: 2, configId: 3 };
}

async function complete(h, watch, {
  sub = 7, snapshot = status(), config = general(), configFirst = true,
} = {}) {
  if (configFirst) {
    h.reply(watch.configId, config);
    h.reply(watch.stateId, { sub, snapshot });
  } else {
    h.reply(watch.stateId, { sub, snapshot });
    h.reply(watch.configId, config);
  }
  await flush();
  return watch.result;
}

async function establish(h, options) {
  const watch = await begin(h);
  const result = await complete(h, watch, options);
  assert.equal(result.ok, true);
  return watch;
}

test('watch validates hello and correlates concurrent RPC replies in either order', async () => {
  for (const configFirst of [true, false]) {
    const h = setup();
    const watch = await begin(h);
    const result = await complete(h, watch, { configFirst });
    assert.equal(result.ok, true);
    assert.deepEqual(h.failures, []);
    assert.equal(h.closed, 0);
    assert.equal(h.x.timers.size, 0);
    await h.x.advance(10000);
    assert.deepEqual(h.failures, []);
    assert.equal(h.closed, 0);
    h.client.close();
  }
});

test('real validateHello and initial health checks reject before subscribing', async () => {
  const badHellos = [
    hello({ protocol: 2 }),
    hello({ platform: { os: 'ohos', privileged: false, capabilities: ['host.protect'] } }),
    hello({ methods: requiredMethods.filter(method => method !== 'engine.state') }),
    hello({ methods: requiredMethods.filter(method => method !== 'network.update') }),
    hello({ methods: requiredMethods.filter(method => method !== 'connection.watch') }),
    hello({ engine: { state: 'stopped' } }),
    hello({ engine: { state: 'running', faults: ['service'] } }),
  ];
  for (const reply of badHellos) {
    const h = setup();
    const result = outcome(h.client.watch());
    await flush();
    h.reply(1, reply);
    await flush();
    assert.deepEqual(h.sent.map(frame => frame.method), ['core.hello']);
    const done = await result;
    assert.equal(done.ok, false);
    assert.match(done.error.message, /Could not establish engine monitor/);
    assert.deepEqual(h.sent.map(frame => frame.method), ['core.hello']);
    assert.deepEqual(h.failures, ['failed']);
    assert.equal(h.closed, 1);
    assert.equal(h.x.timers.size, 0);
  }
});

test('early events wait for the snapshot, replay in order, and replenish credit per batch', async () => {
  const h = setup();
  const watch = await begin(h);
  h.event({ sub: 7, seq: 1, data: [status({ faults: [] })], dropped: 0 });
  h.event({ sub: 7, seq: 2, data: [status(), status({ faults: [] })] });
  assert.equal(h.sent.length, 3);
  assert.deepEqual(h.failures, []);
  assert.equal(h.closed, 0);
  const result = await complete(h, watch, { sub: 7, configFirst: true });
  assert.equal(result.ok, true);
  assert.deepEqual(h.sent.slice(3), [
    { jsonrpc: '2.0', method: '$/credit', params: { sub: 7, n: 1 } },
    { jsonrpc: '2.0', method: '$/credit', params: { sub: 7, n: 1 } },
  ]);
  h.event({ sub: 7, seq: 3, data: [status(), status()] });
  assert.deepEqual(h.sent.at(-1), { jsonrpc: '2.0', method: '$/credit', params: { sub: 7, n: 1 } });
  assert.equal(h.sent.length, 6);
  assert.deepEqual(h.failures, []);
  assert.equal(h.closed, 0);
  h.client.close();
});

test('fifth early event fails the monitor and cancels before closing', async () => {
  const h = setup();
  const watch = await begin(h);
  for (let seq = 1; seq <= 4; seq++) {
    h.event({ sub: 7, seq, data: [status()] });
  }
  assert.deepEqual(h.failures, []);
  assert.equal(h.closed, 0);
  h.event({ sub: 7, seq: 5, data: [status()] });
  await flush();
  const done = await watch.result;
  assert.equal(done.ok, false);
  assert.match(done.error.message, /Could not establish engine monitor/);
  assert.deepEqual(h.failures, ['failed']);
  assert.equal(h.closed, 1);
  assert.equal(h.x.timers.size, 0);
  assert.deepEqual(h.sent.map(frame => frame.method), [
    'core.hello', 'engine.state', 'config.general', '$/cancel',
  ]);
  assert.deepEqual(h.sent.at(-1), { jsonrpc: '2.0', method: '$/cancel', params: { id: 2 } });
  const count = h.sent.length;
  h.reply(3, general());
  h.reply(2, { sub: 7, snapshot: status() });
  h.event({ sub: 7, seq: 1, data: [status()] });
  await flush();
  assert.equal(h.sent.length, count);
  assert.deepEqual(h.failures, ['failed']);
  assert.equal(h.closed, 1);
});

test('unhealthy, dropped, resync, and out-of-sequence events fail without credit', async () => {
  const badBatches = [
    ['not running', { sub: 7, seq: 1, data: [{ state: 'stopped' }] }],
    ['faulted', { sub: 7, seq: 1, data: [{ state: 'running', faults: [{ kind: 'service' }] }] }],
    ['invalid faults', { sub: 7, seq: 1, data: [{ state: 'running', faults: null }] }],
    ['empty data', { sub: 7, seq: 1, data: [] }],
    ['data not array', { sub: 7, seq: 1, data: { state: 'running' } }],
    ['dropped', { sub: 7, seq: 1, data: [status()], dropped: 1 }],
    ['resync', { sub: 7, seq: 1, data: [status()], resync: true }],
    ['wrong sub', { sub: 8, seq: 1, data: [status()] }],
    ['sequence gap', { sub: 7, seq: 2, data: [status()] }],
    ['missing params', null],
  ];
  for (const [name, batch] of badBatches) {
    const h = setup();
    await establish(h);
    h.event(batch);
    await flush();
    assert.deepEqual(h.failures, ['failed'], name);
    assert.equal(h.closed, 1, name);
    assert.equal(h.x.timers.size, 0, name);
    assert.deepEqual(h.sent.slice(3), [
      { jsonrpc: '2.0', method: '$/cancel', params: { id: 2 } },
    ], name);
  }

  const h = setup();
  await establish(h);
  h.event({ sub: 7, seq: 1, data: [status()] });
  assert.deepEqual(h.sent.at(-1), { jsonrpc: '2.0', method: '$/credit', params: { sub: 7, n: 1 } });
  h.event({ sub: 7, seq: 1, data: [status()] });
  await flush();
  assert.deepEqual(h.failures, ['failed']);
  assert.equal(h.closed, 1);
  assert.equal(h.sent.filter(frame => frame.method === '$/credit').length, 1);
  assert.deepEqual(h.sent.at(-1), { jsonrpc: '2.0', method: '$/cancel', params: { id: 2 } });
});

test('RPC timeout fails the monitor, cancels the watch request, and clears timers', async () => {
  const h = setup();
  const watch = await begin(h);
  assert.equal(h.x.timers.size, 2);
  await h.x.advance(2999);
  assert.deepEqual(h.failures, []);
  assert.equal(h.closed, 0);
  await h.x.advance(1);
  const done = await watch.result;
  assert.equal(done.ok, false);
  assert.match(done.error.message, /Could not establish engine monitor/);
  assert.deepEqual(h.failures, ['failed']);
  assert.equal(h.closed, 1);
  assert.equal(h.x.timers.size, 0);
  assert.deepEqual(h.sent.map(frame => frame.method), [
    'core.hello', 'engine.state', 'config.general', '$/cancel',
  ]);
  assert.deepEqual(h.sent.at(-1), { jsonrpc: '2.0', method: '$/cancel', params: { id: 2 } });
  const count = h.sent.length;
  h.reply(2, { sub: 7, snapshot: status() });
  h.reply(3, general());
  await flush();
  assert.equal(h.sent.length, count);
  assert.deepEqual(h.failures, ['failed']);
  assert.equal(h.closed, 1);
});

test('timeout before hello closes without cancel', async () => {
  const h = setup();
  const result = outcome(h.client.watch());
  await flush();
  assert.equal(h.x.timers.size, 1);
  await h.x.advance(3000);
  const done = await result;
  assert.equal(done.ok, false);
  assert.match(done.error.message, /Could not establish engine monitor/);
  assert.deepEqual(h.sent.map(frame => frame.method), ['core.hello']);
  assert.deepEqual(h.failures, ['failed']);
  assert.equal(h.closed, 1);
  assert.equal(h.x.timers.size, 0);
});

test('pending RPC overload refuses a fifth call before sending', async () => {
  const h = setup();
  const pending = [1, 2, 3, 4].map(n => outcome(h.client.call(`test.${n}`, { n })));
  assert.deepEqual(h.sent.map(frame => frame.id), [1, 2, 3, 4]);
  assert.equal(h.x.timers.size, 4);
  const refused = await outcome(h.client.call('test.5', { n: 5 }));
  assert.equal(refused.ok, false);
  assert.match(refused.error.message, /Monitor unavailable/);
  assert.equal(h.sent.length, 4);
  h.client.close();
  const settled = await Promise.all(pending);
  assert(settled.every(item => !item.ok && item.error.message === 'Monitor closed'));
  assert.deepEqual(h.failures, []);
  assert.equal(h.closed, 1);
  assert.equal(h.x.timers.size, 0);
});

test('stream send refusal or exception fails the monitor', async () => {
  for (const refuse of [() => false, () => { throw new Error('send failed'); }]) {
    const h = setup();
    h.setSend(refuse);
    const result = outcome(h.client.watch());
    await flush();
    const done = await result;
    assert.equal(done.ok, false);
    assert.match(done.error.message, /Could not establish engine monitor/);
    assert.deepEqual(h.sent.map(frame => frame.method), ['core.hello']);
    assert.deepEqual(h.failures, ['failed']);
    assert.equal(h.closed, 1);
    assert.equal(h.x.timers.size, 0);
    h.reply(1, hello());
    await flush();
    assert.equal(h.sent.length, 1);
    assert.deepEqual(h.failures, ['failed']);
    assert.equal(h.closed, 1);
  }
});

test('credit send refusal closes an established monitor and cancels it', async () => {
  const h = setup();
  await establish(h);
  let refused = false;
  h.setSend(frame => {
    if (frame.method === '$/credit') {
      refused = true;
      return false;
    }
    return true;
  });
  h.event({ sub: 7, seq: 1, data: [status()] });
  await flush();
  assert.equal(refused, true);
  assert.deepEqual(h.failures, ['failed']);
  assert.equal(h.closed, 1);
  assert.deepEqual(h.sent.map(frame => frame.method), [
    'core.hello', 'engine.state', 'config.general', '$/credit', '$/cancel',
  ]);
  assert.deepEqual(h.sent.at(-1), { jsonrpc: '2.0', method: '$/cancel', params: { id: 2 } });
});

test('malformed or unmatched RPC replies fail the monitor', async () => {
  const invalid = [
    h => h.receive('not json'),
    h => h.error(2),
    h => h.reply(99, {}),
    h => h.reply(2, []),
    h => h.receive({ jsonrpc: '1.0', id: 2, result: {} }),
  ];
  for (const inject of invalid) {
    const h = setup();
    await begin(h);
    inject(h);
    await flush();
    assert.deepEqual(h.failures, ['failed']);
    assert.equal(h.closed, 1);
    assert.equal(h.x.timers.size, 0);
    assert.deepEqual(h.sent.at(-1), { jsonrpc: '2.0', method: '$/cancel', params: { id: 2 } });
  }
});

test('close sends cancel once after credit and ignores trailing frames', async () => {
  const h = setup();
  await establish(h);
  h.event({ sub: 7, seq: 1, data: [status()] });
  assert.deepEqual(h.sent.at(-1), { jsonrpc: '2.0', method: '$/credit', params: { sub: 7, n: 1 } });
  h.client.close();
  assert.equal(h.closed, 1);
  assert.deepEqual(h.failures, []);
  assert.deepEqual(h.sent.map(frame => frame.method), [
    'core.hello', 'engine.state', 'config.general', '$/credit', '$/cancel',
  ]);
  assert.deepEqual(h.sent.at(-1), { jsonrpc: '2.0', method: '$/cancel', params: { id: 2 } });
  const count = h.sent.length;
  h.client.close();
  assert.equal(h.closed, 1);
  assert.equal(h.sent.length, count);
  h.event({ sub: 7, seq: 2, data: [status()] });
  h.reply(2, { sub: 7, snapshot: status() });
  h.receive('{bad json');
  h.error(3, { code: -32000, message: 'late' });
  await flush();
  assert.equal(h.sent.length, count);
  assert.deepEqual(h.failures, []);
  assert.equal(h.closed, 1);
});

test('close while RPCs are pending rejects watch and ignores late replies', async () => {
  const h = setup();
  const watch = await begin(h);
  h.client.close();
  const done = await watch.result;
  assert.equal(done.ok, false);
  assert.match(done.error.message, /Could not establish engine monitor/);
  assert.deepEqual(h.failures, []);
  assert.equal(h.closed, 1);
  assert.equal(h.x.timers.size, 0);
  assert.deepEqual(h.sent.map(frame => frame.method), [
    'core.hello', 'engine.state', 'config.general', '$/cancel',
  ]);
  assert.deepEqual(h.sent.at(-1), { jsonrpc: '2.0', method: '$/cancel', params: { id: 2 } });
  const count = h.sent.length;
  h.reply(2, { sub: 7, snapshot: status() });
  h.reply(3, general());
  h.event({ sub: 7, seq: 1, data: [status()] });
  await flush();
  assert.equal(h.sent.length, count);
  assert.deepEqual(h.failures, []);
  assert.equal(h.closed, 1);
});

test('network updates require a live subscription with a validated snapshot', async () => {
  const h = setup();
  const blocked = async () => {
    const count = h.sent.length;
    await assert.rejects(h.client.updateNetwork([], false), /not ready/);
    assert.equal(h.sent.length, count);
  };
  await blocked();
  const watch = await begin(h);
  await blocked();
  assert((await complete(h, watch)).ok);
  h.client.close();
  await blocked();
  assert.deepEqual(h.failures, []);
  assert.equal(h.x.timers.size, 0);
});

test('network.update correlates by ID alongside engine.state batches and accepts only empty ACKs', async () => {
  const h = setup();
  await establish(h);
  const servers = ['192.0.2.53:53', '[2001:db8::53]:53'];
  const first = h.client.updateNetwork(servers, false);
  const second = h.client.updateNetwork([], true);
  assert.deepEqual(h.sent.slice(3), [
    { jsonrpc: '2.0', id: 4, method: 'network.update', params: { dnsServers: servers, interfaceChanged: false } },
    { jsonrpc: '2.0', id: 5, method: 'network.update', params: { dnsServers: [], interfaceChanged: true } },
  ]);
  h.event({ sub: 7, seq: 1, data: [status()] });
  assert.deepEqual(h.sent.at(-1), { jsonrpc: '2.0', method: '$/credit', params: { sub: 7, n: 1 } });
  h.reply(5, {});
  assert.equal(await second, undefined);
  assert.equal(h.x.timers.size, 1);
  h.reply(4, {});
  assert.equal(await first, undefined);
  h.event({ sub: 7, seq: 2, data: [status()] });
  assert.deepEqual(h.failures, []);
  assert.equal(h.x.timers.size, 0);
  h.client.close();
});

for (const mode of ['invalid', 'error', 'refuse', 'throw', 'timeout', 'stop']) {
  test(`network.update ${mode} closes the stream once and rejects pending calls without retry`, async () => {
    const h = setup();
    await establish(h);
    h.setSend(frame => {
      if (frame.method !== 'network.update' || frame.id !== 5) return true;
      if (mode === 'throw') throw new Error('send failed');
      return mode !== 'refuse';
    });
    const first = outcome(h.client.updateNetwork(['192.0.2.53:53'], false));
    const second = outcome(h.client.updateNetwork([], true));
    if (mode === 'invalid') h.reply(5, { accepted: true });
    if (mode === 'error') h.error(5);
    if (mode === 'stop') h.client.close();
    if (mode === 'timeout') {
      await h.x.advance(2999);
      assert.equal(h.closed, 0);
      await h.x.advance(1);
    }
    assert(!(await first).ok && !(await second).ok);
    h.reply(4, {});
    h.reply(5, {});
    h.event({ sub: 7, seq: 1, data: [status()] });
    assert.deepEqual(h.failures, mode === 'stop' ? [] : ['failed']);
    assert.deepEqual([h.closed, h.x.timers.size], [1, 0]);
    assert.deepEqual(h.sent.map(frame => frame.method).slice(3), ['network.update', 'network.update', '$/cancel']);
    assert.deepEqual(h.sent.at(-1).params, { id: 2 });
  });
}

const opened = { opened: [{
  id: 1, start: 1711111110000, network: 'tcp', sourceIp: '192.0.2.1', sourcePort: 45001,
  destinationIp: '192.0.2.2', destinationPort: 18080, inboundType: 'Tun', remoteDestination: '127.0.0.1',
  chains: ['LOCAL-CHECK'], rule: 'IPCIDR', rulePayload: '192.0.2.2/32', ruleIndex: 0,
  upload: 0, download: 0, mitm: false, mitmRefused: false,
}] };
const closed = {
  closed: [1], counters: [{ id: 1, upload: 32, download: 32 }],
  ended: [{ id: 1, reason: 'finished', endedAt: 1711111110010 }],
};

async function subscribe(h) {
  await establish(h);
  const wait = h.client.watchConnections();
  assert.deepEqual(h.sent.at(-1), {
    jsonrpc: '2.0', id: 4, method: 'connection.watch', params: { credit: 4, counters: false },
  });
  h.reply(4, { sub: 12, snapshot: { connections: [] } });
  await wait;
}

function cancelled(h) {
  assert.deepEqual(h.sent.filter(f => f.method === '$/cancel').map(f => f.params), [{ id: 4 }, { id: 2 }]);
  assert.equal(h.closed, 1);
  assert.equal(h.x.timers.size, 0);
}

test('engine, connections and network ACKs interleave with independent sequences, credit and cancellation', async () => {
  const h = setup();
  await subscribe(h);
  await assert.rejects(h.client.watchConnections());
  const update = h.client.updateNetwork([], false);
  const receipt = Promise.withResolvers();
  const proof = h.client.verifyProxy(() => receipt.promise);
  h.event({ sub: 7, seq: 1, data: [status()] });
  h.event({ sub: 12, seq: 1, data: [opened] });
  h.reply(5, {});
  await update;
  h.event({ sub: 7, seq: 2, data: [status()] });
  receipt.resolve(45001);
  await flush();
  h.event({ sub: 12, seq: 2, data: [closed] });
  await proof;
  assert.deepEqual(h.sent.filter(f => f.method === '$/credit').map(f => f.params),
    [7, 12, 7, 12].map(sub => ({ sub, n: 1 })));
  assert.deepEqual(h.failures, []);
  h.client.close();
  h.client.close();
  cancelled(h);
});

test('no probe before the isolated connection snapshot or after a close', async () => {
  const h = setup();
  let ran = false;
  const run = async () => { ran = true; return 45001; };
  await assert.rejects(h.client.watchConnections());
  await establish(h);
  const watch = h.client.watchConnections();
  await assert.rejects(h.client.verifyProxy(run));
  h.event({ sub: 7, seq: 1, data: [status()] });
  h.reply(4, { sub: 12, snapshot: { connections: [] } });
  await watch;
  h.client.close();
  await assert.rejects(h.client.verifyProxy(run));
  assert.equal(ran, false);
  assert.deepEqual(h.failures, []);
  cancelled(h);
});

test('a bad or late connection baseline cancels both subscriptions', async () => {
  for (const reply of [
    { sub: 0, snapshot: { connections: [] } }, { sub: 7, snapshot: { connections: [] } },
    { sub: 1.5, snapshot: { connections: [] } }, { sub: 12 }, { sub: 12, snapshot: {} },
    { sub: 12, snapshot: { connections: [{}] } }, 'early', 'timeout', 'close',
  ]) {
    const h = setup();
    await establish(h);
    const result = outcome(h.client.watchConnections());
    if (reply === 'timeout') await h.x.advance(3000);
    else if (reply === 'early') h.event({ sub: 12, seq: 1, data: [opened] });
    else if (reply === 'close') h.client.close();
    else h.reply(4, reply);
    assert.equal((await result).ok, false);
    assert.deepEqual(h.failures, reply === 'close' ? [] : ['failed']);
    cancelled(h);
  }
});

test('connection gaps, extra activity and invalid records stop the monitor without credit', async () => {
  for (const batch of [
    { seq: 2 }, { sub: 13 }, { sub: 0 }, { resync: true }, { dropped: 1 }, { data: [] },
    { data: [status()] }, { data: [closed] }, { data: [opened, closed, opened] },
    { data: [{ opened: [{ ...opened.opened[0], remoteDestination: '192.0.2.2' }] }] },
    null,
  ]) {
    const h = setup();
    await subscribe(h);
    const probe = batch === null ? undefined : outcome(h.client.verifyProxy(async () => 45001));
    h.event({ sub: 12, seq: 1, data: [opened], ...(batch ?? {}) });
    if (probe) assert.equal((await probe).ok, false);
    assert.deepEqual(h.failures, ['failed']);
    assert(!h.sent.some(f => f.method === '$/credit'));
    cancelled(h);
  }
});

test('evidence timeout, late receipt, rejected credit and engine loss cannot confirm a transfer', async () => {
  for (const failure of ['timeout', 'port', 'credit', 'engine', 'stop']) {
    const h = setup();
    await subscribe(h);
    const proof = outcome(h.client.verifyProxy(async () => failure === 'port' ? 45000 : 45001));
    await flush();
    if (failure === 'credit') h.setSend(f => f.method !== '$/credit');
    if (failure === 'timeout') await h.x.advance(1500);
    if (failure === 'engine') h.event({ sub: 7, seq: 1, data: [status({ state: 'stopped' })] });
    if (failure === 'stop') h.client.close();
    h.event({ sub: 12, seq: 1, data: [opened, closed] });
    assert.equal((await proof).ok, false);
    assert.deepEqual(h.failures, failure === 'stop' ? [] : ['failed']);
    cancelled(h);
  }
});
