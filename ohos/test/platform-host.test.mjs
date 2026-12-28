import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { sandbox } from './service-fixture.mjs';

const INITIAL_DELAY = 300;
const PRIMARY_DELAY = 180;
const ALTERNATE_DELAY = 420;

function setup(options = {}) {
  const events = [], sessions = [], calls = [], replies = [];
  let route = 'original';
  function open() {
    let checks = 0, delays = 0;
    const session = {
      openSocketGuard(callback) {
        events.push('open');
        if (options.openFailed) throw new Error('busy');
        this.protect = fd => new Promise(resolve => callback(fd, ok => {
          replies.push([fd, ok]);
          resolve(ok);
        }));
      },
      async checkSocketBatch() {
        events.push('batch');
        const answers = await Promise.all(Array.from({ length: 32 }, (_, n) => this.protect(100 + n)));
        if (!answers.every(Boolean)) throw new Error('protection denied');
        if (options.lostRoute) route = 'unknown';
      },
      async checkServiceProxy(alternate) {
        assert.equal(alternate, checks % 2 === 1);
        events.push('proxy');
        if (!await this.protect(200 + checks)) throw new Error('protect');
        return 45000 + ++checks;
      },
      async checkServiceDelay(alternate) {
        assert.equal(alternate, delays % 2 === 1);
        events.push('delay');
        if (!await this.protect(300 + delays)) throw new Error('protect');
        ++delays;
      },
      closeSocketGuard() {
        events.push('close');
        this.closed = true;
        if (options.closeFailed) throw new Error('close failed');
      },
      socketGuardDrained() {
        assert(this.closed);
        if (options.drainFailed) throw new Error('unavailable');
        if (options.pending?.()) return false;
        events.push('drained');
        return true;
      },
      route: () => route,
      async request(frame) {
        const { id, method, params } = JSON.parse(frame);
        assert.equal(method, 'core.stats');
        assert.deepEqual(params, { view: 'detail' });
        return JSON.stringify({ id, jsonrpc: '2.0', result: { tun: {
          rxPackets: checks, tcpAccepted: checks, txErrors: 0, tcpRefused: 0, rxDropped: 0,
        } } });
      },
      close() { events.push('session.close'); },
    };
    sessions.push(session);
    return session;
  }
  const vpn = {
    async generateVpnId() { return 'local'; },
    async create(config) {
      assert.deepEqual(config.trustedApplications, ['self']);
      assert.deepEqual(config.routes.map(r => r.destination), [{ address: { address: '192.0.2.2', family: 1 }, prefixLength: 32 }]);
      assert.deepEqual(config.dnsAddresses, []);
      route = 'tunnel';
      return 42;
    },
    protect(fd) {
      calls.push(fd);
      return options.protect ? options.protect(fd) : Promise.resolve();
    },
    async destroy(id) {
      assert.equal(id, 'local');
      route = 'original';
      events.push('destroy');
    },
  };
  const x = sandbox({
    '@kit.PerformanceAnalysisKit': { hilog: { info() {}, error() {} } },
    '@kit.NetworkKit': { vpnExtension: { createVpnConnection: () => vpn } },
    'libflclash_bridge.so': { default: { serviceLab: options.lab ?? true, open } },
  });
  const { CoreClient } = x.load('extension/CoreClient');
  x.load('extension/PlatformHost');
  x.load('extension/ProbeConfig');
  const { SystemTunnel } = x.load('extension/SystemTunnel');
  const service = new x.TunnelCoordinator('test', async lease => {
    lease.attaching();
    const client = new CoreClient();
    const tunnel = new SystemTunnel({ applicationInfo: { name: 'self' } }, lease.active);
    try {
      await tunnel.create(client);
      await tunnel.verify(client, lease);
      let expectedPort = 45001;
      assert.equal(await tunnel.checkTraffic(client), expectedPort);
      await tunnel.serveDelay(false);
      await lease.hold(INITIAL_DELAY, async alternate => {
        assert.equal(await tunnel.checkTraffic(client, expectedPort % 2 === 1), ++expectedPort);
        await tunnel.serveDelay(alternate);
        return alternate ? ALTERNATE_DELAY : PRIMARY_DELAY;
      });
    } finally {
      lease.releasing();
      try { await tunnel.destroy(); } catch { lease.uncertain(); }
      client.close();
    }
  }, x.now);
  service.start();
  return { ...x, events, sessions, calls, replies, service, state: () => service.snapshot() };
}

