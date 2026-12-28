import assert from 'node:assert/strict';
import test from 'node:test';
import { sandbox } from './service-fixture.mjs';

const cache = '/cache';
const home = `${cache}/local-service`;
const profilePath = `${home}/reject.yaml`;
const rules = [
  { type: 'IPCIDR', payload: '192.0.2.2/32', target: 'GLOBAL' },
  { type: 'Match', target: 'REJECT' },
];

function setup(options = {}) {
  const events = [], requests = [], logs = [], files = [], sessions = [], tunnels = [], monitors = [];
  const networks = [];
  const failed = new Set(options.fail ?? []);
  let state = 'created', route = 'original', owned = 0, peak = 0;

  const fs = {
    OpenMode: { CREATE: 1, WRITE_ONLY: 2, TRUNC: 4 },
    async access(path) { return files.some(file => file.path === path); },
    async mkdir(path) { assert.equal(path, home); },
    async open(path) { const file = { path, fd: 3, closed: false }; files.push(file); return file; },
    async write(fd, yaml) { const file = files.find(item => item.fd === fd); file.yaml = yaml; return yaml.length; },
    async close(file) { file.closed = true; },
  };

  class CoreClient {
    constructor() { this.closed = false; this.closeCalls = 0; sessions.push(this); events.push('core.open'); }
    open() { assert(!this.closed); return this; }
    async hello() { this.open(); requests.push('core.hello'); events.push('core.hello'); return { state, faults: [] }; }
    async call(method, params = {}) {
      this.open();
      requests.push(method);
      events.push(method);
      if (options.disconnectAt === method) {
        this.offline = true;
        throw new Error('reply lost');
      }
      if (failed.has(method)) throw new Error(`failed ${method}`);
      switch (method) {
        case 'core.init': assert.equal(params.home, home); return {};
        case 'config.validate': assert.equal(params.profile.path, profilePath); return { issues: [] };
        case 'config.apply':
          assert.equal(params.source.whole.path, profilePath);
          state = 'configured';
          return { warnings: [] };
        case 'config.general':
          return {
            port: 0, socksPort: 0, redirPort: 0, tproxyPort: 0, mixedPort: 0, allowLan: false,
            mode: 'rule', geoAutoUpdate: false, tun: { enable: false },
          };
        case 'rule.list': return { rules };
        case 'engine.state':
          assert.deepEqual(params, { credit: 0 });
          return { sub: 0, snapshot: { state, faults: [] } };
        case 'engine.start': state = 'running'; return {};
        case 'tun.start':
          assert.equal(state, 'running');
          assert.deepEqual(params.source, { kind: 'inherited', handle: 42 });
          return {};
        case 'tun.stop': return {};
        case 'engine.stop': state = 'configured'; return {};
        default: throw new Error(`unexpected ${method}`);
      }
    }
    prepareProxy(alternate = false) {
      this.open();
      const label = alternate ? 'proxy.alternate' : 'proxy.prepare';
      requests.push(label);
      events.push(label);
      return alternate && !options.samePort ? 21778 : 21777;
    }
    prepareTun(fd) { this.open(); requests.push('tun.adopt'); events.push('tun.adopt'); assert.equal(fd, 35); return 42; }
    route() { this.open(); return route; }
    get disconnected() { return this.closed || !!this.offline; }
    close() {
      if (this.closed) return;
      this.closed = true;
      this.closeCalls++;
      events.push('core.close');
    }
  }

  class SystemTunnel {
    constructor(active) {
      this.active = active;
      this.owned = false;
      this.createCalls = 0;
      this.verifyCalls = 0;
      this.trafficCalls = 0;
      this.destroyCalls = 0;
      this.routeChecks = 0;
      tunnels.push(this);
    }
    acquire() {
      if (!this.owned) {
        this.owned = true;
        owned++;
        peak = Math.max(peak, owned);
      }
      route = 'tunnel';
    }
    async create(client) {
      this.createCalls++;
      events.push('vpn.create');
      this.acquire();
      if (options.onCreate) await options.onCreate(this, client, tunnels.length);
      if (options.createFail || !this.active()) throw new Error('Could not create test VPN');
      return 35;
    }
    async verify(client, lease) {
      assert.equal(typeof lease.onStop, 'function');
      assert(lease.active());
      assert(this.owned && this.active() && route === 'tunnel');
      this.verifyCalls++;
      events.push('vpn.verify');
    }
    async checkTraffic(client, alternate) {
      assert.equal(alternate, options.leaves?.[this.trafficCalls] ?? (this.trafficCalls % 2 === 1));
      assert(this.owned && this.active() && route === 'tunnel');
      this.trafficCalls++;
      events.push('vpn.traffic');
      if (options.trafficCloseAt === this.trafficCalls) {
        client.offline = true;
        throw new Error('traffic lost core');
      }
      return 45000 + this.trafficCalls;
    }
    serveDelay(alternate) {
      assert(this.owned && this.active() && route === 'tunnel');
      assert.equal(alternate, options.leaves?.[this.trafficCalls - 1] ?? (this.trafficCalls % 2 === 0));
      events.push('vpn.delay');
      if (options.serveFailAt === this.trafficCalls) throw new Error('responder unavailable');
      return options.onDelay?.(this.trafficCalls) ?? Promise.resolve();
    }
    async destroy() {
      this.destroyCalls++;
      events.push('vpn.destroy');
      if (options.destroyFail) throw new Error('destroy failed');
      if (this.owned) {
        this.owned = false;
        owned--;
      }
      route = 'original';
    }
    async waitForRoute(client, target) {
      this.routeChecks++;
      events.push(`route:${target}`);
      if (client.route() !== target || options.routeFail) throw new Error('Unexpected route');
    }
  }

  class ServiceClient {
    constructor(callback) {
      this.callback = callback;
      this.closed = false;
      this.watchCalls = 0;
      this.sampleCalls = 0;
      this.closeCalls = 0;
      monitors.push(this);
      events.push('monitor.open');
    }
    async watch() {
      this.watchCalls++;
      events.push('monitor.watch');
      if (options.onWatch) await options.onWatch(this);
      if (options.watchFail) {
        this.fail();
        throw new Error('monitor failed');
      }
    }
    async watchConnections() {
      events.push('monitor.connections');
      if (options.onConnections) await options.onConnections();
      if (options.connectionsFail || this.closed) {
        this.fail();
        throw new Error('connection watch failed');
      }
    }
    async watchProxies() {
      events.push('monitor.proxies');
      if (options.onProxies) await options.onProxies();
      if (options.proxiesFail || this.closed) {
        this.fail();
        throw new Error('proxy watch failed');
      }
      this.checked = 0;
    }
    async sampleTraffic() {
      assert(!this.closed);
      this.sampleCalls++;
      events.push('monitor.traffic');
      if (options.onTraffic) await options.onTraffic(this);
      if (options.sampleFailAt === this.sampleCalls || this.closed) {
        this.fail();
        throw new Error('traffic sample failed');
      }
      return options.samples?.[this.sampleCalls - 1] ?? {
        upload: 1000 * this.sampleCalls, download: 2000 * this.sampleCalls,
      };
    }
    async verifyProxy(run, alternate) {
      assert(!this.closed);
      assert.equal(typeof alternate, 'boolean');
      if (this.checked && options.onSelection) await options.onSelection();
      if (options.routeLostAt === this.checked + 1) route = 'unknown';
      assert.equal(await run(alternate), 45001 + this.checked);
      events.push('monitor.proof');
      if (options.onProof) await options.onProof();
      if (options.proofFailAt === ++this.checked || this.closed) {
        this.fail();
        throw new Error('missing proof');
      }
      return options.wrongTargetAt === this.checked ? !alternate : alternate;
    }
    async measureDelay(serve, alternate) {
      assert(!this.closed);
      assert.equal(events.at(-1), 'monitor.proof');
      await serve(alternate);
      if (options.delayFailAt === this.checked || this.closed) {
        this.fail();
        throw new Error('unconfirmed delay');
      }
      if (options.routeLostAfterDelayAt === this.checked) route = 'unknown';
      return (alternate ? 100 : 10) + this.checked;
    }
    fail() {
      if (this.closed) return;
      this.close();
      this.callback();
    }
    close() {
      if (this.closed) return;
      this.closed = true;
      this.closeCalls++;
      events.push('monitor.close');
      if (options.onMonitorClose) options.onMonitorClose(this);
    }
  }

  class NetworkMonitor {
    constructor(monitor, lease) {
      assert.equal(monitor, monitors.at(-1));
      assert.equal(monitor.watchCalls, 1);
      assert.equal(typeof lease.onStop, 'function');
      assert(lease.active());
      this.monitor = monitor;
      this.lease = lease;
      this.closed = false;
      this.startCalls = 0;
      this.closeCalls = 0;
      networks.push(this);
      events.push('network.open');
    }
    async start() {
      this.startCalls++;
      events.push('network.start');
      if (options.onNetworkStart) await options.onNetworkStart(this);
      if (options.networkStartFail || !this.lease.active()) {
        throw new Error('Could not start network monitor');
      }
    }
    async close() {
      this.closeCalls++;
      if (this.closed) return;
      this.closed = true;
      assert.equal(this.lease.active(), false);
      events.push('network.close');
      if (options.onNetworkClose) await options.onNetworkClose(this);
      if (options.networkCloseFail) throw new Error('network close failed');
    }
  }

  const format = (message, args) => message.replace(/%\{public\}[sd]/g, () => String(args.shift()));
  const modules = {
    '@kit.CoreFileKit': { fileIo: fs },
    '@kit.PerformanceAnalysisKit': {
      hilog: {
        info: (_, tag, message, ...args) => logs.push(format(message, args)),
        error: (_, tag, message, ...args) => logs.push(format(message, args)),
      },
    },
    './CoreClient': { CoreClient },
    './ServiceNetwork': { NetworkMonitor },
    './ServiceClient': { ServiceClient },
    './SystemTunnel': { SystemTunnel },
  };
  const x = sandbox(modules);
  modules['../service/TunnelCoordinator'] = x.modules['./TunnelCoordinator'];
  x.load('extension/Configuration');
  x.load('extension/ProxyGroups');
  x.load('extension/LabSelector');
  const { EngineCheck } = x.load('extension/EngineCheck');
  const service = new x.TunnelCoordinator('service-A', async lease => {
    const active = () => lease.active();
    const system = new SystemTunnel(active);
    await new EngineCheck(active, lease).run(cache, system);
  }, x.now);

  return {
    ...x, service, events, requests, logs, files, sessions, tunnels, monitors, networks,
    snapshot: () => service.snapshot(), route: () => route, owned: () => owned, peak: () => peak,
  };
}

