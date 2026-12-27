import assert from 'node:assert/strict';
import test from 'node:test';
import { sandbox } from './service-fixture.mjs';

const cache = '/cache';
const home = `${cache}/local-service`;
const profilePath = `${home}/reject.yaml`;
const rules = [
  { type: 'IPCIDR', payload: '192.0.2.2/32', target: 'LOCAL-CHECK' },
  { type: 'Match', target: 'REJECT' },
];

function setup(options = {}) {
  const events = [], requests = [], logs = [], files = [], sessions = [], tunnels = [], monitors = [];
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
    prepareProxy() { this.open(); requests.push('proxy.prepare'); events.push('proxy.prepare'); return 21777; }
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
    async checkTraffic(client) {
      assert(this.owned && this.active() && route === 'tunnel');
      this.trafficCalls++;
      events.push('vpn.traffic');
      if (options.trafficCloseAt === this.trafficCalls) {
        client.offline = true;
        throw new Error('traffic lost core');
      }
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
      this.closeCalls = 0;
      monitors.push(this);
      events.push('monitor.open');
    }
    async watch() {
      this.watchCalls++;
      events.push('monitor.watch');
      if (options.watchFail) {
        this.fail();
        throw new Error('monitor failed');
      }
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
    }
  }

  const modules = {
    '@kit.CoreFileKit': { fileIo: fs },
    '@kit.PerformanceAnalysisKit': {
      hilog: {
        info: (_, tag, message) => logs.push(message),
        error: (_, tag, message, stage) => logs.push(`${message}:${stage}`),
      },
    },
    './CoreClient': { CoreClient },
    './ServiceClient': { ServiceClient },
    './SystemTunnel': { SystemTunnel },
  };
  const x = sandbox(modules);
  modules['../service/TunnelCoordinator'] = x.modules['./TunnelCoordinator'];
  x.load('extension/Configuration');
  const { EngineCheck } = x.load('extension/EngineCheck');
  const service = new x.TunnelCoordinator('service-A', async lease => {
    const active = () => lease.active();
    const system = new SystemTunnel(active);
    await new EngineCheck(active, lease).run(cache, system);
  }, x.now);

  return {
    ...x, service, events, requests, logs, files, sessions, tunnels, monitors,
    snapshot: () => service.snapshot(), route: () => route, owned: () => owned, peak: () => peak,
  };
}

