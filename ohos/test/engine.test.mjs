import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compile } from './ets.mjs';

const schema = JSON.parse(readFileSync(new URL('../../concord/schema/api.json', import.meta.url)));
const methods = schema.methods.map(entry => entry.name);
const loadClient = compile('extension/CoreClient');
const loadConfig = compile('extension/Configuration');
const loadCheck = compile('extension/EngineCheck');
const loadProbeConfig = compile('extension/ProbeConfig');
const loadSystem = compile('extension/SystemTunnel');
const cache = '/private/缓存 "1"';
const home = `${cache}/core-probe`;
const path = `${home}/reject.yaml`;
const expected = [
  'core.hello', 'core.init', 'config.validate', 'config.apply', 'config.general', 'rule.list',
  'engine.state', 'engine.start', 'engine.state', 'tun.start', 'engine.state', 'tun.stop', 'engine.stop', 'engine.state',
];
const systemExpected = [
  'core.hello', 'core.init', 'config.validate', 'config.apply', 'config.general', 'rule.list',
  'engine.state', 'engine.start', 'engine.state', 'tun.start', 'core.stats', 'core.stats',
  'engine.state', 'tun.stop', 'engine.stop', 'engine.state',
];

function tunStats(rxPackets, tcpAccepted) {
  return { rxPackets, tcpAccepted, txErrors: 0, tcpRefused: 0, rxDropped: 0 };
}

function proxyRoutes(port) {
  return `proxies:
  - {name: LOCAL-CHECK, type: http, server: 127.0.0.1, port: ${port}}
rules:
  - IP-CIDR,192.0.2.2/32,LOCAL-CHECK,no-resolve
  - MATCH,REJECT
`;
}