test('service check runs the first check, rechecks serially, then stops once in reverse order', async () => {
  const x = setup();
  x.service.start();
  await x.advance(0);

  assert.deepEqual(x.events, [
    'core.open', 'core.hello', 'proxy.prepare', 'proxy.alternate', 'core.init', 'config.validate', 'config.apply',
    'config.general', 'rule.list', 'engine.state', 'engine.start', 'engine.state', 'vpn.create',
    'tun.adopt', 'tun.start', 'vpn.verify', 'monitor.open', 'monitor.watch', 'monitor.connections',
    'monitor.proxies', 'monitor.traffic', 'vpn.traffic', 'monitor.proof', 'vpn.delay', 'engine.state',
    'network.open', 'network.start',
  ]);
  assert.deepEqual(x.requests, [
    'core.hello', 'proxy.prepare', 'proxy.alternate', 'core.init', 'config.validate', 'config.apply', 'config.general',
    'rule.list', 'engine.state', 'engine.start', 'engine.state', 'tun.adopt', 'tun.start', 'engine.state',
  ]);
  assert.equal(x.files.length, 1);
  assert.equal(x.files[0].path, profilePath);
  assert.equal(x.files[0].closed, true);
  assert.equal(x.files[0].yaml.slice(x.files[0].yaml.indexOf('unified-delay:')), `unified-delay: false
proxies:
  - {name: LOCAL-A, type: http, server: 127.0.0.1, port: 21777}
  - {name: LOCAL-B, type: http, server: 127.0.0.1, port: 21778}
proxy-groups:
  - name: GLOBAL
    type: select
    proxies: [LOCAL-A, LOCAL-B]
    empty-fallback: REJECT
    disable-udp: true
    interval: 0
    url: 'http://127.0.0.1:1/'
rules:
  - IP-CIDR,192.0.2.2/32,GLOBAL,no-resolve
  - MATCH,REJECT
`);

  const first = x.snapshot();
  assert.equal(first.delayMs, 11);
  assert.deepEqual([first.phase, first.generation, first.checks, first.errorCode, x.timers.size],
    ['running', 1, 1, 'none', 2]);
  assert.deepEqual([
    x.tunnels[0].owned, x.route(), x.monitors[0].closeCalls, x.networks[0].startCalls,
    x.networks[0].closeCalls, x.sessions[0].closed,
  ], [true, 'tunnel', 0, 1, 0, false]);

  await x.advance(10000);
  assert.deepEqual([x.snapshot().phase, x.snapshot().checks, x.tunnels[0].trafficCalls, x.timers.size],
    ['running', 3, 3, 2]);
  assert.equal(x.monitors[0].sampleCalls, 1);
  assert.equal(x.logs.filter(e => e === 'extension.rule_verified').length, 3);
  assert.equal(x.monitors[0].checked, 3);
  assert.equal(x.logs.filter(e => e === 'extension.delay_verified').length, 3);
  assert.equal(x.snapshot().delayMs, 13);
  assert.deepEqual(x.logs.filter(e => e.startsWith('extension.selector_')),
    ['extension.selector_primary', 'extension.selector_alternate', 'extension.selector_primary']);

  x.events.length = 0;
  x.service.stop();
  assert.deepEqual([x.snapshot().phase, x.snapshot().errorCode], ['stopping', 'none']);
  await x.advance(0);

  const last = x.snapshot();
  assert.deepEqual([last.phase, last.checks, last.errorCode, x.timers.size], ['idle', 3, 'none', 0]);
  assert.deepEqual(x.events, [
    'monitor.close', 'network.close', 'tun.stop', 'engine.stop', 'engine.state', 'vpn.destroy',
    'route:original', 'core.close',
  ]);
  assert.deepEqual(x.requests.slice(-3), ['tun.stop', 'engine.stop', 'engine.state']);
  assert.deepEqual([
    x.tunnels[0].owned, x.route(), x.owned(), x.peak(), x.tunnels[0].destroyCalls,
    x.tunnels[0].routeChecks, x.monitors[0].closeCalls, x.networks[0].closeCalls,
  ], [false, 'original', 0, 1, 1, 1, 1, 1]);
  assert(x.sessions.every(session => session.closed && session.closeCalls === 1));
  assert(x.logs.includes('extension.vpn_restored'));
});

