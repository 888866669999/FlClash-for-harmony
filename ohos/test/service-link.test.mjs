import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { applicationContext, profileArea, protectedDir } from './profile-area-fixture.mjs';
import { sandbox } from './service-fixture.mjs';

const bundle = 'org.flclash.harmony.dev';
const filesDir = '/app/files';

function setup(options = {}) {
  const listeners = new Map(), queue = [], frames = [], changes = [], stats = {
    starts: 0, stops: 0, opens: 0, closes: 0, observers: 0, runs: 0, releases: 0, checks: 0,
  };
  let extension, socket, current, receipt = '', pending = false;
  const bridge = {
    serviceLab: options.lab ?? true,
    profileTrial: options.profileTrial,
    listenControl(directory) {
      assert.equal(directory, filesDir);
      assert.equal(socket, undefined);
      assert.equal(pending, false);
      stats.opens++;
      socket = {
        markPending() { pending = true; return !options.markFailure; },
        confirmCleanup(value) {
          assert.equal(pending, true);
          if (options.clearFailure) return false;
          receipt = value;
          pending = false;
          return true;
        },
        read() { current = queue.shift(); return current?.raw ?? ''; },
        reply(value) {
          const { raw, resolve } = current;
          current = undefined;
          resolve(options.reply?.(JSON.parse(raw), value) ?? value);
          return true;
        },
        close() {
          stats.closes++;
          socket = undefined;
          for (const item of queue.splice(0)) item.resolve('');
        },
      };
      return socket;
    },
    async readControlResult(directory) {
      assert.equal(directory, filesDir);
      assert(!socket && !pending);
      return options.receipt?.(receipt) ?? receipt;
    },
    async exchangeControl(directory, raw) {
      assert.equal(directory, filesDir);
      const message = JSON.parse(raw);
      frames.push(message);
      if (options.missing || !socket) return pending ? '' : 'absent';
      if (options.offline) return '';
      return new Promise(resolve => queue.push({ raw, resolve }));
    },
  };
  const events = {
    createSubscriberSync: shape => shape,
    async subscribeToEvent(sub, receive) { listeners.set(sub, receive); },
    unsubscribe(sub) { listeners.delete(sub); },
    publish(event, data, ready) {
      for (const receive of [...listeners.values()]) receive({ event, ...data });
      ready();
    },
  };
  const vpnExtension = {
    createVpnObserver: () => ({
      onAuthorizationResult() { stats.observers++; },
      offAuthorizationResult() { stats.observers--; },
    }),
    async startVpnExtensionAbility(want) {
      stats.starts++;
      extension = open(want);
    },
    async stopVpnExtensionAbility() {
      stats.stops++;
      extension.onDestroy();
    },
  };
  class EngineCheck {
    constructor(active, lease) { this.lease = lease; }
    async run(home, system) {
      assert.equal(home, filesDir);
      assert.equal(system.context.filesDir, home);
      assert(pending);
      stats.runs++;
      try {
        this.lease.attaching();
        if (options.startupFailure) throw new Error('no tunnel');
        stats.checks++;
        await this.lease.hold(async () => { stats.checks++; });
      } finally {
        this.lease.releasing();
        await options.release;
        if (options.unknown) this.lease.uncertain();
        stats.releases++;
      }
    }
  }
  const clock = { getUptime: () => x.now(), TimeType: { STARTUP: 0 } };
  const x = sandbox({
    'libflclash_bridge.so': { default: bridge },
    '@kit.ArkTS': { util: { generateRandomUUID: () => randomUUID() } },
    '@kit.NetworkKit': { vpnExtension, VpnExtensionAbility: class {} },
    '@kit.BasicServicesKit': { commonEventManager: events, systemDateTime: clock },
    '@kit.PerformanceAnalysisKit': { hilog: { info() {}, warn() {} } },
    '../profile/ProfileArea': profileArea,
    './ApplyTransaction': { ApplyTransaction: options.ApplyTransaction },
    './EngineCheck': { EngineCheck },
    './SystemTunnel': { SystemTunnel: class { constructor(context) { this.context = context; } } },
  });
  x.modules['../service/TunnelSnapshot'] = x.types;
  x.modules['../service/TunnelCoordinator'] = x.modules['./TunnelCoordinator'];
  x.modules['../service/ControlProtocol'] = x.load('service/ControlProtocol');
  x.load('service/ServiceLink', '../service/ServiceLink');
  x.modules['../diagnostic/ProbeChannel'] = x.load('diagnostic/ProbeChannel');
  x.load('extension/LocalService');
  const Ability = x.load('extension/CoreVpnExtensionAbility').default;
  function open(want) {
    const ability = new Ability();
    ability.context = { ...applicationContext(filesDir), applicationInfo: { name: bundle } };
    ability.onCreate(want);
    return ability;
  }
  function page() {
    const { coreProbe, ProbeKind, ProbeState } = x.load('diagnostic/CoreProbe');
    function changed(state, checks) { changes.push([ProbeState[state], checks]); }
    const show = () => coreProbe.attach(changed, filesDir);
    show();
    return {
      show, hide: () => coreProbe.detach(changed), back: () => coreProbe.cancelDiagnostic(),
      start: () => coreProbe.start(bundle, ProbeKind.Service), stop: () => coreProbe.cancel(),
      diagnostic: () => coreProbe.start(bundle, ProbeKind.Tunnel),
      trial: () => coreProbe.start(bundle, ProbeKind.Trial, applicationContext(filesDir)),
    };
  }
  const ui = page();
  return {
    ...x, ui, page, open, stats, frames, changes, listeners, destroy: () => extension.onDestroy(),
    state: () => changes.at(-1)[0], ops: () => frames.map(frame => frame.op),
    async start(ms = 150) {
      await x.advance(0);
      assert.equal(changes.at(-1)[0], 'Idle');
      ui.start();
      await x.advance(ms);
    },
  };
}

