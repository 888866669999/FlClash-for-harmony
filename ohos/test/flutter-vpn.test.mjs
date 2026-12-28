import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { adapt } from '../flutter/project.mjs';
import { compile } from './ets.mjs';
import { prepareDevice, deviceHost } from './vpn/project.mjs';

const config = {};
compile('extension/ProbeConfig')(config);
const load = name => compile(new URL('../flutter/vpn/' + name + '.ets', import.meta.url));
const ability = load('CoreVpnExtensionAbility');
const endpoint = load('SystemEndpoint');
const entry = load('EntryAbility');
const id = '07460d0f-d637-43d2-bab3-fe6339487341';
const second = '22ba2acb-59e8-449b-8cf7-fb23098cbf48';
const flush = () => new Promise(resolve => setImmediate(resolve));
const context = { filesDir: '/private/files', cacheDir: '/private/cache', applicationInfo: { name: 'test.bundle' } };

function setup(options = {}) {
  const events = [], replies = [], stages = [], timers = new Map(), queue = [];
  let opened, seq = 0;
  const native = {
    listen(path) { assert.equal(path, context.filesDir); events.push('listen'); return !options.busy; },
    nextRequest: () => queue.shift(),
    pending() { events.push('mark'); return !options.lockFailed; },
    reply(text, socket) { replies.push([text, socket]); return text !== id + ':' + options.lose; },
    finish(text) { events.push(text ? 'receipt:' + text : 'unconfirmed'); return !!text; },
  };
  const vpn = {
    async generateVpnId() { events.push('generate'); return options.id ?? 'mine'; },
    async create(params) { opened = params; events.push('create'); return options.fd ?? 32; },
    async protect(fd) { events.push('protect:' + fd); await options.protect?.(); },
    async destroy(value) { events.push('destroy:' + value); await options.destroy?.(); },
  };
  const modules = {
    'libflclash_vpn.so': native,
    './ProbeConfig': config,
    '@kit.NetworkKit': { VpnExtensionAbility: class { context = context; }, vpnExtension: {
      createVpnConnection(c) { assert.equal(c, context); return vpn; },
      async stopVpnExtensionAbility(want) { events.push('stop:' + want.abilityName); },
    } },
    '@kit.PerformanceAnalysisKit': { hilog: {
      info: (...args) => stages.push(args), warn: (...args) => stages.push(args), error: (...args) => stages.push(args),
    } },
  };
  const host = {};
  endpoint(modules['./SystemEndpoint'] = {}, key => modules[key], undefined,
    (fn, ms) => { timers.set(++seq, { fn, ms }); return seq; }, key => timers.delete(key));
  ability(host, key => modules[key]);
  const make = (request = id) => {
    const app = new host.default();
    app.onCreate({parameters: {request}});
    return app;
  };
  const app = make(options.request);
  async function tick(ms = 10) {
    const item = [...timers].find(([, v]) => v.ms === ms);
    assert.ok(item, 'missing ' + ms + 'ms timer');
    timers.delete(item[0]);
    item[1].fn();
    await flush();
  }
  async function send(action, socket = -1, request = id) {
    queue.push({ text: request + ':' + action, socket });
    await tick();
  }
  async function attach() { await send('open'); await send('take'); }
  return { app, make, send, tick, events, timers, replies, stages, attach, get config() { return opened; } };
}