test('traffic readings subtract the generation baseline and publish active refreshes', async () => {
  const x = setup({
    samples: [
      { upload: 5000, download: 9000 },
      { upload: 5000, download: 9600 },
      { upload: 5800, download: 10200 },
    ],
  });
  x.service.requestTraffic();
  x.service.start();
  x.service.requestTraffic();
  await x.advance(0);
  assert.equal(x.monitors[0].sampleCalls, 1);
  assert.equal(x.snapshot().traffic, undefined);

  await x.advance(1000);
  x.service.requestTraffic();
  assert.equal(x.snapshot().traffic, undefined);
  await x.advance(0);
  assert.equal(x.monitors[0].sampleCalls, 2);
  assert.deepEqual(x.snapshot().traffic, { at: 1000, upload: 0, download: 600 });

  await x.advance(1000);
  x.service.requestTraffic();
  await x.advance(0);
  assert.deepEqual(x.snapshot().traffic, { at: 2000, upload: 800, download: 1200 });

  x.service.stop();
  await x.advance(0);
  x.service.requestTraffic();
  await x.advance(0);
  assert.equal(x.monitors[0].sampleCalls, 3);
  assert.deepEqual([x.snapshot().phase, x.snapshot().errorCode], ['idle', 'none']);
});

test('monitor failure closes once and preserves the completed check count', async () => {
  for (const stage of ['watch', 'running']) {
    const x = setup({ watchFail: stage === 'watch' });
    x.service.start();
    if (stage === 'watch') {
      await x.advance(0);
      const close = x.events.indexOf('monitor.close');
      assert.deepEqual(x.events.slice(close), [
        'monitor.close', 'tun.stop', 'engine.stop', 'engine.state', 'vpn.destroy', 'route:original', 'core.close',
      ]);
      assert.deepEqual([x.snapshot().phase, x.snapshot().errorCode, x.snapshot().checks, x.timers.size],
        ['idle', 'check', 0, 0]);
      assert.equal(x.networks.length, 0);
    } else {
      await x.advance(0);
      await x.advance(5000);
      assert.deepEqual([x.snapshot().checks, x.tunnels[0].trafficCalls], [2, 2]);
      x.events.length = 0;
      x.monitors[0].fail();
      assert.deepEqual([x.snapshot().phase, x.snapshot().errorCode], ['stopping', 'check']);
      await x.advance(0);
      assert.deepEqual(x.events, [
        'monitor.close', 'network.close', 'tun.stop', 'engine.stop', 'engine.state', 'vpn.destroy',
        'route:original', 'core.close',
      ]);
      assert.deepEqual([x.snapshot().phase, x.snapshot().checks, x.snapshot().errorCode, x.timers.size],
        ['idle', 2, 'check', 0]);
    }
    assert.deepEqual([x.tunnels[0].destroyCalls, x.tunnels[0].routeChecks, x.monitors[0].closeCalls],
      [1, 1, 1]);
    assert.equal(x.networks.length, stage === 'running' ? 1 : 0);
    if (stage === 'running') assert.deepEqual([x.networks[0].startCalls, x.networks[0].closeCalls], [1, 1]);
    assert(x.sessions.every(session => session.closed && session.closeCalls === 1));
    assert(x.logs.includes('extension.vpn_restored'));
  }
});