test('same-bundle trial carries the prepared revision to the extension and verifies it only after stop', async () => {
  const calls = [];
  const x = setup({
    async profileTrial(root, op, revision, owner) {
      calls.push([root, op, revision, owner, x.stats.stops]);
      return op === 'prepare' ? '2147483649' : 'ok';
    },
    ApplyTransaction: class {
      constructor(active, owner) { this.owner = owner; }
      async run(root, revision) { calls.push([root, 'apply', revision, this.owner, x.stats.stops]); }
    },
  });
  await x.advance(0);
  x.ui.trial(); x.ui.trial();
  await x.advance(100);
  assert.equal(x.state(), 'TrialPassed');
  const owner = calls[0][3];
  assert.equal(owner.length, 36);
  assert.deepEqual(calls, [
    [protectedDir, 'prepare', 0, owner, 0],
    [protectedDir, 'apply', 2147483649, owner, 0],
    [protectedDir, 'verify', 2147483649, owner, 1],
  ]);
  assert.equal(x.stats.starts, 1);
  assert.equal(x.stats.observers + x.stats.opens + x.stats.runs + x.listeners.size + x.timers.size, 0);
});

test('same-bundle handshake to service: ten serial runs, no competing diagnostic or leaking subscriptions', async () => {
  const x = setup();
  await x.advance(0);
  assert.deepEqual(x.ops(), ['Attach']);
  for (let i = 1; i <= 10; i++) {
    x.ui.start(); x.ui.start();
    await x.advance(150);
    assert.equal(x.state(), 'ServiceRun');
    x.ui.diagnostic(); x.ui.start();
    await x.advance(10600);
    assert.deepEqual(x.changes.at(-1), ['ServiceRun', 3]);
    assert.equal(x.stats.observers, 0);
    x.ui.stop();
    await x.advance(6000);
    assert.deepEqual(x.changes.at(-1), ['ServiceComplete', 3]);
    assert.deepEqual(Object.values(x.stats), [i, i, i, i, 0, i, i, i * 3]);
    assert.equal(x.listeners.size + x.timers.size, 0);
  }
  assert.equal(x.ops().filter(op => op === 'Start').length, 10);
  assert.equal(x.ops().filter(op => op === 'Stop').length, 10);
  assert.equal(new Set(x.frames.map(frame => frame.id)).size, x.frames.length);
});