const closed = ['close', 'drained', 'destroy', 'session.close'];

function hostFixture() {
  const calls = [], gates = [], stops = [];
  let active = true, closes = 0;
  const session = {
    openSocketGuard() {},
    checkSocketBatch() { return Promise.resolve(); },
    checkServiceDelay(alternate) {
      calls.push(alternate);
      const gate = Promise.withResolvers();
      gates.push(gate);
      return gate.promise;
    },
    closeSocketGuard() { closes++; },
    socketGuardDrained() { return true; },
  };
  const x = sandbox({
    '@kit.NetworkKit': { vpnExtension: {} },
    'libflclash_bridge.so': { default: {} },
  });
  const { PlatformHost } = x.load('extension/PlatformHost');
  const host = new PlatformHost(session, { protect: () => Promise.resolve() }, {
    active: () => active,
    onStop: callback => stops.push(callback),
  });
  return {
    host, calls, gates, closes: () => closes,
    close() { for (const stop of stops) stop(); },
    deactivate() { active = false; },
  };
}

test('serveDelay enforces liveness, starts the native check at once and rejects a receipt after close', async () => {
  const fixture = hostFixture();
  const live = fixture.host.serveDelay(true);
  assert.equal(typeof live.then, 'function');
  assert.deepEqual(fixture.calls, [true]);
  fixture.gates[0].resolve();
  await live;

  const failed = fixture.host.serveDelay(false);
  assert.deepEqual(fixture.calls, [true, false]);
  fixture.gates[1].reject(new Error('native failure'));
  await assert.rejects(failed, /native failure/);

  const pending = fixture.host.serveDelay(true);
  assert.deepEqual(fixture.calls, [true, false, true]);
  const outcomes = [];
  pending.then(() => outcomes.push('resolved'), () => outcomes.push('rejected'));
  fixture.close();
  fixture.gates[2].resolve();
  await flush();
  assert.deepEqual(outcomes, ['rejected']);
  assert.equal(fixture.closes(), 1);
  assert.throws(() => fixture.host.serveDelay(false), /Inactive|closed|cancel/i);
  assert.deepEqual(fixture.calls, [true, false, true]);

  const inactive = hostFixture();
  inactive.deactivate();
  assert.throws(() => inactive.host.serveDelay(true), /Inactive|closed|cancel/i);
  assert.deepEqual(inactive.calls, []);
});

test('one lab host verifies a 32-socket batch, then serves successive TCP checks until expiry', async () => {
  const jobs = new Map();
  const x = setup({ protect(fd) {
    if (fd >= 200) return Promise.resolve();
    const job = Promise.withResolvers();
    jobs.set(fd, job);
    return job.promise;
  } });
  await x.advance(0);
  assert.equal(jobs.size, 32);
  assert.equal(x.state().phase, 'attaching');
  for (const job of [...jobs.values()].reverse()) job.resolve();
  await x.advance(0);
  assert.deepEqual(x.replies, [...jobs.keys()].reverse().concat(200, 300).map(fd => [fd, true]));
  assert.deepEqual([x.state().phase, x.state().checks, x.state().delayMs], ['running', 1, INITIAL_DELAY]);
  await x.advance(60000);
  assert.deepEqual(x.events, ['open', 'batch', ...Array.from({ length: 12 }, () => ['proxy', 'delay']).flat(), ...closed]);
  assert.deepEqual([x.state().phase, x.state().checks, x.state().delayMs, x.timers.size], ['idle', 12, 0, 0]);
});

test('invalid or late callbacks never touch the VPN, even if the next generation is active', async () => {
  const x = setup();
  await x.advance(0);
  const old = x.sessions[0];
  assert.equal(x.state().delayMs, INITIAL_DELAY);
  for (const fd of [-1, 0, 2, 3.5, Infinity, 2147483648, NaN, '3']) assert.equal(await old.protect(fd), false);
  assert.equal(x.calls.length, 34);
  x.service.stop();
  assert.equal(x.state().delayMs, 0);
  x.service.start();
  await x.advance(0);
  assert.deepEqual([x.state().generation, x.state().delayMs], [2, INITIAL_DELAY]);
  assert.equal(await old.protect(200), false);
  assert.equal(x.calls.length, 68);
  x.service.stop();
  await x.advance(0);
  assert.equal(x.state().delayMs, 0);
  assert.deepEqual(x.events, Array(2).fill(['open', 'batch', 'proxy', 'delay', ...closed]).flat());
});

