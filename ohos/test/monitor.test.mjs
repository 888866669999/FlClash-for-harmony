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

test('traffic samples use the pinned inline snapshot, totals and zero initial credit', () => {
  const watch = schema.methods.find(method => method.name === 'traffic.watch');
  assert.deepEqual([watch.kind, watch.exec, watch.stream.policy, watch.params.$ref, watch.snapshot.$ref],
    ['stream', 'inline', 'latest', '#/$defs/TrafficWatchParams', '#/$defs/Traffic']);
  const params = schema.$defs.TrafficWatchParams.properties;
  assert.deepEqual([params.onlyProxy.type, params.credit.format, params.credit.minimum], ['boolean', 'uint32', 0]);
  for (const key of ['up', 'down', 'totalUp', 'totalDown']) {
    assert(schema.$defs.Traffic.required.includes(key));
    assert.equal(schema.$defs.Traffic.properties[key].format, 'int64');
  }
});

test('the pinned core exposes the selector stream and selection protocol consumed by the lab', () => {
  const watch = schema.methods.find(method => method.name === 'proxy.watch');
  assert.equal(watch.kind, 'stream');
  assert.equal(watch.exec, 'inline');
  assert.equal(watch.params.$ref, '#/$defs/ProxyWatchParams');
  assert.equal(watch.snapshot.$ref, '#/$defs/ProxyGroups');
  assert.equal(watch.stream.policy, 'latest');
  assert.equal(watch.stream.event.$ref, '#/$defs/ProxyDelta');
  const select = schema.methods.find(method => method.name === 'proxy.select');
  assert.equal(select.kind, 'unary');
  assert.equal(select.exec, 'concurrent');
  assert.equal(select.params.$ref, '#/$defs/ProxySelectParams');
  assert.equal(select.result.$ref, '#/$defs/ProxySelectResult');
  const defs = schema.$defs;
  assert.equal(defs.ProxyWatchParams.properties.credit.format, 'uint32');
  for (const name of ['order', 'groups', 'nodes']) assert(defs.ProxyGroups.required.includes(name), name);
  assert.equal(defs.ProxyGroups.properties.groups.items.$ref, '#/$defs/GroupInfo');
  assert.equal(defs.ProxyGroups.properties.nodes.items.$ref, '#/$defs/NodeInfo');
  for (const name of ['name', 'type', 'now', 'all', 'hidden', 'emptyFallback']) {
    assert(Object.hasOwn(defs.GroupInfo.properties, name), name);
  }
  for (const name of ['name', 'type', 'testUrl', 'hidden', 'icon', 'emptyFallback']) {
    assert(defs.GroupInfo.required.includes(name), name);
  }
  assert(defs.GroupInfo.properties.now.type.includes('null'));
  assert(defs.GroupInfo.properties.all.type.includes('null'));
  assert.equal(defs.ProxyDelta.properties.groups.items.$ref, '#/$defs/GroupInfo');
  assert.equal(defs.ProxyDelta.properties.removed.items.type, 'string');
  for (const name of ['group', 'proxy']) assert(defs.ProxySelectParams.required.includes(name), name);
  assert(defs.ProxySelectResult.required.includes('changed'));
  assert.equal(defs.ProxySelectResult.properties.seq.format, 'uint64');
  assert.equal(defs.ProxySelectResult.properties.seq.minimum, 0);
  assert.equal(defs.ProxySelectResult.properties.seq.default, 0);
  assert(requiredMethods.includes('proxy.watch'));
  assert(requiredMethods.includes('proxy.select'));
});

test('delay.test schema pins one bounded proxy probe and its matched reply', () => {
  const method = schema.methods.find(method => method.name === 'delay.test');
  assert.deepEqual([method.kind, method.exec, method.params.$ref, method.result.$ref],
    ['unary', 'concurrent', '#/$defs/DelayTestParams', '#/$defs/DelayResult']);
  const params = schema.$defs.DelayTestParams;
  assert.deepEqual(params.required, ['proxy']);
  assert.equal(params.properties.proxy.type, 'string');
  for (const name of ['url', 'expected']) assert(params.properties[name].type.includes('string'));
  assert.deepEqual([params.properties.timeout.type.includes('integer'), params.properties.timeout.type.includes('null'),
    params.properties.timeout.format, params.properties.timeout.minimum], [true, true, 'uint64', 0]);
  const result = schema.$defs.DelayResult;
  assert.deepEqual(result.required, ['name', 'url', 'value']);
  assert.deepEqual([result.properties.name.type, result.properties.url.type, result.properties.value.type,
    result.properties.value.format], ['string', 'string', 'integer', 'int32']);
  assert(requiredMethods.includes('delay.test'));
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

function tracked(promise) {
  const state = { done: false };
  state.result = outcome(promise).then(value => {
    state.done = true;
    return value;
  });
  return state;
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
  x.modules['../service/TunnelSnapshot'] = x.types;
  x.load('extension/CoreClient');
  x.load('extension/ConnectionProof');
  x.load('extension/ProxyGroups');
  x.load('extension/LabSelector');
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
    hello({ methods: requiredMethods.filter(method => method !== 'proxy.watch') }),
    hello({ methods: requiredMethods.filter(method => method !== 'proxy.select') }),
    hello({ methods: requiredMethods.filter(method => method !== 'traffic.watch') }),
    hello({ methods: requiredMethods.filter(method => method !== 'delay.test') }),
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
  chains: ['LOCAL-A', 'GLOBAL'], rule: 'IPCIDR', rulePayload: '192.0.2.2/32', ruleIndex: 0,
  upload: 0, download: 0, mitm: false, mitmRefused: false,
}] };
const closed = {
  closed: [1], counters: [{ id: 1, upload: 32, download: 32 }],
  ended: [{ id: 1, reason: 'finished', endedAt: 1711111110010 }],
};