function setup({
  intercept, shortWrite = false, adopt = () => 42, echo, system,
  proxyPort = 20808, prepareProxyError, proxyFd = 36, checkProxyError,
} = {}) {
  const requests = [], stages = [], files = [], sessions = [], packets = [], proxyOutcomes = [];
  let active = true, state = 'created';
  let prepareProxyCalls = 0, checkProxyCalls = 0, statsCalls = 0;
  const fs = {
    OpenMode: { CREATE: 1, WRITE_ONLY: 2, TRUNC: 4 },
    async access(name) { assert.equal(name, home); return files.length > 0; },
    async mkdir(name) { assert.equal(name, home); },
    async open(name, flags) {
      assert.equal(name, path);
      assert.equal(flags, 7);
      const file = { fd: 3 };
      files.push(file);
      return file;
    },
    async write(fd, yaml) {
      assert.equal(fd, 3);
      files.at(-1).yaml = yaml;
      return shortWrite ? yaml.length - 1 : Buffer.byteLength(yaml);
    },
    async close(file) { assert.equal(file, files.at(-1)); file.closed = true; },
  };
  function respond({ method, params }) {
    switch (method) {
      case 'core.hello':
        assert.deepEqual(params, { protocol: { min: 1, max: 1 }, client: { name: 'FlClash', version: '1.2.3' } });
        prepareProxyCalls = 0;
        checkProxyCalls = 0;
        statsCalls = 0;
        proxyOutcomes.length = 0;
        return {
          protocol: 1, engine: { state }, methods: [...methods],
          platform: { os: 'ohos', privileged: false, capabilities: ['host.protect', 'tun.inherited'] },
        };
      case 'core.init': assert.deepEqual(params, { home }); return {};
      case 'config.validate': assert.deepEqual(params, { profile: { path } }); return { issues: [] };
      case 'config.apply':
        assert.deepEqual(params, { source: { whole: { path } } });
        state = 'configured';
        return { warnings: [] };
      case 'config.general':
        return {
          port: 0, socksPort: 0, redirPort: 0, tproxyPort: 0, mixedPort: 0, allowLan: false,
          mode: 'rule', geoAutoUpdate: false, tun: { enable: false },
        };
      case 'rule.list':
        return { rules: system ? [
          { type: 'IPCIDR', payload: '192.0.2.2/32', target: 'LOCAL-CHECK' },
          { type: 'Match', target: 'REJECT' },
        ] : [{ type: 'Match', target: 'REJECT' }] };
      case 'core.stats': {
        assert(system, 'core.stats requested without a system tunnel');
        assert.deepEqual(params, { view: 'detail' });
        ++statsCalls;
        if (statsCalls === 1) {
          assert.equal(stages.at(-1), 'extension.vpn_protected');
          assert.equal(checkProxyCalls, 0);
          return { tun: tunStats(0, 0) };
        }
        assert.equal(statsCalls, 2);
        assert.equal(stages.at(-1), 'extension.proxy_protected');
        assert.equal(checkProxyCalls, 1);
        assert.deepEqual(proxyOutcomes, [true]);
        return { tun: tunStats(1, 1) };
      }
      case 'engine.state': assert.deepEqual(params, { credit: 0 }); return { sub: requests.length, snapshot: { state } };
      case 'engine.start': state = 'running'; return {};
      case 'tun.start':
        assert.equal(state, 'running');
        assert.deepEqual(params, { source: { kind: 'inherited', handle: 42 }, mtu: 1400, address: ['192.0.2.1/30'], dns: [] });
        return {};
      case 'tun.stop':
      case 'engine.stop': state = 'configured'; return {};
      default: throw new Error(`Unexpected method ${method}`);
    }
  }
  const bridge = {
    version: '1.2.3',
    open() {
      const session = { closed: false, id: 0 };
      sessions.push(session);
      return {
        async request(message) {
          assert(!session.closed);
          const req = JSON.parse(message);
          assert.equal(req.jsonrpc, '2.0');
          assert.equal(req.id, ++session.id);
          requests.push(req.method);
          const reply = { jsonrpc: '2.0', id: req.id, result: respond(req) };
          await intercept?.(req.method, reply, requests.length);
          return JSON.stringify(reply);
        },
        route() { assert(!session.closed); return system.route(); },
        openSocket() { assert(!session.closed); return system.openSocket(); },
        checkProtection() { assert(!session.closed); return system.checkProtection(); },
        prepareProxy() {
          assert(!session.closed);
          assert.equal(requests.at(-1), 'core.hello', 'prepareProxy must follow core.hello');
          assert.equal(session.id, 1, 'prepareProxy must precede core.init');
          ++prepareProxyCalls;
          assert.equal(prepareProxyCalls, 1, 'prepareProxy called more than once');
          if (prepareProxyError) throw prepareProxyError;
          return proxyPort;
        },
        checkProxy(protect) {
          assert(!session.closed);
          ++checkProxyCalls;
          assert.equal(checkProxyCalls, 1, 'checkProxy called more than once');
          assert.equal(requests.at(-1), 'core.stats', 'checkProxy must follow core.stats');
          assert.equal(statsCalls, 1, 'checkProxy must follow the first core.stats');
          assert.equal(typeof protect, 'function');
          if (checkProxyError) return Promise.reject(checkProxyError);
          return new Promise((resolve, reject) => {
            let completed = false;
            protect(proxyFd, ok => {
              assert(!completed, 'Proxy protect callback completed twice');
              completed = true;
              assert.equal(typeof ok, 'boolean');
              proxyOutcomes.push(ok);
              if (ok === true) resolve();
              else reject(new Error('Proxy protection was not confirmed'));
            });
          });
        },
        adoptTunnel(fd) {
          assert(!session.closed);
          assert.equal(state, 'running');
          assert.equal(fd, 35);
          packets.push('duplicate');
          return adopt();
        },
        prepareLoopback() {
          assert(!session.closed);
          assert.equal(state, 'running');
          packets.push('adopt');
          return adopt();
        },
        async checkLoopback() {
          assert(!session.closed);
          assert.equal(requests.at(-1), 'tun.start');
          packets.push('echo');
          await echo?.();
        },
        close() { assert(!session.closed); session.closed = true; },
      };
    },
  };
  const core = {}, check = {};
  loadClient(core, key => { assert.equal(key, 'libflclash_bridge.so'); return { default: bridge }; });
  const log = (_, tag, marker, stage) => {
    assert.equal(tag, 'CoreProbe');
    stages.push(stage ?? marker);
  };
  const modules = {
    './CoreClient': core,
    '@kit.CoreFileKit': { fileIo: fs },
    '@kit.PerformanceAnalysisKit': { hilog: { info: log, error: log } },
  };
  const api = {};
  modules['@kit.NetworkKit'] = { vpnExtension: { createVpnConnection(ctx) {
    assert.equal(ctx, system.context);
    return system;
  } } };
  const probe = {};
  loadProbeConfig(probe, key => modules[key]);
  loadSystem(api, key => key === './ProbeConfig' ? probe : modules[key], undefined, fn => queueMicrotask(fn));
  const tunnel = system && new api.SystemTunnel(system.context, () => active);
  loadConfig(modules['./Configuration'] = {}, key => modules[key]);
  loadCheck(check, key => modules[key]);
  return {
    requests, files, sessions, stages, packets, EngineCheck: check.EngineCheck,
    get proxyCalls() { return prepareProxyCalls; },
    get checkProxyCalls() { return checkProxyCalls; },
    get proxyOutcomes() { return proxyOutcomes; },
    get statsCalls() { return statsCalls; },
    tunnel, run: () => new check.EngineCheck(() => active).run(cache, tunnel),
    cancel() { active = false; },
    closed() {
      assert(sessions.length > 0 && sessions.every(item => item.closed));
      assert(files.every(item => item.closed));
    },
  };
}

function trackRouteWaits(x, system, onOriginal) {
  const waits = [];
  const waitForRoute = x.tunnel.waitForRoute.bind(x.tunnel);
  x.tunnel.waitForRoute = async (client, route) => {
    waits.push({ route, destroyed: system.destroyCalls });
    if (route === 'original' && onOriginal) return onOriginal();
    await waitForRoute(client, route);
  };
  return waits;
}