test('network start failure unwinds monitor, network, tunnel, and engine', async () => {
  const monitorPhases = [];
  const x = setup({
    networkStartFail: true,
    onMonitorClose: () => monitorPhases.push(x.snapshot().phase),
  });
  x.service.start();
  await x.advance(0);

  assert.deepEqual(monitorPhases, ['stopping']);
  assert.deepEqual([x.snapshot().phase, x.snapshot().generation, x.snapshot().checks,
    x.snapshot().errorCode, x.timers.size], ['idle', 1, 0, 'startup', 0]);
  assert.deepEqual(x.events.slice(x.events.indexOf('network.open')), [
    'network.open', 'network.start', 'monitor.close', 'network.close',
    'tun.stop', 'engine.stop', 'engine.state', 'vpn.destroy', 'route:original', 'core.close',
  ]);
  assert.deepEqual([
    x.tunnels[0].owned, x.route(), x.owned(), x.peak(), x.tunnels[0].destroyCalls,
    x.tunnels[0].routeChecks, x.monitors[0].closeCalls, x.networks[0].startCalls,
    x.networks[0].closeCalls, x.sessions.every(session => session.closed && session.closeCalls === 1),
  ], [false, 'original', 0, 1, 1, 1, 1, 1, 1, true]);
  assert(x.logs.includes('extension.vpn_restored'));
});