test('stop interrupts native work synchronously and late OS success cannot activate the next generation', async () => {
  const gate = Promise.withResolvers();
  let pending = true;
  const x = setup({ protect: fd => fd === 201 ? gate.promise : Promise.resolve(), pending: () => pending });
  await x.advance(5000);
  assert.equal(x.calls.at(-1), 201);
  assert.deepEqual([x.state().phase, x.state().alternate, x.state().checking, x.state().delayMs],
    ['running', false, true, INITIAL_DELAY]);
  x.service.stop();
  assert.equal(x.events.at(-1), 'close');
  assert.equal(x.state().delayMs, 0);
  x.service.start();
  gate.resolve();
  await x.advance(100);
  assert.deepEqual(x.replies.at(-1), [201, false]);
  assert.deepEqual([x.state().phase, x.state().delayMs], ['stopping', 0]);
  assert.equal(x.sessions.length, 1);
  assert(!x.events.includes('destroy'));
  pending = false;
  await x.advance(20);
  assert.deepEqual(x.events.slice(-8), [...closed, 'open', 'batch', 'proxy', 'delay']);
  assert.deepEqual([x.state().generation, x.state().phase, x.state().delayMs], [2, 'running', INITIAL_DELAY]);
  x.service.stop();
  await x.advance(0);
  assert.equal(x.state().delayMs, 0);
});

test('stop during the batch denies all pending replies without running a TCP check', async () => {
  const gate = Promise.withResolvers();
  const x = setup({ protect: () => gate.promise });
  await x.advance(0);
  assert.deepEqual([x.state().phase, x.state().delayMs], ['attaching', 0]);
  x.service.stop();
  assert.equal(x.events.at(-1), 'close');
  gate.resolve();
  await x.advance(0);
  assert.deepEqual(x.events, ['open', 'batch', ...closed]);
  assert.equal(x.replies.length, 32);
  assert(x.replies.every(([, ok]) => !ok));
  assert.deepEqual([x.state().checks, x.state().delayMs], [0, 0]);
});

test('one failed promise, sync exception, or lost route fails the batch without a fallback', async () => {
  for (const options of [
    { protect: fd => fd === 115 ? Promise.reject(new Error()) : Promise.resolve() },
    { protect(fd) { if (fd === 131) throw new Error(); return Promise.resolve(); } },
    { lostRoute: true },
  ]) {
    const x = setup(options);
    await x.advance(0);
    assert.deepEqual(x.events, ['open', 'batch', ...closed]);
    assert.deepEqual([x.state().checks, x.state().errorCode, x.state().delayMs], [0, 'startup', 0]);
    assert.equal(x.replies.filter(([, ok]) => !ok).length, options.lostRoute ? 0 : 1);
  }
});

test('ordinary builds never call the lab API and failed registration still closes its session', async () => {
  for (const lab of [true, false]) {
    const x = setup({ lab, openFailed: true });
    await x.advance(0);
    assert.deepEqual(x.events, lab ? ['open', ...closed] : ['destroy', 'session.close']);
    assert.deepEqual([x.state().errorCode, x.state().delayMs, x.calls.length], ['startup', 0, 0]);
  }
});

test('unconfirmed socket cleanup still removes the VPN, marks cleanup unknown and blocks restart', async () => {
  for (const options of [{ pending: () => true }, { closeFailed: true }, { drainFailed: true }]) {
    const x = setup(options);
    await x.advance(0);
    x.service.stop();
    x.service.start();
    await x.advance(2000);
    assert.deepEqual(x.events.slice(-3), ['close', 'destroy', 'session.close']);
    assert.deepEqual([x.state().phase, x.state().delayMs], ['cleanupUnknown', 0]);
    x.service.start();
    assert.equal(x.sessions.length, 1);
    assert.equal(x.timers.size, 0);
  }
});