test('one session loads only the reject profile, checks a local packet and stops both services', async () => {
  const x = setup();
  await x.run();
  assert.deepEqual(x.requests, expected);
  assert.deepEqual(x.packets, ['adopt', 'echo']);
  assert.deepEqual(x.stages, [
    'hello.start', 'hello.verified', 'extension.configured', 'extension.running', 'extension.tun_started',
    'extension.loopback', 'extension.tun_stopped', 'extension.stopped',
  ]);
  assert.equal(x.sessions.length, 1);
  assert.equal(x.proxyCalls, 0);
  assert.equal(x.checkProxyCalls, 0);
  assert.equal(x.statsCalls, 0);
  assert.match(x.files[0].yaml, /\nrules:\n  - MATCH,REJECT\n$/);
  assert.doesNotMatch(x.files[0].yaml, /https?:|providers:|proxies:|listen:|enable: true/);
  x.closed();
  await x.run();
  assert.deepEqual(x.requests, expected.concat(expected));
  x.closed();
});

test('a short profile write closes the file and never initializes or starts the core', async () => {
  const x = setup({ shortWrite: true });
  await assert.rejects(x.run());
  assert.deepEqual(x.requests, ['core.hello']);
  x.closed();
});

for (const [label, method, change] of [
  ['wrong ID', 'core.hello', r => r.id++],
  ['wrong protocol', 'core.hello', r => r.result.protocol++],
  ['wrong platform', 'core.hello', r => r.result.platform.os = 'android'],
  ['privileged core', 'core.hello', r => r.result.platform.privileged = true],
  ['no protect support', 'core.hello', r => r.result.platform.capabilities = ['tun.inherited']],
  ['no inherited TUN', 'core.hello', r => r.result.platform.capabilities = ['host.protect']],
  ['missing method', 'core.hello', r => r.result.methods = r.result.methods.filter(m => m !== 'rule.list')],
  ['already running', 'core.hello', r => r.result.engine.state = 'running'],
  ['null result', 'core.init', r => r.result = null],
  ['array result', 'core.init', r => r.result = []],
  ['validation issues', 'config.validate', r => r.result.issues.push({})],
  ['apply warnings', 'config.apply', r => r.result.warnings.push({})],
  ['RPC error', 'config.apply', r => r.error = { code: -1 }],
  ['fallback', 'config.general', r => r.result.fellBack = true],
  ['invalid fallback flag', 'config.general', r => r.result.fellBack = null],
  ['listener', 'config.general', r => r.result.port = 7777],
  ['TUN enabled', 'config.general', r => r.result.tun.enable = true],
  ['LAN enabled', 'config.general', r => r.result.allowLan = true],
  ['wrong mode', 'config.general', r => r.result.mode = 'direct'],
  ['unexpected rule', 'rule.list', r => r.result.rules[0].target = 'DIRECT'],
  ['extra rule', 'rule.list', r => r.result.rules.push({})],
  ['configuration fault', 'engine.state', r => r.result.snapshot.faults = [{}]],
]) {
  test(`refuses ${label} before startup`, async () => {
    const x = setup({ intercept: (name, reply) => { if (name === method) change(reply); } });
    await assert.rejects(x.run());
    assert.deepEqual(x.requests, expected.slice(0, expected.indexOf(method) + 1));
    x.closed();
  });
}

test('explicit false fallback and empty faults are valid', async () => {
  const x = setup({ intercept(method, reply) {
    if (method === 'config.general') reply.result.fellBack = false;
    if (method === 'engine.state') reply.result.snapshot.faults = [];
  } });
  await x.run();
  x.closed();
});

const through = method => expected.slice(0, expected.indexOf(method) + 1);
const stopEngine = ['engine.stop', 'engine.state'];
const stopBoth = ['tun.stop', ...stopEngine];

for (const [label, after, change] of [
  ['start error', 'engine.start', r => r.error = {}],
  ['engine never ran', 'running', r => r.result.snapshot.state = 'configured'],
  ['running with faults', 'running', r => r.result.snapshot.faults = [{}]],
  ['malformed faults', 'running', r => r.result.snapshot.faults = null],
  ['TUN start error', 'tun.start', r => r.error = {}],
  ['TUN fault', 'echo', r => r.result.snapshot.faults = [{}]],
  ['TUN stop error', 'tun.stop', r => r.error = {}],
  ['stop error', 'engine.stop', r => r.error = {}],
  ['still running', 'stopped', r => r.result.snapshot.state = 'running'],
]) {
  test(`attempts shutdown and cannot report success on ${label}`, async () => {
    const snapshots = ['configured', 'running', 'echo', 'stopped'];
    const x = setup({ intercept(method, reply) {
      if ((method === 'engine.state' ? snapshots.shift() : method) === after) change(reply);
    } });
    await assert.rejects(x.run());
    assert.equal(x.requests.filter(m => m === 'engine.stop').length, 1);
    if (x.packets.includes('adopt')) {
      assert.equal(x.requests.filter(m => m === 'tun.stop').length, 1);
      assert(x.requests.indexOf('tun.stop') < x.requests.indexOf('engine.stop'));
    }
    if (after === 'tun.start') assert.deepEqual(x.packets, ['adopt']);
    x.closed();
  });
}

for (const handle of [0, -1, 1.5, 2 ** 53, NaN, '42', null]) {
  test(`invalid inherited handle (${typeof handle} ${handle}) clears unclaimed descriptors`, async () => {
    const x = setup({ adopt: () => handle });
    await assert.rejects(x.run());
    assert.deepEqual(x.requests, expected.slice(0, expected.indexOf('tun.start')).concat(stopBoth));
    assert.deepEqual(x.packets, ['adopt']);
    x.closed();
  });
}