test('network close failure marks cleanup unknown and still unwinds tunnel, engine, and VPN', async () => {
  const close = Promise.withResolvers();
  const x = setup({
    networkCloseFail: true,
    onNetworkClose: () => close.promise,
  });
  x.service.start();
  await x.advance(0);
  x.events.length = 0;
  x.service.stop();
  await x.advance(0);

  assert.deepEqual(x.events, ['monitor.close', 'network.close']);
  assert.deepEqual([x.snapshot().phase, x.tunnels[0].owned, x.tunnels[0].destroyCalls, x.timers.size],
    ['stopping', true, 0, 1]);

  close.resolve();
  await x.advance(0);

  assert.deepEqual(x.events, [
    'monitor.close', 'network.close', 'tun.stop', 'engine.stop', 'engine.state', 'vpn.destroy',
    'route:original', 'core.close',
  ]);
  assert.deepEqual([x.snapshot().phase, x.snapshot().checks, x.snapshot().errorCode, x.timers.size],
    ['cleanupUnknown', 1, 'cleanup', 0]);
  assert.deepEqual([
    x.tunnels[0].owned, x.route(), x.owned(), x.tunnels[0].destroyCalls, x.tunnels[0].routeChecks,
    x.monitors[0].closeCalls, x.networks[0].closeCalls,
  ], [false, 'original', 0, 1, 1, 1, 1]);
  assert(x.sessions.every(session => session.closed && session.closeCalls === 1));
  assert(x.logs.includes('extension.vpn_restored'));

  const before = x.snapshot();
  x.service.start();
  x.service.stop();
  await x.advance(1000);
  assert.deepEqual(x.snapshot(), before);
  assert.deepEqual([x.sessions.length, x.tunnels.length, x.networks.length], [1, 1, 1]);
});

test('a shared listener cannot produce a selector profile', async () => {
  const x = setup({ samePort: true });
  x.service.start();
  await x.advance(0);
  assert.deepEqual(x.requests, ['core.hello', 'proxy.prepare', 'proxy.alternate']);
  assert.equal(x.files.length, 0);
  assert.equal(x.snapshot().errorCode, 'startup');
  assert.equal(x.owned(), 0);
});

for (const [label, options, traffic, checks, samples, stage] of [
  ['proxy subscription', { proxiesFail: true }, 0, 0, 0, 'proxies'],
  ['route lost during selection', { routeLostAt: 2 }, 1, 1, 1, 'proxy'],
  ['subscription', { connectionsFail: true }, 0, 0, 0, 'connections'],
  ['traffic baseline', { sampleFailAt: 1 }, 0, 0, 1, 'traffic'],
  ['first proof', { proofFailAt: 1 }, 1, 0, 1, 'proxy'],
  ['repeat proof', { proofFailAt: 2 }, 2, 1, 1, 'proxy'],
  ['responder startup', { serveFailAt: 2 }, 2, 1, 1, 'delay'],
  ['first delay', { delayFailAt: 1 }, 1, 0, 1, 'delay'],
  ['repeat delay', { delayFailAt: 2 }, 2, 1, 1, 'delay'],
  ['route after delay', { routeLostAfterDelayAt: 2 }, 2, 1, 1, 'rule'],
]) {
  test(`failed ${label} cannot count an unproven transfer`, async () => {
    const x = setup(options);
    x.service.start();
    await x.advance(5000);
    assert.deepEqual([x.snapshot().phase, x.snapshot().errorCode, x.snapshot().checks, x.timers.size],
      ['idle', 'check', checks, 0]);
    assert.equal(x.monitors[0].closeCalls, 1);
    assert.equal(x.networks.length, checks);
    assert.equal(x.tunnels[0].trafficCalls, traffic);
    assert.equal(x.tunnels[0].destroyCalls, 1);
    assert.equal(x.monitors[0].sampleCalls, samples);
    assert.equal(x.logs.filter(e => e === 'extension.rule_verified').length, checks);
    assert.equal(x.logs.filter(e => e === 'extension.delay_verified').length, checks);
    assert.equal(x.snapshot().delayMs, 0);
    assert.equal(x.logs.includes('extension.vpn_verified'), checks === 1);
    assert(x.logs.includes(`extension.failed.${stage}`));
    assert(!x.logs.some(e => e.startsWith('extension.cancelled.')));
    assert.equal(x.route(), 'original');
    assert(x.sessions.every(session => session.closed && session.closeCalls === 1));
  });
}

for (const [label, options] of [
  ['rejected', { sampleFailAt: 2 }],
  ['upload regression', { samples: [{ upload: 4000, download: 8000 }, { upload: 3999, download: 8200 }] }],
  ['download regression', { samples: [{ upload: 4000, download: 8000 }, { upload: 4300, download: 7999 }] }],
]) {
  test(`active traffic ${label} cleans up through check fault`, async () => {
    const x = setup(options);
    x.service.start();
    await x.advance(0);
    x.events.length = 0;
    x.service.requestTraffic();
    await x.advance(0);

    assert.deepEqual([x.snapshot().phase, x.snapshot().errorCode, x.snapshot().checks, x.timers.size],
      ['idle', 'check', 1, 0]);
    assert.equal(x.snapshot().traffic, undefined);
    assert.deepEqual(x.events.slice(x.events.indexOf('monitor.close')), [
      'monitor.close', 'network.close', 'tun.stop', 'engine.stop', 'engine.state', 'vpn.destroy',
      'route:original', 'core.close',
    ]);
    assert.deepEqual([
      x.monitors[0].closeCalls, x.networks[0].closeCalls, x.tunnels[0].owned, x.tunnels[0].destroyCalls,
      x.tunnels[0].routeChecks, x.route(), x.owned(),
    ], [1, 1, false, 1, 1, 'original', 0]);
    assert(x.sessions.every(session => session.closed && session.closeCalls === 1));
  });
}