test('two page reconnections and a new controller attach without restarting, then auto-release at 60 seconds', async () => {
  const x = setup();
  await x.start();
  for (let i = 0; i < 2; i++) {
    x.ui.back(); x.ui.hide();
    const count = x.frames.length;
    await x.advance(5500);
    assert.equal(x.frames.length, count);
    x.ui.show();
    assert.equal(x.state(), 'ServiceConnect');
    await x.advance(50);
    assert.deepEqual(x.changes.at(-1), ['ServiceRun', i + 2]);
  }
  x.ui.hide();
  const replacement = x.page();
  replacement.start();
  await x.advance(100);
  assert.equal(x.state(), 'ServiceRun');
  await x.advance(48900);
  assert.equal(x.stats.releases, 1);
  await x.advance(5500);
  assert.deepEqual(x.changes.at(-1), ['ServiceComplete', 12]);
  assert.equal(x.stats.starts, 1);
  assert.equal(x.stats.stops, 1);
  assert.equal(x.ops().includes('Stop'), false);
  assert.equal(x.timers.size, 0);
});

test('a page missing the entire terminal window recovers the final count without replay or background polling', async () => {
  const x = setup();
  await x.start();
  assert.deepEqual(x.changes.at(-1), ['ServiceRun', 1]);
  x.ui.hide();
  const frames = x.frames.length;
  await x.advance(70000);
  assert.equal(x.frames.length, frames);
  assert.equal(x.stats.closes, 1);
  x.ui.show();
  await x.advance(0);
  assert.deepEqual(x.changes.at(-1), ['ServiceComplete', 12]);
  assert.deepEqual(x.ops().slice(frames), ['GetSnapshot']);
  assert.equal(x.timers.size, 0);
  x.ui.start();
  await x.advance(150);
  assert.deepEqual(x.changes.at(-1), ['ServiceRun', 1]);
  assert.equal(x.stats.starts, 2);
});

for (const [name, receipt] of [
  ['missing', () => ''], ['malformed', () => '{'], ['oversized', value => value.padEnd(1025)],
  ['other instance', value => JSON.stringify({ ...JSON.parse(value), instance: randomUUID() })],
  ['still running', value => JSON.stringify({ ...JSON.parse(value), phase: 'running' })],
  ['older count', value => JSON.stringify({ ...JSON.parse(value), checks: 0 })],
  ['wrong generation', value => JSON.stringify({ ...JSON.parse(value), generation: 2 })],
]) {
  test(`cleanup receipt cannot clear a lost link or rearm Start: ${name}`, async () => {
    const x = setup({ receipt });
    await x.start();
    x.ui.hide();
    await x.advance(66000);
    x.ui.show();
    await x.advance(3500);
    x.ui.start();
    assert.equal(x.state(), 'ServiceLost');
    assert.equal(x.stats.starts, 1);
    assert.equal(x.timers.size, 0);
  });
}

test('a page detached immediately after Stop recovers the same count with no second Stop', async () => {
  const x = setup();
  await x.start();
  await x.advance(5500);
  x.ui.stop(); x.ui.hide();
  await x.advance(6000);
  assert.equal(x.stats.closes, 1);
  x.ui.show();
  await x.advance(0);
  assert.deepEqual(x.changes.at(-1), ['ServiceComplete', 2]);
  assert.equal(x.ops().filter(op => op === 'Stop').length, 1);
  assert.equal(x.timers.size, 0);
});

test('a missed startup failure is not reported as success or inherited by a new controller', async () => {
  const x = setup({ startupFailure: true });
  await x.start();
  x.ui.hide();
  await x.advance(6000);
  x.ui.show();
  await x.advance(0);
  assert.equal(x.state(), 'ServiceFailed');
  x.ui.hide();
  x.page();
  await x.advance(0);
  assert.equal(x.state(), 'Idle');
});