for (const stage of ['adopt', 'echo']) {
  test(`${stage} failure preserves the RPC session for cleanup`, async () => {
    const x = setup({ [stage]() { throw new Error('probe failed'); } });
    await assert.rejects(x.run());
    assert.equal(x.sessions.length, 1);
    assert.deepEqual(x.requests.slice(-3), stopBoth);
    assert(!x.stages.includes('extension.loopback'));
    x.closed();
  });
}

for (const [when, recovery] of [
  ['engine.start', ['core.hello', ...stopEngine]],
  ['tun.start', ['core.hello', 'tun.stop', 'core.hello', ...stopEngine]],
  ['tun.stop', ['core.hello', 'tun.stop', 'core.hello', ...stopEngine]],
  ['engine.stop', ['core.hello', ...stopEngine]],
]) {
  test(`a lost ${when} reply re-handshakes for cleanup only and does not pass`, async () => {
    let lost = false;
    const x = setup({ intercept(method) {
      if (method === when && !lost) {
        lost = true;
        throw new Error('timeout');
      }
    } });
    await assert.rejects(x.run());
    assert.deepEqual(x.requests, through(when).concat(recovery));
    x.closed();
  });
}

for (const [when, cleanup] of [
  ['config.apply', []], ['engine.start', stopEngine], ['tun.start', stopBoth],
  ['echo', stopBoth], ['tun.stop', stopEngine], ['engine.stop', ['engine.state']],
]) {
  test(`destruction during ${when} blocks late progress and concurrent retry`, async () => {
    const pending = Promise.withResolvers(), started = Promise.withResolvers();
    const wait = method => { if (method === when) { started.resolve(); return pending.promise; } };
    const x = setup({ intercept: wait, echo: () => wait('echo') });
    const first = x.run();
    await started.promise;
    await assert.rejects(x.run());
    x.cancel();
    pending.resolve();
    await assert.rejects(first);
    const prefix = through(when === 'echo' ? 'tun.start' : when);
    assert.deepEqual(x.requests, prefix.concat(cleanup));
    if (when === 'tun.start') assert.deepEqual(x.packets, ['adopt']);
    x.closed();
  });
}

function simulatedVpn(options = {}) {
  const name = 'test.bundle';
  const protectProxy = options.protectProxy;
  return {
    context: { applicationInfo: { name } },
    events: [], connected: false, protected: false, protectCalls: [], destroyCalls: 0,
    async generateVpnId() { this.events.push('id'); return 'owned'; },
    async create(config) {
      this.events.push('create');
      assert.deepEqual(config, {
        vpnId: 'owned', trustedApplications: [name], isBlocking: false, mtu: 1400,
        isIPv4Accepted: true, isIPv6Accepted: false, dnsAddresses: [],
        addresses: [{ address: { address: '192.0.2.1', family: 1 }, prefixLength: 30 }],
        routes: [{
          interface: '', destination: { address: { address: '192.0.2.2', family: 1 }, prefixLength: 32 },
          gateway: { address: '0.0.0.0', family: 1 }, hasGateway: false, isDefaultRoute: false,
        }],
      });
      this.connected = true;
      return 35;
    },
    route() { return this.connected ? 'tunnel' : 'original'; },
    openSocket() { this.events.push('socket'); return 25; },
    async protect(fd) {
      this.protectCalls.push(fd);
      assert(this.connected);
      assert(fd === 25 || fd === 36, `Unexpected protected descriptor ${String(fd)}`);
      if (fd === 25) {
        assert(!this.protected);
        this.events.push('protect');
        this.protected = true;
        return;
      }
      this.events.push('proxy-protect');
      await protectProxy?.call(this, fd);
    },
    checkProtection() { this.events.push('compare'); return this.protected; },
    async destroy(...args) {
      assert.deepEqual(args, ['owned']);
      assert(this.connected);
      this.events.push('destroy');
      ++this.destroyCalls;
      this.connected = false;
    },
    ...options,
  };
}

test('system TUN transfers only a duplicate, verifies the local proxy and restores the original route', async () => {
  const local = setup();
  await local.run();
  const system = simulatedVpn();
  const x = setup({ system, proxyPort: 21777 });
  await x.run();
  await x.tunnel.destroy();
  assert(!x.tunnel.owned);
  assert.deepEqual(x.requests, systemExpected);
  assert.deepEqual(x.packets, ['duplicate']);
  assert.deepEqual(system.events, ['id', 'create', 'socket', 'protect', 'compare', 'proxy-protect', 'destroy']);
  assert.deepEqual(system.protectCalls, [25, 36]);
  assert.deepEqual(x.proxyOutcomes, [true]);
  assert.equal(x.proxyCalls, 1);
  assert.equal(x.checkProxyCalls, 1);
  assert.equal(x.statsCalls, 2);
  assert.equal(x.files.length, 1);
  assert.equal(local.files.length, 1);
  const base = local.files[0].yaml;
  assert.equal(x.files[0].yaml, base.replace(/rules:\n  - MATCH,REJECT\n$/, proxyRoutes(21777)));
  assert.deepEqual(x.stages.slice(4), [
    'extension.vpn_created', 'extension.tun_started', 'extension.vpn_routed', 'extension.vpn_protected',
    'extension.proxy_protected', 'extension.proxy_verified', 'extension.vpn_verified',
    'extension.tun_stopped', 'extension.stopped', 'extension.vpn_destroyed', 'extension.vpn_restored',
  ]);
  x.closed();
  local.closed();
});