test('only the isolated ARM64 check adds a manual command and the system extension', () => {
  const read = n => readFileSync(new URL('../../' + n, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  const files = {}, deps = {};
  prepareDevice(read, (name, text) => { files[name] = text; }, adapt);
  assert.equal(files['lib/main.dart'], undefined);
  assert.match(files['lib/providers/actions/common.dart'], /checkSystemTunnel/);
  assert.match(files['lib/providers/actions/setup.dart'], /_setupScheduler.run/);
  assert.match(files['lib/providers/actions/setup.dart'], /!system.isOhos &&/);
  assert.doesNotMatch(files['lib/core/system_check.dart'], /new HarmonyBackend|HarmonyBackend\(|api.init\(/);
  assert.match(files['lib/core/system_check.dart'], /await port.authorize\(current\);\s+_require\(current\(\)\);/);
  assert.throws(() => prepareDevice(n => n.endsWith('/common.dart') ? '' : read(n), () => {}, adapt));
  deviceHost((from, to) => { files[to] = read(from); }, () => {}, deps);
  assert.deepEqual(Object.keys(deps), ['libflclash_vpn.so']);
  assert.match(files['entry/src/main/ets/extension/CoreVpnExtensionAbility.ets'], /extends VpnExtensionAbility/);
  assert.doesNotMatch(Object.values(files).join(''), /childProcessManager|libflclash_peer/);
});

test('extension diagnostics identify handoff stages without logging request or socket data', async () => {
  const x = setup();
  await x.send('ready');
  await x.attach();
  await x.send('protect', 12, second);
  await x.send('protect', 12);
  await x.send('protect', 13);
  await x.send('drop');
  x.app.onDestroy();
  assert.deepEqual(x.stages, [
    'extension.created', 'endpoint.listening', 'endpoint.ready', 'endpoint.opening', 'vpn.created',
    'endpoint.delivered', 'endpoint.protected', 'endpoint.protected', 'extension.destroyed',
  ].map(stage => [0, 'FlClashVpn', stage]));
});

test('diagnostics distinguish a missing request from a busy endpoint before opening the VPN', async () => {
  for (const [options, stage] of [
    [{ request: 'invalid' }, 'extension.invalid_request'], [{ busy: true }, 'endpoint.listen_failed'],
  ]) {
    const x = setup(options);
    await flush();
    assert.deepEqual(x.stages, [[0, 'FlClashVpn', 'extension.created'], [0, 'FlClashVpn', stage]]);
    assert(!x.events.includes('create'));
  }
});

test('liveness belongs to one request and never consumes or duplicates the offered descriptor', async () => {
  const x = setup();
  await x.send('alive', -1, second);
  await x.send('alive', 12);
  await x.send('alive');
  assert.deepEqual(x.replies, [['refused', -1], ['refused', -1], [id + ':alive', -1]]);
  assert.deepEqual(x.events, ['listen']);
  await x.send('open');
  await x.send('alive');
  assert.deepEqual(x.replies.at(-1), ['refused', -1]);
  await x.send('take');
  await x.send('alive');
  await x.send('take');
  assert.deepEqual(x.replies.slice(-2), [[id + ':alive', -1], ['refused', -1]]);
  await x.send('drop');
  assert.equal(x.timers.size, 0);
});

test('no permission, route, or descriptor is implied by a ready endpoint', async () => {
  const x = setup();
  for (const action of ['ready', 'open', 'take', 'drop']) await x.send(action, -1, second);
  await x.send('take');
  await x.send('protect', 9);
  await x.send('open', 9);
  assert.deepEqual(x.events, ['listen']);
  assert.deepEqual(x.replies, Array(7).fill(['refused', -1]));
  await x.send('ready');
  assert.deepEqual(x.replies.at(-1), [id + ':ready', -1]);
  await x.tick(30000);
  assert.deepEqual(x.events, ['listen', 'receipt:' + id + ':closed', 'stop:CoreVpnExtensionAbility']);
  assert.equal(x.timers.size, 0);
});

test('single route, one descriptor, protect each socket, then destroy before the receipt', async () => {
  const x = setup();
  x.make().onDestroy();
  await x.send('open');
  await x.send('issued');
  await x.send('open');
  await x.send('take');
  await x.send('take');
  await x.send('protect');
  await x.send('protect', 2);
  await x.send('protect', 12, second);
  await x.send('protect', 12);
  await x.send('protect', 13);
  await x.send('drop');
  assert.deepEqual(x.config, config.probeConfig('test.bundle', 'mine'));
  assert.equal(x.config.routes.length, 1);
  assert.equal(x.config.routes[0].isDefaultRoute, false);
  assert.deepEqual(x.config.trustedApplications, ['test.bundle']);
  assert.deepEqual(x.replies.filter(([, fd]) => fd >= 0), [[id + ':tun', 32]]);
  assert.deepEqual(x.replies.filter(([s]) => s.endsWith(':protected')), Array(2).fill([id + ':protected', -1]));
  assert.deepEqual(x.events, ['listen', 'mark', 'generate', 'create', 'protect:12', 'protect:13', 'destroy:mine',
    'receipt:' + id + ':closed', 'stop:CoreVpnExtensionAbility']);
  x.app.onDestroy();
  assert.equal(x.timers.size, 0);
});

for (const [name, options] of Object.entries({
  'bad UUID': { request: 'invalid' }, 'endpoint in use': { busy: true }, 'lock not durable': { lockFailed: true },
  'lost opening reply': { lose: 'opening' }, 'empty VPN ID': { id: ' ' },
})) test(name + ' never creates a VPN', async () => {
  const x = setup(options);
  if (x.timers.size) await x.send('open');
  await flush();
  assert.equal(x.timers.size, 0);
  assert(!x.events.includes('create'));
  assert.equal(x.events.at(-1), 'stop:CoreVpnExtensionAbility');
});

for (const fd of [-1, 0, 2, 4.5, 2147483648, NaN]) test('invalid TUN descriptor ' + fd + ' is never offered', async () => {
  const x = setup({fd});
  await x.send('open');
  assert(x.events.includes('destroy:mine'));
  assert.equal(x.timers.size, 0);
  assert(x.replies.every(([, descriptor]) => descriptor < 0));
});

test('extension destruction during create drains the returned connection without handing off', async () => {
  const gate = Promise.withResolvers();
  const x = setup({ fd: gate.promise });
  await x.send('open');
  x.app.onDestroy();
  assert(!x.events.includes('destroy:mine'));
  gate.resolve(22);
  await flush();
  assert.deepEqual(x.events.slice(-2), ['destroy:mine', 'receipt:' + id + ':closed']);
  assert.equal(x.timers.size, 0);
  assert(x.replies.every(([, descriptor]) => descriptor < 0));
});

for (const end of ['watchdog', 'revoke']) test(end + ' during protection removes VPN but retains FD until completion', async () => {
  const gate = Promise.withResolvers();
  const x = setup({protect: () => gate.promise});
  await x.attach();
  await x.send('protect', 19);
  if (end === 'watchdog') await x.tick(30000);
  else x.app.onDestroy();
  assert.equal(x.events.at(-1), 'destroy:mine');
  gate.resolve();
  await flush();
  assert.equal(x.events.filter(s => s.startsWith('destroy:')).length, 1);
  assert(x.events.includes('receipt:' + id + ':closed'));
  assert(!x.replies.some(([msg]) => msg.endsWith(':protected')));
  assert.equal(x.timers.size, 0);
});

for (const lost of ['tun', 'protected', 'draining']) test('lost ' + lost + ' receipt does not leave a tunnel', async () => {
  const x = setup({lose: lost});
  await x.attach();
  if (lost === 'protected') await x.send('protect', 11);
  if (lost === 'draining') await x.send('drop');
  assert(x.events.includes('destroy:mine'));
  assert.equal(x.timers.size, 0);
});

test('protection rejection and failed destroy cannot produce a success receipt', async () => {
  const reject = async () => { throw new Error(); };
  const x = setup({protect: reject, destroy: reject});
  await x.attach();
  await x.send('protect', 9);
  assert.deepEqual(x.events.slice(-3), ['destroy:mine', 'unconfirmed', 'stop:CoreVpnExtensionAbility']);
  assert(!x.replies.some(([msg]) => msg.endsWith(':protected')));
});

function host(canUse = true, start = async () => {}) {
  const callbacks = [], removed = [], launches = [], results = [], ids = [id, second];
  const api = {};
  const deps = {
    './SharedEntry': { default: class {
      context = context;
      onDestroy() {}
      onMethodCall(call, result) { result.success('shared:' + call.method); }
    } },
    '@kit.ArkTS': { util: { generateRandomUUID: () => ids.shift() } },
    '@kit.NetworkKit': { vpnExtension: {
      createVpnObserver: () => ({
        onAuthorizationResult: cb => callbacks.push(cb), offAuthorizationResult: cb => removed.push(cb),
      }),
      startVpnExtensionAbility: async want => { launches.push(want); await start(want); },
    } },
    '@kit.PerformanceAnalysisKit': { hilog: { info() {}, warn() {} } },
  };
  entry(api, key => deps[key], () => canUse);
  const instance = new api.default();
  const invoke = (method, request) => new Promise((resolve, reject) => instance.onMethodCall({
    method, argument: name => name === 'id' ? request : undefined,
  }, {
    success(value) { results.push([method, request, 'ok']); resolve(value); },
    error(code) { results.push([method, request, code]); reject(new Error(code)); },
    notImplemented: () => reject(new Error('unsupported')),
  }));
  return {invoke, instance, callbacks, removed, launches, results};
}

test('authorization is explicit, scoped and released across repeated starts', async () => {
  const h = host();
  assert.equal(await h.invoke('desktopLayout'), 'shared:desktopLayout');
  assert.deepEqual(await h.invoke('vpn.prepare'), ['/private/files/vpn', id, '/private/cache']);
  assert.deepEqual(h.launches, []);
  await assert.rejects(h.invoke('vpn.launch', second));
  await h.invoke('vpn.launch', id);
  await assert.rejects(h.invoke('vpn.launch', id));
  assert.deepEqual(h.launches, [{bundleName: 'test.bundle', abilityName: 'CoreVpnExtensionAbility', parameters: {request: id}}]);
  h.callbacks[0](false);
  assert.equal(await h.invoke('vpn.denied', id), true);
  await h.invoke('vpn.finish', id);
  assert.equal(h.removed[0], h.callbacks[0]);
  await h.invoke('vpn.prepare');
  await h.invoke('vpn.launch', second);
  h.callbacks[0](false);
  assert.equal(await h.invoke('vpn.denied', second), false);
  h.instance.onDestroy();
  assert.equal(h.removed[1], h.callbacks[1]);
  await assert.rejects(h.invoke('vpn.denied', second));
});

for (const action of ['deny', 'finish', 'destroy']) {
  test(action + ' resolves a pending launch once and ignores its late return during the next request', async () => {
    const pending = [];
    const h = host(true, () => new Promise(resolve => pending.push(resolve)));
    await h.invoke('vpn.prepare');
    const failed = assert.rejects(h.invoke('vpn.launch', id), /launch/);
    if (action === 'deny') h.callbacks[0](false);
    else if (action === 'destroy') h.instance.onDestroy();
    else await h.invoke('vpn.finish', id);
    await flush();
    const launches = () => h.results.filter(([method]) => method === 'vpn.launch');
    assert.deepEqual(launches(), [['vpn.launch', id, 'launch']]);
    await failed;
    if (action === 'deny') {
      h.callbacks[0](true);
      assert.equal(await h.invoke('vpn.denied', id), true);
      await h.invoke('vpn.finish', id);
    }
    assert.deepEqual(h.removed, [h.callbacks[0]]);
    if (action === 'destroy') {
      pending[0]();
      await flush();
      assert.equal(launches().length, 1);
      return;
    }
    await h.invoke('vpn.prepare');
    const next = h.invoke('vpn.launch', second);
    h.callbacks[1](true);
    h.callbacks[0](false);
    pending[0]();
    await flush();
    assert.equal(launches().length, 1);
    pending[1]();
    await next;
    assert.deepEqual(launches()[1], ['vpn.launch', second, 'ok']);
    assert.equal(await h.invoke('vpn.denied', second), false);
    await h.invoke('vpn.finish', second);
  });
}

test('an authorization grant cannot replace a failed system launch', async () => {
  const h = host(true, async () => { throw new Error('start failed'); });
  await h.invoke('vpn.prepare');
  const failed = assert.rejects(h.invoke('vpn.launch', id), /launch/);
  h.callbacks[0](true);
  await failed;
  await h.invoke('vpn.finish', id);
  assert.deepEqual(h.removed, [h.callbacks[0]]);
});

test('unsupported devices do not launch an extension', async () => {
  const h = host(false);
  await h.invoke('vpn.prepare');
  await assert.rejects(h.invoke('vpn.launch', id));
  assert.deepEqual(h.launches, []);
});