const primary = 'LOCAL-A';
const alternate = 'LOCAL-B';
const DELAY_URL = 'http://192.0.2.2:18080/generate_204';

function selectorGroup(now = primary, overrides = {}) {
  return {
    name: 'GLOBAL', type: 'Selector', now, all: [primary, alternate],
    hidden: false, emptyFallback: 'REJECT', ...overrides,
  };
}

function selectorSnapshot(now = primary, overrides = {}) {
  return {
    order: ['GLOBAL'], groups: [selectorGroup(now)],
    nodes: [{ name: primary, type: 'Http' }, { name: alternate, type: 'Http' }],
    ...overrides,
  };
}

function selectorDelta(now, seq = 1, overrides = {}) {
  return { sub: 13, seq, data: [{ groups: [selectorGroup(now)] }], ...overrides };
}

function connectionDelta(leaf, id = 1, chains = [leaf, 'GLOBAL']) {
  return {
    opened: [{ ...opened.opened[0], id, chains }],
    closed: [id], counters: [{ id, upload: 32, download: 32 }],
    ended: [{ id, reason: 'finished', endedAt: 1711111110010 }],
  };
}

async function watchConnections(h) {
  await establish(h);
  const connections = h.client.watchConnections();
  assert.deepEqual(h.sent.at(-1), {
    jsonrpc: '2.0', id: 4, method: 'connection.watch', params: { credit: 4, counters: false },
  });
  h.reply(4, { sub: 12, snapshot: { connections: [] } });
  await connections;
}

async function subscribe(h) {
  await watchConnections(h);
  const proxies = h.client.watchProxies();
  assert.deepEqual(h.sent.at(-1), {
    jsonrpc: '2.0', id: 5, method: 'proxy.watch', params: { credit: 4 },
  });
  h.reply(5, { sub: 13, snapshot: selectorSnapshot() });
  await proxies;
}

function probe(h, calls, target = false) {
  return outcome(h.client.verifyProxy(async selected => {
    calls.push(selected);
    return 45001;
  }, target));
}

async function ready(h) {
  await subscribe(h);
  const calls = [];
  const proof = probe(h, calls);
  assert.deepEqual(calls, [false]);
  assert(!h.sent.some(frame => frame.method === 'proxy.select'));
  await flush();
  h.event({ sub: 12, seq: 1, data: [connectionDelta(primary, 1)] });
  assert.deepEqual(await proof, { ok: true, value: false });
  return calls;
}

async function beginSelect(h) {
  const calls = await ready(h);
  const pending = probe(h, calls, true);
  await flush();
  assert.deepEqual(h.sent.at(-1), {
    jsonrpc: '2.0', id: 6, method: 'proxy.select', params: { group: 'GLOBAL', proxy: alternate },
  });
  assert.deepEqual(calls, [false]);
  return { calls, pending };
}

function cancelled(h, ids = [5, 4, 2]) {
  assert.deepEqual(h.sent.filter(f => f.method === '$/cancel').map(f => f.params), ids.map(id => ({ id })));
  assert.equal(h.closed, 1);
  assert.equal(h.x.timers.size, 0);
}