for (const port of [1024, 65535]) {
  test(`system proxy accepts the ${port} port bound`, async () => {
    const system = simulatedVpn();
    const x = setup({ system, proxyPort: port });
    await x.run();
    assert(x.files[0].yaml.endsWith(proxyRoutes(port)));
    assert.deepEqual(system.protectCalls, [25, 36]);
    assert.deepEqual(x.proxyOutcomes, [true]);
    assert(!x.tunnel.owned);
    x.closed();
  });
}

for (const [label, port] of [
  ['below range', 1023], ['above range', 65536], ['fractional', 1024.5],
  ['NaN', Number.NaN], ['infinite', Number.POSITIVE_INFINITY], ['string', '1024'], ['null', null],
]) {
  test(`system proxy rejects a ${label} port before initialization`, async () => {
    const system = simulatedVpn();
    const x = setup({ system, proxyPort: port });
    await assert.rejects(x.run());
    assert.deepEqual(x.requests, ['core.hello']);
    assert.equal(x.proxyCalls, 1);
    assert.equal(x.files.length, 0);
    assert(!x.tunnel.owned);
    assert.equal(system.destroyCalls, 0);
    x.closed();
  });
}

test('system proxy preparation failure closes the session before initialization', async () => {
  const system = simulatedVpn();
  const x = setup({ system, prepareProxyError: new Error('no proxy port') });
  await assert.rejects(x.run());
  assert.deepEqual(x.requests, ['core.hello']);
  assert.equal(x.proxyCalls, 1);
  assert.equal(x.files.length, 0);
  x.closed();
});

test('system profile short write closes the file and never initializes the core', async () => {
  const system = simulatedVpn();
  const x = setup({ system, shortWrite: true });
  await assert.rejects(x.run());
  assert.deepEqual(x.requests, ['core.hello']);
  assert.equal(x.proxyCalls, 1);
  assert.equal(x.files.length, 1);
  assert(x.files[0].closed);
  assert(!x.tunnel.owned);
  x.closed();
});

for (const [label, change] of [
  ['wrong proxy rule type', r => { r.result.rules[0].type = 'DOMAIN'; }],
  ['wrong proxy rule payload', r => { r.result.rules[0].payload = '192.0.2.3/32'; }],
  ['wrong proxy rule target', r => { r.result.rules[0].target = 'DIRECT'; }],
  ['disabled proxy rule', r => { r.result.rules[0].disabled = true; }],
  ['missing proxy rule', r => { r.result.rules.shift(); }],
  ['reordered rules', r => { r.result.rules.reverse(); }],
  ['wrong fallback type', r => { r.result.rules[1].type = 'MATCH'; }],
  ['wrong fallback target', r => { r.result.rules[1].target = 'DIRECT'; }],
  ['disabled fallback rule', r => { r.result.rules[1].disabled = true; }],
  ['extra rule', r => { r.result.rules.push({ type: 'Match', target: 'REJECT' }); }],
]) {
  test(`system refuses ${label} before startup`, async () => {
    const system = simulatedVpn();
    const x = setup({ system, intercept: (name, reply) => { if (name === 'rule.list') change(reply); } });
    await assert.rejects(x.run());
    assert.deepEqual(x.requests, through('rule.list'));
    assert.equal(x.proxyCalls, 1);
    assert(!x.requests.includes('engine.start'));
    assert(!x.tunnel.owned);
    assert.equal(system.destroyCalls, 0);
    x.closed();
  });
}

for (const [label, overrides, created] of [
  ['missing bundle', { context: { applicationInfo: { name: '' } } }, false],
  ['no original route', { route: () => 'unknown' }, false],
  ['conflict on existing route', { route: () => 'tunnel' }, false],
  ['missing VPN id', { generateVpnId: async () => '' }, false],
  ['create rejected', { async create() { throw new Error('another VPN'); } }, false],
  ['bad descriptor', { async create() { this.connected = true; return -1; } }, true],
  ['VPN route not installed', { route: () => 'original' }, true],
  ['socket creation failed', { openSocket: () => -1 }, true],
  ['protect rejected', { async protect() { throw new Error('denied'); } }, true],
  ['protected fd still routed', { checkProtection: () => false }, true],
  ['other sockets protected too', { route() { return this.connected && !this.protected ? 'tunnel' : 'original'; } }, true],
  ['original route not restored', { route() { return this.connected || this.protected ? 'tunnel' : 'original'; } }, true],
]) {
  test(`system check fails on ${label} and releases only its own VPN`, async () => {
    const system = simulatedVpn(overrides);
    const x = setup({ system });
    await assert.rejects(x.run());
    assert(!x.tunnel.owned);
    assert.equal(system.events.filter(e => e === 'destroy').length, created ? 1 : 0);
    assert.deepEqual(x.requests.slice(-2), stopEngine);
    assert(!x.packets.includes('echo'));
    x.closed();
  });
}