test('service check runs the first check, rechecks serially, then stops once in reverse order', async () => {
  const x = setup();
  x.service.start();
  await x.advance(0);

  assert.deepEqual(x.events, [
    'core.open', 'core.hello', 'proxy.prepare', 'core.init', 'config.validate', 'config.apply',
    'config.general', 'rule.list', 'engine.state', 'engine.start', 'engine.state', 'vpn.create',
    'tun.adopt', 'tun.start', 'vpn.verify', 'vpn.traffic', 'engine.state', 'monitor.open', 'monitor.watch',
  ]);
  assert.deepEqual(x.requests, [
    'core.hello', 'proxy.prepare', 'core.init', 'config.validate', 'config.apply', 'config.general',
    'rule.list', 'engine.state', 'engine.start', 'engine.state', 'tun.adopt', 'tun.start', 'engine.state',
  ]);
  assert.equal(x.files.length, 1);
  assert.equal(x.files[0].path, profilePath);
  assert.equal(x.files[0].closed, true);
  assert.match(x.files[0].yaml, /IP-CIDR,192\.0\.2\.2\/32,LOCAL-CHECK/);

  const first = x.snapshot();
  assert.deepEqual([first.phase, first.generation, first.checks, first.errorCode, x.timers.size],
    ['running', 1, 1, 'none', 2]);
  assert.deepEqual([x.tunnels[0].owned, x.route(), x.monitors[0].closeCalls, x.sessions[0].closed],
    [true, 'tunnel', 0, false]);

  await x.advance(10000);
  assert.deepEqual([x.snapshot().phase, x.snapshot().checks, x.tunnels[0].trafficCalls, x.timers.size],
    ['running', 3, 3, 2]);

  x.events.length = 0;
  x.service.stop();
  assert.deepEqual([x.snapshot().phase, x.snapshot().errorCode], ['stopping', 'none']);
  await x.advance(0);

  const last = x.snapshot();
  assert.deepEqual([last.phase, last.checks, last.errorCode, x.timers.size], ['idle', 3, 'none', 0]);
  assert.deepEqual(x.events, [
    'monitor.close', 'tun.stop', 'engine.stop', 'engine.state', 'vpn.destroy', 'route:original', 'core.close',
  ]);
  assert.deepEqual(x.requests.slice(-3), ['tun.stop', 'engine.stop', 'engine.state']);
  assert.deepEqual([
    x.tunnels[0].owned, x.route(), x.owned(), x.peak(), x.tunnels[0].destroyCalls,
    x.tunnels[0].routeChecks, x.monitors[0].closeCalls,
  ], [false, 'original', 0, 1, 1, 1, 1]);
  assert(x.sessions.every(session => session.closed && session.closeCalls === 1));
  assert(x.logs.includes('extension.vpn_restored'));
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
    } else {
      await x.advance(0);
      await x.advance(5000);
      assert.deepEqual([x.snapshot().checks, x.tunnels[0].trafficCalls], [2, 2]);
      x.events.length = 0;
      x.monitors[0].fail();
      assert.deepEqual([x.snapshot().phase, x.snapshot().errorCode], ['stopping', 'check']);
      await x.advance(0);
      assert.deepEqual(x.events, [
        'monitor.close', 'tun.stop', 'engine.stop', 'engine.state', 'vpn.destroy', 'route:original', 'core.close',
      ]);
      assert.deepEqual([x.snapshot().phase, x.snapshot().checks, x.snapshot().errorCode, x.timers.size],
        ['idle', 2, 'check', 0]);
    }
    assert.deepEqual([x.tunnels[0].destroyCalls, x.tunnels[0].routeChecks, x.monitors[0].closeCalls],
      [1, 1, 1]);
    assert(x.sessions.every(session => session.closed && session.closeCalls === 1));
    assert(x.logs.includes('extension.vpn_restored'));
  }
});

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
      ? ['monitor.close', 'tun.stop', 'engine.stop', 'vpn.destroy', 'route:original', 'core.close']
      : ['monitor.close', 'tun.stop', 'engine.stop', 'engine.state', 'vpn.destroy', 'route:original', 'core.close'];
    assert.deepEqual(x.events, expected);
    assert.deepEqual([x.snapshot().phase, x.snapshot().checks, x.snapshot().errorCode, x.timers.size],
      ['cleanupUnknown', 1, 'cleanup', 0]);
    assert.deepEqual([
      x.tunnels[0].destroyCalls, x.tunnels[0].routeChecks, x.monitors[0].closeCalls,
      x.requests.filter(method => method === 'tun.stop').length,
      x.requests.filter(method => method === 'engine.stop').length,
    ], [1, 1, 1, 1, 1]);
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
    x.requests.filter(method => method === 'engine.stop').length,
  ], [0, 1, 'original', 2, 1, 1, 1, 1]);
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
  assert.deepEqual([x.tunnels.length, x.sessions.length, x.monitors.length, x.owned(), x.peak(), x.route()],
    [2, 2, 1, 1, 1, 'tunnel']);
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
    'monitor.close', 'tun.stop', 'engine.stop', 'engine.state', 'vpn.destroy', 'route:original', 'core.close',
  ]);
  assert.deepEqual([x.owned(), x.peak(), x.route(), x.sessions.every(session => session.closed)],
    [0, 1, 'original', true]);
  assert.deepEqual([x.tunnels[0].destroyCalls, x.tunnels[1].destroyCalls, x.tunnels[1].routeChecks], [1, 1, 1]);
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
    assert(x.sessions.every(session => session.closeCalls === 1));
  });
}