test('a stop during a selector change cancels the probe, but cannot hide a cleanup failure', async () => {
  for (const destroyFail of [false, true]) {
    const gate = Promise.withResolvers();
    const x = setup({ onSelection: () => gate.promise, destroyFail });
    x.service.start();
    await x.advance(5000);
    assert.equal(x.snapshot().checks, 1);
    x.service.stop();
    gate.resolve();
    await x.advance(0);
    assert.equal(x.snapshot().errorCode, destroyFail ? 'cleanup' : 'none');
    assert.equal(x.snapshot().phase, destroyFail ? 'cleanupUnknown' : 'idle');
    assert.equal(x.tunnels[0].trafficCalls, 1);
    assert.equal(x.snapshot().checks, 1);
    assert.equal(x.logs.some(e => e.startsWith('extension.failed.')), destroyFail);
    assert.equal(x.logs.some(e => e.startsWith('extension.cancelled.')), !destroyFail);
    assert.equal(x.timers.size, 0);
  }
});

for (const trigger of ['stop', 'expiry', 'sample failure']) {
  for (const destroyFail of [false, true]) {
    test(`pending delay + queued selections + ${trigger} + destroy failure=${destroyFail}`, async () => {
      const gate = Promise.withResolvers();
      const x = setup({ onDelay: n => n === 2 ? gate.promise : undefined, destroyFail,
        sampleFailAt: trigger === 'sample failure' ? 2 : undefined });
      const { Primary, Alternate } = x.types.SelectionMode;
      x.service.start();
      await x.advance(0);
      if (trigger !== 'expiry') assert(x.service.choose(Alternate));
      await x.advance(trigger === 'expiry' ? 5000 : 0);
      assert.equal(x.events.at(-1), 'vpn.delay');
      for (const mode of [Primary, Alternate, Primary]) assert(x.service.choose(mode));
      const pending = x.snapshot();
      assert.deepEqual([pending.checks, pending.delayMs, pending.alternate, pending.checking], [1, 11, false, true]);
      x.service.requestTraffic();
      await x.advance(0);
      assert.equal(x.monitors[0].sampleCalls, 2);
      if (trigger === 'stop') x.service.stop();
      if (trigger === 'expiry') await x.advance(55000);
      const stopping = x.snapshot();
      assert.deepEqual([stopping.phase, stopping.delayMs, stopping.traffic], ['stopping', 0, undefined]);
      assert.equal(x.events.includes('tun.stop'), false);
      gate.resolve();
      await x.advance(0);
      const end = x.snapshot();
      const fault = trigger === 'sample failure' ? 'check' : 'none';
      assert.deepEqual([end.phase, end.errorCode, end.checks, end.delayMs, end.checking],
        [destroyFail ? 'cleanupUnknown' : 'idle', destroyFail ? 'cleanup' : fault, 1, 0, false]);
      assert.equal(x.logs.filter(line => line === 'extension.delay_verified').length, 1);
      assert.equal(x.events.filter(name => name === 'tun.stop').length, 1);
      assert.deepEqual([x.tunnels[0].trafficCalls, x.tunnels[0].destroyCalls, x.timers.size], [2, 1, 0]);
      if (destroyFail) x.service.start();
      assert.equal(x.snapshot().generation, 1);
    });
  }
}

for (const [stage, hook] of [
  ['monitor.watch', 'onWatch'], ['monitor.connections', 'onConnections'], ['monitor.proxies', 'onProxies'],
  ['monitor.traffic', 'onTraffic'], ['monitor.proof', 'onProof'], ['vpn.delay', 'onDelay'],
  ['network.start', 'onNetworkStart'],
]) {
  test(`stop while ${stage} is pending never enters hold`, async () => {
    const gate = Promise.withResolvers();
    const x = setup({ [hook]: () => gate.promise });
    const network = stage === 'network.start';
    x.service.start();
    await x.advance(0);

    assert.deepEqual([x.snapshot().phase, x.snapshot().checks, x.timers.size], ['attaching', 0, 1]);
    assert.equal(x.events.at(-1), stage);
    assert.equal(x.networks.length, network ? 1 : 0);

    x.service.stop();
    assert.deepEqual([x.snapshot().phase, x.events.at(-1)], ['stopping', 'monitor.close']);
    gate.resolve();
    await x.advance(0);

    assert.deepEqual([x.snapshot().phase, x.snapshot().checks, x.snapshot().errorCode, x.timers.size],
      ['idle', 0, 'none', 0]);
    const close = x.events.indexOf('monitor.close');
    assert.deepEqual(x.events.slice(close), !network
      ? ['monitor.close', 'tun.stop', 'engine.stop', 'engine.state', 'vpn.destroy', 'route:original', 'core.close']
      : [
        'monitor.close', 'network.close', 'tun.stop', 'engine.stop', 'engine.state',
        'vpn.destroy', 'route:original', 'core.close',
      ]);
    assert.deepEqual([
      x.tunnels[0].owned, x.route(), x.owned(), x.tunnels[0].destroyCalls, x.tunnels[0].routeChecks,
      x.monitors[0].closeCalls, x.networks.length,
    ], [false, 'original', 0, 1, 1, 1, network ? 1 : 0]);
    if (network) assert.equal(x.networks[0].closeCalls, 1);
    assert(x.sessions.every(session => session.closed && session.closeCalls === 1));
    if (stage === 'monitor.traffic') assert(x.logs.includes('extension.cancelled.traffic'));
  });
}