test('system proxy accepts a stable pre-existing drop count, not drops during transfer', async () => {
  const system = simulatedVpn();
  const x = setup({ system, intercept(method, reply) {
    if (method !== 'core.stats') return;
    reply.result.tun.rxPackets += 3;
    reply.result.tun.rxDropped = 3;
  } });
  await x.run();
  assert.equal(x.statsCalls, 2);
  assert(x.stages.includes('extension.proxy_verified'));
  assert.equal(system.destroyCalls, 1);
  x.closed();
});

test('ordinary system check rejects when the original route is not confirmed', async () => {
  const system = simulatedVpn();
  const x = setup({ system });
  const waits = trackRouteWaits(x, system, () => { throw new Error('Unexpected route'); });
  await assert.rejects(x.run(), /Core check failed/);
  assert.deepEqual(waits, [
    { route: 'tunnel', destroyed: 0 },
    { route: 'original', destroyed: 1 },
  ]);
  assert.equal(system.destroyCalls, 1);
  assert(!x.stages.includes('extension.vpn_restored'));
  assert(!x.tunnel.owned);
  x.closed();
});

const statsErrors = [
  ['first missing tun', 'first', r => { delete r.result.tun; }],
  ['first negative rxPackets', 'first', r => { r.result.tun.rxPackets = -1; }],
  ['first fractional rxPackets', 'first', r => { r.result.tun.rxPackets = 1.5; }],
  ['first unsafe rxPackets', 'first', r => { r.result.tun.rxPackets = Number.MAX_SAFE_INTEGER + 1; }],
  ['first negative tcpAccepted', 'first', r => { r.result.tun.tcpAccepted = -1; }],
  ['first fractional tcpAccepted', 'first', r => { r.result.tun.tcpAccepted = 1.5; }],
  ['first unsafe tcpAccepted', 'first', r => { r.result.tun.tcpAccepted = Number.MAX_SAFE_INTEGER + 1; }],
  ['first missing rxDropped', 'first', r => { delete r.result.tun.rxDropped; }],
  ['first stats RPC error', 'first', r => { r.error = {}; }],
  ['second missing tun', 'second', r => { delete r.result.tun; }],
  ['second rxPackets did not grow', 'second', r => { r.result.tun.rxPackets = 0; }],
  ['second fractional rxPackets', 'second', r => { r.result.tun.rxPackets = 1.5; }],
  ['second unsafe rxPackets', 'second', r => { r.result.tun.rxPackets = Number.MAX_SAFE_INTEGER + 1; }],
  ['second tcpAccepted did not increment', 'second', r => { r.result.tun.tcpAccepted = 0; }],
  ['second tcpAccepted grew by two', 'second', r => { r.result.tun.tcpAccepted = 2; }],
  ['second fractional tcpAccepted', 'second', r => { r.result.tun.tcpAccepted = 1.5; }],
  ['second unsafe tcpAccepted', 'second', r => { r.result.tun.tcpAccepted = Number.MAX_SAFE_INTEGER + 1; }],
  ['second stats RPC error', 'second', r => { r.error = {}; }],
];
for (const snapshot of ['first', 'second']) {
  for (const value of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1, '0']) {
    statsErrors.push([`${snapshot} invalid rxDropped ${value}`, snapshot, r => { r.result.tun.rxDropped = value; }]);
  }
}
statsErrors.push(
  ['drop count decreased', 'first', r => { r.result.tun.rxDropped = 1; }],
  ['drop count increased', 'second', r => { r.result.tun.rxDropped = 1; }],
);
for (const field of ['txErrors', 'tcpRefused']) {
  statsErrors.push(
    [`first nonzero ${field}`, 'first', r => { r.result.tun[field] = 1; }],
    [`second nonzero ${field}`, 'second', r => { r.result.tun[field] = 1; }],
  );
}
for (const [label, snapshot, change] of statsErrors) {
  test(`system stats rejects ${label} and cleans up`, async () => {
    const system = simulatedVpn();
    let stats = 0;
    const x = setup({ system, intercept(method, reply) {
      if (method === 'core.stats' && ++stats === (snapshot === 'first' ? 1 : 2)) change(reply);
    } });
    await assert.rejects(x.run());
    assert.equal(x.statsCalls, x.checkProxyCalls + 1);
    if (snapshot === 'second') {
      assert.equal(x.statsCalls, 2);
      assert.equal(x.checkProxyCalls, 1);
      assert(x.stages.includes('extension.proxy_protected'));
    }
    assert.equal(x.proxyCalls, 1);
    assert.deepEqual(x.proxyOutcomes, x.checkProxyCalls ? [true] : []);
    assert.deepEqual(system.protectCalls, x.checkProxyCalls ? [25, 36] : [25]);
    assert(x.stages.includes('extension.vpn_protected'));
    assert(!x.stages.includes('extension.proxy_verified'));
    assert(!x.stages.includes('extension.vpn_verified'));
    assert.deepEqual(x.requests, through('tun.start').concat(
      Array(x.statsCalls).fill('core.stats'), stopBoth,
    ));
    assert.equal(system.destroyCalls, 1);
    assert(x.stages.includes('extension.vpn_restored'));
    assert(!x.tunnel.owned);
    x.closed();
  });
}