test('traffic, engine, connections and network ACKs interleave with independent sequences, credit and cancellation', async () => {
  const h = setup();
  await subscribe(h);
  await assert.rejects(h.client.watchConnections());
  await assert.rejects(h.client.watchProxies());
  const update = h.client.updateNetwork([], false);
  assert.deepEqual(h.sent.at(-1), {
    jsonrpc: '2.0', id: 6, method: 'network.update', params: { dnsServers: [], interfaceChanged: false },
  });
  const receipt = Promise.withResolvers();
  const proof = h.client.verifyProxy(() => receipt.promise);
  const traffic = h.client.sampleTraffic();
  assert.equal(trafficRequest(h), 7);
  h.event({ sub: 7, seq: 1, data: [status()] });
  h.event({ sub: 12, seq: 1, data: [opened] });
  h.reply(7, { sub: 14, snapshot: trafficSnapshot() });
  assert.deepEqual(await traffic, { upload: 30, download: 40 });
  h.reply(6, {});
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
  cancelled(h, [7, 5, 4, 2]);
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
  await assert.rejects(h.client.verifyProxy(run));
  h.client.close();
  await assert.rejects(h.client.verifyProxy(run));
  assert.equal(ran, false);
  assert.deepEqual(h.failures, []);
  cancelled(h, [4, 2]);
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
    cancelled(h, [4, 2]);
  }
});