for (const [label, options, tail] of [
  ['create', { createFail: true }, ['vpn.create', 'engine.stop', 'engine.state', 'vpn.destroy', 'route:original', 'core.close']],
  ['tun start', { fail: ['tun.start'] }, [
    'vpn.create', 'tun.adopt', 'tun.start', 'tun.stop', 'engine.stop', 'engine.state',
    'vpn.destroy', 'route:original', 'core.close',
  ]],
]) {
  test(`resource acquisition failure at ${label} unwinds the engine and owned VPN`, async () => {
    const x = setup(options);
    x.service.start();
    await x.advance(0);

    assert.deepEqual([x.snapshot().phase, x.snapshot().generation, x.snapshot().checks, x.snapshot().errorCode],
      ['idle', 1, 0, 'startup']);
    assert.deepEqual(x.events.slice(x.events.indexOf('vpn.create')), tail);
    assert.deepEqual([
      x.tunnels[0].owned, x.route(), x.owned(), x.peak(), x.tunnels[0].destroyCalls,
      x.tunnels[0].routeChecks, x.sessions[0].closed, x.timers.size,
    ], [false, 'original', 0, 1, 1, 1, true, 0]);
    assert.deepEqual(x.requests.filter(method => method === 'tun.stop'), label === 'tun start' ? ['tun.stop'] : []);
    assert.equal(x.monitors.length, 0);
    assert.equal(x.networks.length, 0);
    assert(x.logs.includes('extension.vpn_restored'));
  });
}

for (const failure of ['tun.stop', 'engine.stop', 'destroy', 'route']) {
  test(`release failure at ${failure} continues cleanup and stays cleanupUnknown`, async () => {
    const x = setup(failure === 'destroy' ? { destroyFail: true } :
      failure === 'route' ? { routeFail: true } : { fail: [failure] });
    x.service.start();
    await x.advance(0);
    x.events.length = 0;
    x.service.stop();
    await x.advance(0);

    const expected = failure === 'engine.stop'
      ? [
        'monitor.close', 'network.close', 'tun.stop', 'engine.stop', 'vpn.destroy', 'route:original', 'core.close',
      ]
      : [
        'monitor.close', 'network.close', 'tun.stop', 'engine.stop', 'engine.state', 'vpn.destroy',
        'route:original', 'core.close',
      ];
    assert.deepEqual(x.events, expected);
    assert.deepEqual([x.snapshot().phase, x.snapshot().checks, x.snapshot().errorCode, x.timers.size],
      ['cleanupUnknown', 1, 'cleanup', 0]);
    assert.deepEqual([
      x.tunnels[0].destroyCalls, x.tunnels[0].routeChecks, x.monitors[0].closeCalls, x.networks[0].closeCalls,
      x.requests.filter(method => method === 'tun.stop').length,
      x.requests.filter(method => method === 'engine.stop').length,
    ], [1, 1, 1, 1, 1, 1]);
    assert(x.sessions.every(session => session.closed && session.closeCalls === 1));

    const before = x.snapshot();
    x.service.start();
    x.service.stop();
    await x.advance(1000);
    assert.deepEqual(x.snapshot(), before);
    assert.deepEqual([x.sessions.length, x.tunnels.length], [1, 1]);
  });
}

test('RPC loss uses fresh cleanup sessions but retains the original route baseline', async () => {
  const x = setup({ trafficCloseAt: 2 });
  x.service.start();
  await x.advance(0);
  x.events.length = 0;
  await x.advance(5000);

  assert.deepEqual([
    x.owned(), x.peak(), x.route(), x.tunnels[0].trafficCalls, x.tunnels[0].destroyCalls,
    x.tunnels[0].routeChecks, x.requests.filter(method => method === 'tun.stop').length,
    x.requests.filter(method => method === 'engine.stop').length, x.networks[0].closeCalls,
  ], [0, 1, 'original', 2, 1, 1, 1, 1, 1]);
  assert(x.sessions.every(session => session.closed && session.closeCalls === 1));
  const snapshot = x.snapshot();
  assert.deepEqual([snapshot.phase, snapshot.generation, snapshot.checks, snapshot.errorCode, x.timers.size],
    ['idle', 1, 1, 'check', 0]);
  assert(x.logs.includes('extension.vpn_restored'));
  assert.deepEqual(x.sessions.map(s => !!s.offline), [true, false, false]);
});