test('system proxy protect failure still verifies the original route and cleans up', async () => {
  const system = simulatedVpn({ protectProxy: async () => { throw new Error('denied'); } });
  const x = setup({ system });
  const waits = trackRouteWaits(x, system);
  await assert.rejects(x.run());
  assert.deepEqual(x.proxyOutcomes, [false]);
  assert.deepEqual(system.protectCalls, [25, 36]);
  assert.deepEqual(x.requests, through('tun.start').concat(['core.stats'], stopBoth));
  assert.deepEqual(waits, [
    { route: 'tunnel', destroyed: 0 },
    { route: 'original', destroyed: 1 },
  ]);
  assert(x.stages.includes('extension.vpn_protected'));
  assert(x.stages.includes('extension.vpn_restored'));
  assert.equal(x.stages.at(-1), 'proxy');
  assert(!x.stages.includes('extension.proxy_protected'));
  assert(!x.stages.includes('extension.proxy_verified'));
  assert(!x.stages.includes('extension.vpn_verified'));
  assert.equal(system.destroyCalls, 1);
  assert(!x.tunnel.owned);
  x.closed();
});

for (const fd of [0, -1, 1.5, 2 ** 31, '36', null]) {
  test(`system proxy rejects invalid descriptor ${String(fd)} (${typeof fd}) without protecting it`, async () => {
    const system = simulatedVpn();
    const x = setup({ system, proxyFd: fd });
    await assert.rejects(x.run());
    assert.deepEqual(x.proxyOutcomes, [false]);
    assert.deepEqual(system.protectCalls, [25]);
    assert.deepEqual(x.requests, through('tun.start').concat(['core.stats'], stopBoth));
    assert(x.stages.includes('extension.vpn_protected'));
    assert(!x.stages.includes('extension.proxy_protected'));
    assert(!x.stages.includes('extension.proxy_verified'));
    assert(!x.stages.includes('extension.vpn_verified'));
    assert.equal(system.destroyCalls, 1);
    assert(!x.tunnel.owned);
    x.closed();
  });
}

test('native proxy check rejection fails without a callback result and cleans up', async () => {
  const system = simulatedVpn();
  const x = setup({ system, checkProxyError: new Error('timeout') });
  await assert.rejects(x.run());
  assert.equal(x.checkProxyCalls, 1);
  assert.deepEqual(x.proxyOutcomes, []);
  assert.deepEqual(system.protectCalls, [25]);
  assert.deepEqual(x.requests, through('tun.start').concat(['core.stats'], stopBoth));
  assert(x.stages.includes('extension.vpn_protected'));
  assert(!x.stages.includes('extension.proxy_protected'));
  assert(!x.stages.includes('extension.proxy_verified'));
  assert(!x.stages.includes('extension.vpn_verified'));
  assert.equal(system.destroyCalls, 1);
  assert(!x.tunnel.owned);
  x.closed();
});

for (const method of ['tun.start', 'tun.stop', 'engine.stop']) {
  test(`system VPN is destroyed even when ${method} fails`, async () => {
    const system = simulatedVpn();
    const x = setup({ system, intercept(name, reply) { if (name === method) reply.error = {}; } });
    await assert.rejects(x.run());
    assert.equal(system.events.at(-1), 'destroy');
    assert(!x.tunnel.owned);
    assert(x.requests.includes('engine.stop'));
    x.closed();
  });
}

for (const stage of ['generateVpnId', 'create', 'protect', 'destroy']) {
  test(`cancel while awaiting ${stage} cannot advance the check or leak a late VPN`, async () => {
    const gate = Promise.withResolvers(), started = Promise.withResolvers();
    const system = simulatedVpn();
    const operation = system[stage].bind(system);
    system[stage] = async (...args) => { started.resolve(); await gate.promise; return operation(...args); };
    const x = setup({ system });
    const result = x.run();
    await started.promise;
    x.cancel();
    if (stage === 'destroy') assert.equal(x.tunnel.destroy(), x.tunnel.destroy());
    assert(!x.sessions[0].closed);
    gate.resolve();
    await assert.rejects(result);
    assert.equal(system.events.includes('create'), stage !== 'generateVpnId');
    assert.equal(system.events.filter(e => e === 'destroy').length, stage === 'generateVpnId' ? 0 : 1);
    if (stage !== 'destroy') assert(!system.events.includes('compare'));
    if (stage === 'create') assert(!x.requests.includes('tun.start'));
    assert(!x.tunnel.owned);
    x.closed();
  });
}