test('connection gaps, extra activity and invalid records stop the monitor without credit', async () => {
  for (const batch of [
    { seq: 2 }, { sub: 99 }, { sub: 0 }, { resync: true }, { dropped: 1 }, { data: [] },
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

test('proxy snapshot requires a distinct subscription and a single GLOBAL selector', async () => {
  const replies = [
    { sub: 0, snapshot: selectorSnapshot() },
    { sub: 7, snapshot: selectorSnapshot() },
    { sub: 12, snapshot: selectorSnapshot() },
    { sub: 1.5, snapshot: selectorSnapshot() },
    { sub: 13 },
    { sub: 13, snapshot: null },
    { sub: 13, snapshot: selectorSnapshot(primary, { order: [] }) },
    { sub: 13, snapshot: selectorSnapshot(primary, { order: ['GLOBAL', 'EXTRA'] }) },
    { sub: 13, snapshot: selectorSnapshot(primary, { groups: [] }) },
    { sub: 13, snapshot: selectorSnapshot(primary, { groups: [selectorGroup(primary), selectorGroup(primary, { name: 'EXTRA' })] }) },
    { sub: 13, snapshot: selectorSnapshot(alternate) },
    { sub: 13, snapshot: selectorSnapshot(primary, { groups: [selectorGroup(primary, { type: 'Select' })] }) },
    { sub: 13, snapshot: selectorSnapshot(primary, { groups: [selectorGroup(primary, { all: [primary] })] }) },
    { sub: 13, snapshot: selectorSnapshot(primary, { groups: [selectorGroup(primary, { hidden: true })] }) },
    { sub: 13, snapshot: selectorSnapshot(primary, { groups: [selectorGroup(primary, { emptyFallback: 'DIRECT' })] }) },
    { sub: 13, snapshot: selectorSnapshot(primary, { nodes: [{ name: primary, type: 'Http' }] }) },
    { sub: 13, snapshot: selectorSnapshot(primary, {
      nodes: [{ name: primary, type: 'Http' }, { name: primary, type: 'Http' }],
    }) },
    { sub: 13, snapshot: selectorSnapshot(primary, {
      nodes: [{ name: primary, type: 'Http' }, { name: alternate, type: 'Http', provider: 'unexpected' }],
    }) },
    { sub: 13, snapshot: selectorSnapshot(primary, { nodes: [{ name: primary, type: 'Http' }, { name: alternate, type: 'Vmess' }] }) },
    { sub: 13, snapshot: selectorSnapshot(primary, {
      nodes: [{ name: primary, type: 'Http' }, { name: alternate, type: 'Http' }, { name: 'EXTRA', type: 'Http' }],
    }) },
    'bad',
    null,
  ];
  for (const reply of replies) {
    const h = setup();
    await watchConnections(h);
    const watch = outcome(h.client.watchProxies());
    assert.deepEqual(h.sent.at(-1), {
      jsonrpc: '2.0', id: 5, method: 'proxy.watch', params: { credit: 4 },
    });
    h.reply(5, reply);
    await flush();
    assert.equal((await watch).ok, false);
    assert.deepEqual(h.failures, ['failed']);
    assert.equal(h.sent.filter(frame => frame.method === 'proxy.watch').length, 1);
    cancelled(h);
  }
});

async function confirmAlternate(h) {
  const { calls, pending } = await beginSelect(h);
  h.event(selectorDelta(alternate));
  await flush();
  assert.deepEqual(h.sent.at(-1), { jsonrpc: '2.0', method: '$/credit', params: { sub: 13, n: 1 } });
  assert.deepEqual(calls, [false]);
  h.reply(6, { changed: true, seq: 4 });
  await flush();
  assert.deepEqual(calls, [false, true]);
  h.event({ sub: 12, seq: 2, data: [connectionDelta(alternate, 2)] });
  assert.deepEqual(await pending, { ok: true, value: true });
  return calls;
}

test('verify A, select B and clear to A with independent sequences and both event orders', async () => {
  const h = setup();
  const calls = await confirmAlternate(h);
  const third = probe(h, calls);
  await flush();
  assert.deepEqual(h.sent.at(-1), {
    jsonrpc: '2.0', id: 7, method: 'proxy.select', params: { group: 'GLOBAL', proxy: '' },
  });
  assert.deepEqual(calls, [false, true]);
  h.reply(7, { changed: true, seq: 9 });
  await flush();
  assert.deepEqual(calls, [false, true]);
  assert.equal(h.x.timers.size, 1);
  h.event(selectorDelta(primary, 2));
  await flush();
  assert.deepEqual(calls, [false, true, false]);
  assert.deepEqual(
    h.sent.filter(frame => frame.method === '$/credit' && frame.params.sub === 13).map(frame => frame.params),
    [{ sub: 13, n: 1 }, { sub: 13, n: 1 }],
  );
  h.event({ sub: 12, seq: 3, data: [connectionDelta(primary, 3)] });
  assert.deepEqual(await third, { ok: true, value: false });
  assert.deepEqual(h.failures, []);
  assert.equal(h.sent.filter(frame => frame.method === 'proxy.select').length, 2);
  h.client.close();
  cancelled(h);
});

test('malformed selection ACKs and bad deltas stop the monitor without credit or retry', async () => {
  const badAcks = [
    h => h.error(6),
    h => h.reply(6, null),
    h => h.reply(6, {}),
    h => h.reply(6, { changed: false, seq: 1 }),
    h => h.reply(6, { changed: true }),
    h => h.reply(6, { changed: true, seq: 0 }),
    h => h.reply(6, { changed: true, seq: -1 }),
    h => h.reply(6, { changed: true, seq: 1.5 }),
    h => h.reply(6, { changed: true, seq: Number.MAX_SAFE_INTEGER + 1 }),
    h => h.reply(6, { changed: 'true', seq: 1 }),
  ];
  const badDeltas = [
    h => h.event({ sub: 99, seq: 1, data: [{ groups: [selectorGroup(alternate)] }] }),
    h => h.event(selectorDelta(alternate, 0)),
    h => h.event(selectorDelta(alternate, 2)),
    h => h.event(selectorDelta(alternate, 1.5)),
    h => h.event(selectorDelta(alternate, Number.MAX_SAFE_INTEGER + 1)),
    h => h.event(selectorDelta(alternate, 1, { resync: true })),
    h => h.event(selectorDelta(alternate, 1, { dropped: 1 })),
    h => h.event(selectorDelta(alternate, 1, { data: [] })),
    h => h.event(selectorDelta(alternate, 1, {
      data: [{ groups: [selectorGroup(alternate)] }, { groups: [selectorGroup(alternate)] }],
    })),
    h => h.event(selectorDelta(alternate, 1, { data: [{}] })),
    h => h.event(selectorDelta(alternate, 1, { data: [{ groups: [] }] })),
    h => h.event(selectorDelta(alternate, 1, {
      data: [{ groups: [selectorGroup(alternate), selectorGroup(alternate)] }],
    })),
    h => h.event(selectorDelta(alternate, 1, { data: [{ groups: [selectorGroup(alternate)], extra: true }] })),
    h => h.event(selectorDelta(primary, 1)),
    h => h.event(selectorDelta(alternate, 1, {
      data: [{ groups: [selectorGroup(alternate, { hidden: true })] }],
    })),
    h => h.event(selectorDelta(alternate, 1, {
      data: [{ groups: [selectorGroup(alternate, { all: [primary] })] }],
    })),
    h => h.event(selectorDelta(alternate, 1, {
      data: [{ groups: [selectorGroup(alternate, { type: 'Select' })] }],
    })),
    h => h.event(null),
  ];
  for (const inject of [...badAcks, ...badDeltas]) {
    const h = setup();
    const { calls, pending } = await beginSelect(h);
    inject(h);
    await flush();
    assert.equal((await pending).ok, false);
    assert.deepEqual(calls, [false]);
    assert.deepEqual(h.failures, ['failed']);
    assert.equal(h.sent.filter(frame => frame.method === 'proxy.select').length, 1);
    assert(!h.sent.some(frame => frame.method === '$/credit' && frame.params.sub === 13));
    cancelled(h);
  }
});

test('reused change sequence or subscription sequence cannot authorize the next probe', async () => {
  for (const inject of [h => h.reply(7, { changed: true, seq: 4 }), h => h.event(selectorDelta(primary, 1))]) {
    const h = setup();
    const calls = await confirmAlternate(h);
    const pending = probe(h, calls);
    inject(h);
    assert.equal((await pending).ok, false);
    assert.deepEqual(calls, [false, true]);
    assert.deepEqual(h.failures, ['failed']);
    assert.equal(h.sent.filter(frame => frame.method === 'proxy.select').length, 2);
    cancelled(h);
  }
});

test('a second selection is refused and closing before either confirmation prevents traffic', async () => {
  for (const first of ['ack', 'delta', 'neither']) {
    const h = setup();
    const { calls, pending } = await beginSelect(h);
    if (first === 'ack') h.reply(6, { changed: true, seq: 2 });
    if (first === 'delta') h.event(selectorDelta(alternate));
    await flush();
    assert.equal((await probe(h, calls)).ok, false);
    h.client.close();
    assert.equal((await pending).ok, false);
    h.event(selectorDelta(alternate));
    h.reply(6, { changed: true, seq: 2 });
    assert.equal(h.sent.filter(frame => frame.method === 'proxy.select').length, 1);
    assert.deepEqual(calls, [false]);
    assert.deepEqual(h.failures, []);
    cancelled(h);
  }
});

test('a repeated delta or refused credit fails before an otherwise valid receipt can start traffic', async () => {
  for (const duplicate of [true, false]) {
    const h = setup();
    const { calls, pending } = await beginSelect(h);
    if (!duplicate) h.setSend(frame => frame.method !== '$/credit');
    h.event(selectorDelta(alternate));
    if (duplicate) h.event(selectorDelta(alternate, 2));
    h.reply(6, { changed: true, seq: 4 });
    assert.equal((await pending).ok, false);
    assert.deepEqual(calls, [false]);
    assert.deepEqual(h.failures, ['failed']);
    cancelled(h);
  }
});

test('selection waits 3s for ACK and 1.5s for a delta after ACK without retry', async () => {
  const ack = setup();
  const ackRun = await beginSelect(ack);
  ack.event(selectorDelta(alternate));
  await ack.x.advance(2999);
  assert.deepEqual(ack.failures, []);
  assert.equal(ack.closed, 0);
  assert.deepEqual(ackRun.calls, [false]);
  await ack.x.advance(1);
  assert.equal((await ackRun.pending).ok, false);
  assert.deepEqual(ack.failures, ['failed']);
  assert.equal(ack.sent.filter(frame => frame.method === 'proxy.select').length, 1);
  cancelled(ack);

  const delta = setup();
  const deltaRun = await beginSelect(delta);
  await delta.x.advance(1500);
  assert.deepEqual(delta.failures, []);
  assert.equal(delta.closed, 0);
  delta.reply(6, { changed: true, seq: 2 });
  await flush();
  assert.deepEqual(deltaRun.calls, [false]);
  await delta.x.advance(1499);
  assert.deepEqual(delta.failures, []);
  assert.equal(delta.closed, 0);
  await delta.x.advance(1);
  assert.equal((await deltaRun.pending).ok, false);
  assert.deepEqual(deltaRun.calls, [false]);
  assert.deepEqual(delta.failures, ['failed']);
  assert.equal(delta.sent.filter(frame => frame.method === 'proxy.select').length, 1);
  cancelled(delta);
});

test('selector events need a pending change and are ignored after close', async () => {
  const idle = setup();
  await subscribe(idle);
  idle.event(selectorDelta(alternate, 1));
  await flush();
  assert.deepEqual(idle.failures, ['failed']);
  assert(!idle.sent.some(frame => frame.method === '$/credit' && frame.params.sub === 13));
  cancelled(idle);

  const stopped = setup();
  await subscribe(stopped);
  stopped.client.close();
  const count = stopped.sent.length;
  stopped.event(selectorDelta(alternate, 1));
  stopped.reply(6, { changed: true, seq: 1 });
  await flush();
  assert.equal(stopped.sent.length, count);
  assert.deepEqual(stopped.failures, []);
  cancelled(stopped);
});

test('selector proofs reject wrong leaf chains for primary and alternate selections', async () => {
  for (const chains of [
    [alternate, 'GLOBAL'], [primary], [primary, 'GLOBAL', 'EXTRA'], ['GLOBAL', primary],
  ]) {
    const h = setup();
    await subscribe(h);
    const proof = outcome(h.client.verifyProxy(async () => 45001));
    await flush();
    h.event({ sub: 12, seq: 1, data: [connectionDelta(primary, 1, chains)] });
    assert.equal((await proof).ok, false, chains.join('/'));
    assert.deepEqual(h.failures, ['failed'], chains.join('/'));
    assert(!h.sent.some(frame => frame.method === '$/credit' && frame.params.sub === 12), chains.join('/'));
    cancelled(h);
  }

  const alternateRun = setup();
  const { calls, pending: proof } = await beginSelect(alternateRun);
  alternateRun.event(selectorDelta(alternate, 1));
  alternateRun.reply(6, { changed: true, seq: 4 });
  await flush();
  assert.deepEqual(calls, [false, true]);
  const credits = alternateRun.sent.filter(frame => frame.method === '$/credit').length;
  alternateRun.event({ sub: 12, seq: 2, data: [connectionDelta(primary, 2)] });
  assert.equal((await proof).ok, false);
  assert.deepEqual(alternateRun.failures, ['failed']);
  assert.equal(alternateRun.sent.filter(frame => frame.method === '$/credit').length, credits);
  cancelled(alternateRun);
});

test('rechecking the same leaf requires fresh proof without a redundant proxy.select', async () => {
  for (const target of [false, true]) {
    const h = setup();
    const calls = target ? await confirmAlternate(h) : await ready(h);
    const start = calls.length;
    for (let i = 1; i <= 3; i++) {
      const proof = probe(h, calls, target);
      await flush();
      assert.equal(calls.at(-1), target);
      const seq = start + i;
      h.event({ sub: 12, seq, data: [connectionDelta(target ? alternate : primary, seq)] });
      assert.deepEqual(await proof, { ok: true, value: target });
    }
    assert.equal(calls.length, start + 3);
    assert.equal(h.sent.filter(frame => frame.method === 'proxy.select').length, Number(target));
    h.client.close();
    cancelled(h);
  }
});

function delayResult(overrides = {}) {
  return { name: primary, url: DELAY_URL, value: 321, ...overrides };
}

function delayRequest(h, leaf = primary) {
  const frame = h.sent.at(-1);
  assert(Number.isSafeInteger(frame.id));
  assert.deepEqual(frame, {
    jsonrpc: '2.0', id: frame.id, method: 'delay.test',
    params: { proxy: leaf, url: DELAY_URL, expected: '204', timeout: 1500 },
  });
  return frame.id;
}

async function expectDelayBlocked(h, target = false) {
  const count = h.sent.length;
  let calls = 0;
  const blocked = tracked(h.client.measureDelay(async () => { calls++; }, target));
  await flush();
  assert.equal(blocked.done, true);
  assert.equal((await blocked.result).ok, false);
  assert.equal(calls, 0);
  assert.equal(h.sent.length, count);
  assert.deepEqual(h.failures, []);
}

function delayCancelled(h, id, failed = true) {
  assert.deepEqual(h.failures, failed ? ['failed'] : []);
  assert.equal(h.closed, 1);
  assert.equal(h.x.timers.size, 0);
  assert.deepEqual(
    h.sent.filter(frame => frame.method === '$/cancel').map(frame => frame.params.id)
      .sort((a, b) => a - b),
    [2, 4, 5, id].sort((a, b) => a - b),
  );
}

test('delay measurement requires watched proxies, a matching selector and idle checking', async () => {
  const pending = setup();
  await watchConnections(pending);
  const watch = outcome(pending.client.watchProxies());
  await expectDelayBlocked(pending);
  assert.equal(pending.closed, 0);
  pending.client.close();
  assert.equal((await watch).ok, false);
  assert.equal(pending.x.timers.size, 0);

  for (const target of [false, true]) {
    const h = setup();
    if (target) await confirmAlternate(h); else await subscribe(h);
    await expectDelayBlocked(h, !target);
    assert.equal(h.closed, 0);
    h.client.close();
    cancelled(h);
  }

  const full = setup();
  await subscribe(full);
  const pendingUpdates = [1, 2, 3, 4].map(() => outcome(full.client.updateNetwork([], false)));
  await expectDelayBlocked(full);
  assert.equal(full.closed, 0);
  full.client.close();
  await Promise.all(pendingUpdates);
  cancelled(full);

  const closed = setup();
  await subscribe(closed);
  closed.client.close();
  const closedCount = closed.sent.length;
  await expectDelayBlocked(closed);
  assert.equal(closed.sent.length, closedCount);
  assert.equal(closed.closed, 1);

  const verifying = setup();
  await subscribe(verifying);
  const calls = [];
  const proof = probe(verifying, calls);
  await flush();
  await expectDelayBlocked(verifying);
  verifying.event({ sub: 12, seq: 1, data: [connectionDelta(primary, 1)] });
  assert.deepEqual(await proof, { ok: true, value: false });
  assert.deepEqual(calls, [false]);
  verifying.client.close();
  cancelled(verifying);
});

test('delay measurement starts serve synchronously, runs delay.test concurrently, and returns only after both succeed', async () => {
  for (const target of [false, true]) {
    for (const nativeFirst of [false, true]) {
      const h = setup();
      if (target) await confirmAlternate(h); else await ready(h);
      const leaf = target ? alternate : primary;
      const value = target ? 1500 : 1;
      const native = Promise.withResolvers();
      const calls = [];
      const measured = tracked(h.client.measureDelay(selected => {
        calls.push([selected, h.sent.filter(frame => frame.method === 'delay.test').length]);
        return native.promise;
      }, target));
      assert.deepEqual(calls, [[target, 0]]);
      const id = delayRequest(h, leaf);
      const count = h.sent.length;
      let overlapped = 0;
      const second = tracked(h.client.measureDelay(async () => { overlapped++; }, target));
      const verify = tracked(h.client.verifyProxy(async () => { overlapped++; return 45001; }, target));
      await flush();
      assert.deepEqual([second.done, verify.done], [true, true]);
      assert.equal((await second.result).ok, false);
      assert.equal((await verify.result).ok, false);
      assert.deepEqual([overlapped, h.sent.length], [0, count]);
      if (nativeFirst) {
        native.resolve();
        await flush();
        assert.equal(measured.done, false);
        h.reply(id, delayResult({ name: leaf, value }));
      } else {
        h.reply(id, delayResult({ name: leaf, value }));
        await flush();
        assert.equal(measured.done, false);
        native.resolve();
      }
      assert.deepEqual(await measured.result, { ok: true, value });
      const next = h.client.measureDelay(async () => {}, target);
      h.reply(delayRequest(h, leaf), delayResult({ name: leaf, value: 2 }));
      assert.equal(await next, 2);
      assert.deepEqual(h.failures, []);
      assert.equal(h.closed, 0);
      assert.equal(h.x.timers.size, 0);
      h.client.close();
      cancelled(h);
    }
  }
});

test('delay rejects wrong name, URL and out-of-range values', async () => {
  const replies = [
    delayResult({ name: alternate }), delayResult({ url: DELAY_URL + '?retry=1' }),
    ...[0, -1, -2, 1501, 1.5, '10'].map(value => delayResult({ value })),
  ];
  for (const reply of replies) {
    const h = setup();
    await subscribe(h);
    const measured = outcome(h.client.measureDelay(async () => {}, false));
    const id = delayRequest(h);
    h.reply(id, reply);
    assert.equal((await measured).ok, false);
    assert.deepEqual(h.failures, ['failed']);
    cancelled(h);
  }
});

test('delay failures and close wait for native work and cancel an in-flight probe', async () => {
  for (const [mode, action, failed, cancel] of [
    ['invalid reply', (h, id) => h.reply(id, delayResult({ value: 0 })), true, false],
    ['error reply', (h, id) => h.error(id), true, null],
    ['close', h => h.client.close(), false, true],
    ['timeout', async h => { await h.x.advance(2999); assert.equal(h.closed, 0); await h.x.advance(1); }, true, true],
  ]) {
    const h = setup();
    await subscribe(h);
    const native = Promise.withResolvers();
    const measured = tracked(h.client.measureDelay(() => native.promise, false));
    const id = delayRequest(h);
    await action(h, id);
    await flush();
    assert.equal(measured.done, false, mode);
    native.resolve();
    assert.equal((await measured.result).ok, false, mode);
    assert.deepEqual(h.failures, failed ? ['failed'] : [], mode);
    assert.equal(h.closed, 1, mode);
    if (cancel === true) delayCancelled(h, id, failed);
    else if (cancel === false) cancelled(h);
    else assert.equal(h.x.timers.size, 0, mode);
  }

  const late = setup();
  await subscribe(late);
  const native = Promise.withResolvers();
  const measured = outcome(late.client.measureDelay(() => native.promise, false));
  const id = delayRequest(late);
  late.reply(id, delayResult({ value: 42 }));
  native.resolve();
  late.client.close();
  assert.equal((await measured).ok, false);
  assert.deepEqual(late.failures, []);
  cancelled(late);
});

test('delay serve throws before any probe and a rejected serve cancels the probe', async () => {
  const thrown = setup();
  await subscribe(thrown);
  const failed = await outcome(thrown.client.measureDelay(() => { throw new Error('serve failed'); }, false));
  assert.equal(failed.ok, false);
  assert(!thrown.sent.some(frame => frame.method === 'delay.test'));
  assert.deepEqual(thrown.failures, ['failed']);
  cancelled(thrown);

  const rejected = setup();
  await subscribe(rejected);
  const native = Promise.withResolvers();
  const measured = outcome(rejected.client.measureDelay(() => native.promise, false));
  const id = delayRequest(rejected);
  native.reject(new Error('serve failed'));
  assert.equal((await measured).ok, false);
  delayCancelled(rejected, id);
});

test('delay probe, traffic sample, and engine batches interleave without duplicate probes', async () => {
  const h = setup();
  await subscribe(h);
  const native = Promise.withResolvers();
  const measured = tracked(h.client.measureDelay(() => native.promise, false));
  const delayId = delayRequest(h);
  const traffic = h.client.sampleTraffic();
  const trafficId = trafficRequest(h);
  h.event({ sub: 7, seq: 1, data: [status()] });
  h.reply(trafficId, { sub: 14, snapshot: trafficSnapshot({ totalUp: 90, totalDown: 120 }) });
  assert.deepEqual(await traffic, { upload: 90, download: 120 });
  h.event({ sub: 7, seq: 2, data: [status({ faults: [] })] });
  h.reply(delayId, delayResult({ value: 1500 }));
  await flush();
  assert.equal(measured.done, false);
  native.resolve();
  assert.deepEqual(await measured.result, { ok: true, value: 1500 });
  assert.equal(h.sent.filter(frame => frame.method === 'delay.test').length, 1);
  assert.deepEqual(h.sent.filter(frame => frame.method === '$/credit').map(frame => frame.params),
    [{ sub: 7, n: 1 }, { sub: 7, n: 1 }]);
  assert.deepEqual(h.failures, []);
  h.client.close();
  cancelled(h, [trafficId, 5, 4, 2]);
});

function trafficSnapshot(overrides = {}) {
  return { up: 10, down: 20, totalUp: 30, totalDown: 40, ...overrides };
}

function trafficRequest(h) {
  const frame = h.sent.at(-1);
  assert(Number.isSafeInteger(frame.id));
  assert.deepEqual(frame, {
    jsonrpc: '2.0', id: frame.id, method: 'traffic.watch', params: { credit: 0, onlyProxy: true },
  });
  return frame.id;
}

function expectTrafficCleanup(h, id) {
  assert.deepEqual(h.sent.filter(f => f.method === '$/cancel' && f.params.id === id),
    [{ jsonrpc: '2.0', method: '$/cancel', params: { id } }]);
  assert(!h.sent.some(frame => frame.method === '$/credit'));
  assert.equal(h.x.timers.size, 0);
}

test('traffic requires all resident streams, rejects overlap and cancels each snapshot without credit', async () => {
  const h = setup();
  await assert.rejects(h.client.sampleTraffic());
  await watchConnections(h);
  const proxies = h.client.watchProxies();
  await assert.rejects(h.client.sampleTraffic());
  h.reply(5, { sub: 13, snapshot: selectorSnapshot() });
  await proxies;
  for (const id of [6, 7]) {
    const reading = h.client.sampleTraffic();
    await assert.rejects(h.client.sampleTraffic());
    assert.equal(trafficRequest(h), id);
    assert.equal(h.x.timers.size, 1);
    h.reply(id, { sub: id + 8, snapshot: trafficSnapshot({ totalUp: id * 200, totalDown: id * 300 }) });
    assert.deepEqual(await reading, { upload: id * 200, download: id * 300 });
    expectTrafficCleanup(h, id);
    assert.equal(h.closed, 0);
  }
  assert.deepEqual(h.failures, []);
  h.client.close();
  cancelled(h, [6, 7, 5, 4, 2]);
});

test('traffic rejects malformed replies, duplicate streams and invalid counters', async () => {
  const values = [null, [], {}, { sub: 14 }, { sub: 14, snapshot: [] }, { sub: 14, snapshot: null },
    { snapshot: trafficSnapshot() }];
  for (const sub of [0, -1, 1.5, '14', Number.MAX_SAFE_INTEGER + 1, 7, 12, 13]) {
    values.push({ sub, snapshot: trafficSnapshot() });
  }
  for (const field of ['up', 'down', 'totalUp', 'totalDown']) {
    for (const value of [undefined, -1, 1.5, '4', Number.MAX_SAFE_INTEGER + 1]) {
      values.push({ sub: 14, snapshot: trafficSnapshot({ [field]: value }) });
    }
  }
  for (const value of values) {
    const h = setup();
    await subscribe(h);
    const sample = h.client.sampleTraffic();
    h.reply(trafficRequest(h), value);
    await assert.rejects(sample);
    expectTrafficCleanup(h, 6);
    cancelled(h, [6, 5, 4, 2]);
  }
});

test('traffic cancels once on RPC error, timeout, in-flight close or cancel-send failure', async () => {
  for (const mode of ['error', 'timeout', 'stop', 'refuse', 'throw']) {
    const h = setup();
    await subscribe(h);
    h.setSend(frame => {
      if (frame.method !== '$/cancel' || frame.params.id !== 6) return true;
      if (mode === 'throw') throw new Error('send failed');
      return mode !== 'refuse';
    });
    const sample = outcome(h.client.sampleTraffic());
    const id = trafficRequest(h);
    if (mode === 'timeout') await h.x.advance(3000);
    else if (mode === 'stop') h.client.close();
    else if (mode === 'error') h.error(id);
    else h.reply(id, { sub: 14, snapshot: trafficSnapshot() });
    assert.equal((await sample).ok, false, mode);
    expectTrafficCleanup(h, id);
    h.client.close();
    cancelled(h, [6, 5, 4, 2]);
  }
});