test('delayed cancellation drains the old generation before starting the next and restores the route', async () => {
  const gate = Promise.withResolvers();
  const created = Promise.withResolvers();
  const x = setup({
    onCreate: async (_, __, count) => {
      if (count === 1) {
        created.resolve();
        await gate.promise;
      }
    },
  });
  x.service.start();
  await created.promise;
  assert.deepEqual([x.snapshot().phase, x.snapshot().checks, x.owned(), x.peak()],
    ['attaching', 0, 1, 1]);

  x.service.stop();
  x.service.start();
  assert.deepEqual([x.snapshot().phase, x.snapshot().generation, x.tunnels.length, x.sessions.length],
    ['stopping', 1, 1, 1]);

  gate.resolve();
  await x.advance(0);
  let snapshot = x.snapshot();
  assert.deepEqual([snapshot.phase, snapshot.generation, snapshot.checks, snapshot.errorCode, x.timers.size],
    ['running', 2, 1, 'none', 2]);
  assert.deepEqual([x.tunnels.length, x.sessions.length, x.monitors.length, x.networks.length,
    x.owned(), x.peak(), x.route()], [2, 2, 1, 1, 1, 1, 'tunnel']);
  assert.deepEqual([
    x.tunnels[0].owned, x.tunnels[0].destroyCalls, x.tunnels[0].routeChecks,
    x.tunnels[0].trafficCalls, x.sessions[0].closed,
  ], [false, 1, 1, 0, true]);
  assert.deepEqual([x.tunnels[1].owned, x.tunnels[1].trafficCalls, x.sessions[1].closed], [true, 1, false]);

  x.events.length = 0;
  x.service.stop();
  await x.advance(0);
  snapshot = x.snapshot();
  assert.deepEqual([snapshot.phase, snapshot.generation, snapshot.checks, snapshot.errorCode, x.timers.size],
    ['idle', 2, 1, 'none', 0]);
  assert.deepEqual(x.events, [
    'monitor.close', 'network.close', 'tun.stop', 'engine.stop', 'engine.state', 'vpn.destroy',
    'route:original', 'core.close',
  ]);
  assert.deepEqual([x.owned(), x.peak(), x.route(), x.sessions.every(session => session.closed)],
    [0, 1, 'original', true]);
  assert.deepEqual([
    x.tunnels[0].destroyCalls, x.tunnels[1].destroyCalls, x.tunnels[1].routeChecks, x.networks[0].closeCalls,
  ], [1, 1, 1, 1]);
});

for (const method of ['tun.stop', 'engine.stop']) {
  test(`lost ${method} response does not replay a write or skip route recovery`, async () => {
    const x = setup({ disconnectAt: method });
    x.service.start();
    await x.advance(0);
    x.service.stop();
    await x.advance(0);
    assert.deepEqual(x.requests.filter(name => name.endsWith('.stop')), ['tun.stop', 'engine.stop']);
    assert.equal(x.snapshot().phase, 'cleanupUnknown');
    assert.equal(x.tunnels[0].routeChecks, 1);
    assert.equal(x.route(), 'original');
    assert.equal(x.networks[0].closeCalls, 1);
    assert(x.sessions.every(session => session.closeCalls === 1));
  });
}

test('the lease verifies its fixed leaf repeatedly and resumes automatic rotation from the confirmed leaf', async () => {
  const leaves = [false, true, true, false, false, true];
  const x = setup({ leaves });
  const { Primary, Alternate, Auto } = x.types.SelectionMode;
  x.service.start();
  await x.advance(0);
  for (const mode of [Alternate, Primary]) {
    assert(x.service.choose(mode));
    await x.advance(5000);
    assert.equal(x.snapshot().alternate, mode === Alternate);
    assert.equal(x.snapshot().delayMs, (mode === Alternate ? 100 : 10) + x.snapshot().checks);
    assert.equal(x.snapshot().checking, false);
  }
  assert(x.service.choose(Auto));
  await x.advance(5000);
  assert.equal(x.snapshot().checks, leaves.length);
  assert.deepEqual(x.logs.filter(message => message.startsWith('extension.selector_')),
    leaves.map(b => b ? 'extension.selector_alternate' : 'extension.selector_primary'));
  x.service.stop();
  await x.advance(0);
  assert.deepEqual([x.route(), x.owned(), x.timers.size], ['original', 0, 0]);
});

test('a monitor reporting the wrong leaf cannot advance the verified selection or the count', async () => {
  const x = setup({ wrongTargetAt: 2 });
  x.service.start();
  await x.advance(0);
  x.service.choose(x.types.SelectionMode.Alternate);
  await x.advance(0);
  const state = x.snapshot();
  assert.deepEqual([state.phase, state.checks, state.errorCode, state.alternate, state.checking],
    ['idle', 1, 'check', false, false]);
  assert.deepEqual([x.route(), x.owned(), x.timers.size], ['original', 0, 0]);
});