test('cancel while awaiting proxy protect still verifies the original route and cleans up', async () => {
  const started = Promise.withResolvers(), gate = Promise.withResolvers();
  const system = simulatedVpn({
    protectProxy: async () => { started.resolve(); await gate.promise; },
  });
  const x = setup({ system });
  const waits = trackRouteWaits(x, system);
  const result = x.run();
  await started.promise;
  x.cancel();
  assert(!x.sessions[0].closed);
  gate.resolve();
  await assert.rejects(result);
  assert.deepEqual(x.proxyOutcomes, [false]);
  assert.deepEqual(system.protectCalls, [25, 36]);
  assert.deepEqual(x.requests, through('tun.start').concat(['core.stats'], stopBoth));
  assert.deepEqual(waits, [
    { route: 'tunnel', destroyed: 0 },
    { route: 'original', destroyed: 1 },
  ]);
  assert(x.stages.includes('extension.vpn_protected'));
  assert(x.stages.includes('extension.vpn_restored'));
  assert.equal(x.stages.at(-1), 'proxy');
  assert(!x.stages.includes('extension.proxy_protected'));
  assert(!x.stages.includes('extension.proxy_verified'));
  assert(!x.stages.includes('extension.vpn_verified'));
  assert.equal(system.destroyCalls, 1);
  assert(!x.tunnel.owned);
  x.closed();
});

for (const snapshot of [1, 2]) {
  test(`cancel while awaiting proxy stats call ${snapshot} stops verification and cleans up`, async () => {
    const pending = Promise.withResolvers(), started = Promise.withResolvers();
    const system = simulatedVpn();
    let stats = 0;
    const x = setup({ system, intercept(method) {
      if (method === 'core.stats' && ++stats === snapshot) {
        started.resolve();
        return pending.promise;
      }
    } });
    const result = x.run();
    await started.promise;
    x.cancel();
    pending.resolve();
    await assert.rejects(result);
    assert.equal(x.statsCalls, snapshot);
    assert.equal(x.checkProxyCalls, snapshot - 1);
    assert.deepEqual(x.proxyOutcomes, snapshot === 2 ? [true] : []);
    assert.deepEqual(system.protectCalls, snapshot === 2 ? [25, 36] : [25]);
    assert.deepEqual(x.requests, through('tun.start').concat(
      Array(snapshot).fill('core.stats'), stopBoth,
    ));
    assert(x.stages.includes('extension.vpn_protected'));
    assert.equal(x.stages.includes('extension.proxy_protected'), snapshot === 2);
    assert(!x.stages.includes('extension.proxy_verified'));
    assert(!x.stages.includes('extension.vpn_verified'));
    assert.equal(system.destroyCalls, 1);
    assert(!x.tunnel.owned);
    x.closed();
  });
}

test('failed VPN destruction checks the route, stays owned and retries after rejection or synchronous throw', async () => {
  const system = simulatedVpn();
  const destroy = system.destroy;
  let attempts = 0;
  system.destroy = function (...args) {
    ++attempts;
    if (attempts === 1) return Promise.reject(new Error('service unavailable'));
    if (attempts === 2) throw new Error('service unavailable');
    return destroy.apply(this, args);
  };
  const x = setup({ system });
  const waits = trackRouteWaits(x, { get destroyCalls() { return attempts; } }, () => {
    throw new Error('still routed');
  });
  await assert.rejects(x.run());
  assert.equal(attempts, 1);
  assert.deepEqual(waits, [
    { route: 'tunnel', destroyed: 0 },
    { route: 'original', destroyed: 1 },
  ]);
  assert(x.tunnel.owned);
  assert(system.connected);
  assert(!x.stages.includes('extension.vpn_restored'));
  const first = x.tunnel.destroy();
  assert.equal(x.tunnel.destroy(), first);
  await assert.rejects(first, /Cannot confirm VPN removal/);
  assert.equal(attempts, 2);
  assert(x.tunnel.owned);
  assert(system.connected);
  await x.tunnel.destroy();
  assert.equal(attempts, 3);
  assert(!x.tunnel.owned);
  assert(!system.connected);
  assert.equal(system.destroyCalls, 1);
  x.closed();
});

test('unconfirmed VPN destruction cannot be cleared by an original route', async () => {
  const system = simulatedVpn();
  system.destroy = async function (...args) {
    assert.deepEqual(args, ['owned']);
    assert(this.connected);
    this.events.push('destroy');
    ++this.destroyCalls;
    throw new Error('service unavailable');
  };
  const x = setup({ system });
  const waits = trackRouteWaits(x, system, () => {});
  await assert.rejects(x.run(), /Core check failed/);
  assert.deepEqual(waits, [
    { route: 'tunnel', destroyed: 0 },
    { route: 'original', destroyed: 1 },
  ]);
  assert(x.tunnel.owned);
  assert(system.connected);
  x.closed();
});

for (const [label, destroyFails, routeFails] of [
  ['route verification', false, true],
  ['VPN destruction', true, false],
  ['both', true, true],
]) {
  test(`lease cleanup marks uncertain and rejects on ${label} failure`, async () => {
    const x = setup();
    let uncertain = 0;
    const routes = [];
    const system = {
      owned: true,
      async destroy() {
        if (destroyFails) throw new Error('service unavailable');
        this.owned = false;
      },
      async waitForRoute(_, route) {
        routes.push(route);
        if (routeFails) throw new Error('Unexpected route');
      },
    };
    const lease = { uncertain() { ++uncertain; } };
    const engine = new x.EngineCheck(() => true, lease);
    await assert.rejects(engine.remove({}, system), /VPN removal unconfirmed/);
    assert.deepEqual(routes, ['original']);
    assert.equal(uncertain, 1);
    assert.equal(system.owned, destroyFails);
  });
}
