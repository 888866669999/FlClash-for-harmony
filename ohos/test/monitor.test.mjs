import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { sandbox } from './service-fixture.mjs';

const version = 'test-version';
const requiredMethods = [
  'core.init', 'config.validate', 'config.apply', 'config.general', 'rule.list',
  'core.stats', 'engine.state', 'engine.start', 'tun.start', 'tun.stop', 'engine.stop',
  'network.update',
];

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