test('a lost Start response reconciles through Attach without replay, even after a detached stop', async () => {
  const x = setup({ reply: frame => frame.op === 'Start' ? '' : undefined });
  await x.start(50);
  assert.equal(x.ops().at(-1), 'Start');
  x.ui.stop(); x.ui.hide();
  await x.advance(1500);
  assert.deepEqual(x.ops(), ['Attach', 'Attach', 'Start', 'Attach', 'Stop']);
  assert.equal(x.stats.releases, 1);
  x.ui.show();
  await x.advance(5000);
  assert.deepEqual(x.changes.at(-1), ['ServiceComplete', 1]);
  assert.equal(x.timers.size, 0);
});

test('detaching during a failed Stop keeps its retry, without infinite polling after loss', async () => {
  const options = {};
  const x = setup(options);
  await x.start();
  options.offline = true;
  x.ui.stop();
  await x.advance(1);
  x.ui.hide();
  await x.advance(11000);
  assert.deepEqual(x.ops().slice(3), ['GetSnapshot', 'Attach', 'Attach']);
  assert.equal(x.stats.releases, 0);
  options.offline = false;
  x.ui.show();
  await x.advance(6000);
  assert.equal(x.state(), 'ServiceComplete');
  assert.equal(x.stats.releases, 1);
});

test('an unbound page cannot stop an unobserved instance, and a second ability cannot stop the owner', async () => {
  const x = setup();
  await x.start();
  const other = x.open({ parameters: { request: randomUUID() } });
  other.onDestroy();
  x.ui.hide();
  const replacement = x.page();
  replacement.stop();
  await x.advance(1010);
  assert.equal(x.state(), 'ServiceRun');
  assert.equal(x.ops().includes('Stop'), false);
  assert.equal(x.stats.stops, 0);
  replacement.stop();
  await x.advance(5500);
  assert.equal(x.state(), 'ServiceComplete');
  assert.equal(x.stats.stops, 1);
});

test('an unconfirmed release blocks the next start, even after the endpoint vanishes', async () => {
  const gate = Promise.withResolvers();
  const x = setup({ release: gate.promise });
  await x.start();
  x.ui.stop();
  await x.advance(7500);
  assert.equal(x.state(), 'ServiceLost');
  assert.equal(x.stats.closes, 0);
  gate.resolve();
  await x.advance(11000);
  x.ui.start(); x.ui.diagnostic();
  assert.equal(x.stats.starts, 1);
  assert.equal(x.stats.closes, 1);
  assert.equal(x.state(), 'ServiceLost');
  assert.equal(x.timers.size, 0);
});

for (const failure of ['unknown', 'markFailure', 'clearFailure', 'destroy', 'none']) {
  test(`a new controller only sees absence after confirmed cleanup: ${failure}`, async () => {
    const x = setup({ [failure]: true });
    await x.start();
    x.ui.hide();
    if (failure === 'destroy') x.destroy(); else x.ui.stop();
    await x.advance(11000);
    assert.equal(x.stats.closes, 1);
    assert.equal(x.stats.runs, failure === 'markFailure' ? 0 : 1);
    const next = x.page();
    await x.advance(3000);
    assert.equal(x.state(), failure === 'none' ? 'Idle' : 'ServiceLost');
    next.start();
    await x.advance(150);
    assert.equal(x.stats.starts, failure === 'none' ? 2 : 1);
  });
}

test('startup failure becomes a confirmed failure only after the extension has drained', async () => {
  const x = setup({ startupFailure: true });
  await x.start();
  assert.equal(x.state(), 'ServiceDrain');
  await x.advance(5400);
  assert.equal(x.state(), 'ServiceFailed');
  assert.equal(x.stats.checks, 0);
  assert.equal(x.stats.closes, 1);
});

test('non-lab build rejects service requests without opening an endpoint or starting an engine', async () => {
  const x = setup({ lab: false });
  await x.start();
  assert.equal(x.state(), 'StartFailed');
  assert.deepEqual([x.stats.opens, x.stats.runs, x.stats.stops, x.timers.size], [0, 0, 1, 0]);
});
