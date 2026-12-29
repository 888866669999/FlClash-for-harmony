import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { applicationContext, profileArea, protectedDir } from './profile-area-fixture.mjs';
import { sandbox } from './service-fixture.mjs';

const bundle = 'org.flclash.harmony.dev';
const filesDir = '/app/files';
const FIRST_DELAY = 300;
const PRIMARY_DELAY = 180;
const ALTERNATE_DELAY = 420;
const nodeDelay = alternate => alternate ? ALTERNATE_DELAY : PRIMARY_DELAY;

function setup(options = {}) {
  const listeners = new Map(), queue = [], frames = [], changes = [], states = [];
  let lastSnapshot, lastRates;
  const engine = { checks: [], active: 0, peak: 0 };
  const stats = {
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
          try {
            const parsed = JSON.parse(value);
            if (parsed?.state) states.push(parsed.state);
          } catch {}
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
        engine.checks.push(false);
        await this.lease.hold(options.firstDelay ?? FIRST_DELAY, async alternate => {
          stats.checks++;
          engine.checks.push(alternate);
          engine.active++;
          engine.peak = Math.max(engine.peak, engine.active);
          try {
            if (options.verify) await options.verify(alternate, engine.checks.length - 1, engine);
          } finally {
            engine.active--;
          }
          return (options.delay ?? nodeDelay)(alternate, engine.checks.length - 1, engine);
        }, options.sample);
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
    '@kit.AbilityKit': { UIAbility: class {} },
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
    const { coreProbe, ProbeKind, ProbeState } = x.load('diagnostic/CoreProbe', '../diagnostic/CoreProbe');
    const EntryAbility = x.load('entryability/EntryAbility').default;
    const entry = new EntryAbility();
    function changed(state, checks, snapshot, rates) {
      lastRates = rates;
      const name = ProbeState[state];
      changes.push([name, checks]);
      if (name === 'ServiceRun' && snapshot !== undefined) lastSnapshot = { ...snapshot };
    }
    const show = () => coreProbe.attach(changed, filesDir);
    show();
    return {
      show, hide: () => coreProbe.detach(changed), back: () => coreProbe.cancelDiagnostic(),
      start: () => coreProbe.start(bundle, ProbeKind.Service), stop: () => coreProbe.cancel(),
      diagnostic: () => coreProbe.start(bundle, ProbeKind.Tunnel),
      trial: () => coreProbe.start(bundle, ProbeKind.Trial, applicationContext(filesDir)),
      choose: mode => coreProbe.choose(mode),
      visible: active => active ? entry.onForeground() : entry.onBackground(),
    };
  }
  const ui = page();
  return {
    ...x, ui, page, open, stats, engine, frames, changes, listeners, states,
    destroy: () => extension.onDestroy(), snapshot: () => lastSnapshot, rates: () => lastRates,
    state: () => changes.at(-1)[0], ops: () => frames.map(frame => frame.op),
    async start(ms = 150) {
      await x.advance(0);
      assert.equal(changes.at(-1)[0], 'Idle');
      ui.start();
      await x.advance(ms);
    },
  };
}

function selection(snapshot) {
  assert(snapshot, 'Expected a ServiceRun snapshot');
  assert.equal(typeof snapshot.mode, 'string');
  assert.equal(typeof snapshot.alternate, 'boolean');
  assert.equal(typeof snapshot.checking, 'boolean');
  return { mode: snapshot.mode, alternate: snapshot.alternate, checking: snapshot.checking };
}

function assertSelectionFrame(frame) {
  assert(frame, 'Expected a Use* request');
  assert.deepEqual(Object.keys(frame).sort(), ['generation', 'id', 'instance', 'op', 'ticket', 'v']);
  assert.equal(frame.v, 1);
  assert.equal(frame.generation, 1);
  assert.equal(frame.ticket, '');
  assert.equal(typeof frame.instance, 'string');
  assert(frame.instance.length > 0);
}

async function stopAndVerifyCleanup(x, checks) {
  x.ui.stop();
  await x.advance(6500);
  assert.equal(x.state(), 'ServiceComplete');
  if (checks !== undefined) assert.deepEqual(x.changes.at(-1), ['ServiceComplete', checks]);
  assert.deepEqual([
    x.stats.starts, x.stats.stops, x.stats.runs, x.stats.releases, x.stats.opens, x.stats.closes,
    x.stats.observers, x.listeners.size, x.timers.size,
  ], [1, 1, 1, 1, 1, 1, 0, 0, 0]);
  assert(x.states.some(state => state.phase === 'stopping' && state.delayMs === 0));
  const terminal = x.states.at(-1);
  assert.deepEqual([terminal?.phase, terminal?.delayMs], ['idle', 0]);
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
  assert.deepEqual([x.snapshot().checks, x.snapshot().alternate, x.snapshot().delayMs],
    [1, false, FIRST_DELAY]);
  for (let i = 0; i < 2; i++) {
    x.ui.back(); x.ui.hide();
    const count = x.frames.length;
    await x.advance(5500);
    assert.equal(x.frames.length, count);
    x.ui.show();
    assert.equal(x.state(), 'ServiceConnect');
    await x.advance(50);
    assert.deepEqual(x.changes.at(-1), ['ServiceRun', i + 2]);
    assert.deepEqual([x.snapshot().alternate, x.snapshot().delayMs],
      [i === 0, i === 0 ? ALTERNATE_DELAY : PRIMARY_DELAY]);
  }
  x.ui.hide();
  const replacement = x.page();
  replacement.start();
  await x.advance(100);
  assert.equal(x.state(), 'ServiceRun');
  assert.deepEqual([x.snapshot().alternate, x.snapshot().delayMs], [false, PRIMARY_DELAY]);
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
  assert.deepEqual(x.ops().slice(3), ['Attach', 'Attach', 'Attach']);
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

for (const failure of ['unknown', 'markFailure', 'clearFailure', 'none', 'destroy', 'destroyTimeout', 'destroyUnknown', 'destroyNoReceipt']) {
  test(`a new controller only sees absence after confirmed cleanup: ${failure}`, async () => {
    const confirmed = failure === 'none' || failure === 'destroy';
    const gate = Promise.withResolvers();
    const x = setup({
      markFailure: failure === 'markFailure',
      clearFailure: failure === 'clearFailure' || failure === 'destroyNoReceipt',
      unknown: failure === 'unknown' || failure === 'destroyUnknown',
      release: gate.promise,
    });
    await x.start();
    x.ui.hide();
    if (failure.startsWith('destroy')) {
      x.destroy();
      await x.advance(failure === 'destroyTimeout' ? 5001 : 200);
      assert.equal(x.stats.closes, failure === 'destroyTimeout' ? 1 : 0);
      assert.equal(x.stats.releases, 0);
    } else {
      x.ui.stop();
    }
    gate.resolve();
    await x.advance(11000);
    assert.equal(x.stats.closes, 1);
    assert.equal(x.stats.runs, failure === 'markFailure' ? 0 : 1);
    assert.equal(x.stats.releases, x.stats.runs);
    const next = x.page();
    await x.advance(3000);
    assert.equal(x.state(), confirmed ? 'Idle' : 'ServiceLost');
    next.start();
    await x.advance(150);
    assert.equal(x.stats.starts, confirmed ? 2 : 1);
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

test('selection starts on primary in auto and alternates every five seconds', async () => {
  const x = setup();
  const modes = x.types.SelectionMode;
  assert.equal(modes.Auto, 'auto');
  assert.equal(modes.Primary, 'primary');
  assert.equal(modes.Alternate, 'alternate');
  await x.start();
  assert.deepEqual(selection(x.snapshot()), { mode: modes.Auto, alternate: false, checking: false });
  assert.deepEqual([x.snapshot().checks, x.snapshot().delayMs], [1, FIRST_DELAY]);
  assert.deepEqual(x.engine.checks, [false]);
  await x.advance(4000);
  assert.deepEqual(x.engine.checks, [false]);
  assert.deepEqual(selection(x.snapshot()), { mode: modes.Auto, alternate: false, checking: false });
  assert.equal(x.snapshot().delayMs, FIRST_DELAY);
  await x.advance(2000);
  assert.deepEqual(x.engine.checks, [false, true]);
  assert.deepEqual(selection(x.snapshot()), { mode: modes.Auto, alternate: true, checking: false });
  assert.deepEqual([x.snapshot().checks, x.snapshot().delayMs], [2, ALTERNATE_DELAY]);
  await x.advance(5200);
  assert.deepEqual(x.engine.checks, [false, true, false]);
  assert.deepEqual(selection(x.snapshot()), { mode: modes.Auto, alternate: false, checking: false });
  assert.deepEqual([x.snapshot().checks, x.snapshot().delayMs], [3, PRIMARY_DELAY]);
  await stopAndVerifyCleanup(x, 3);
});

test('choosing a new manual mode validates even when it targets the last verified node', async () => {
  const gate = Promise.withResolvers();
  const x = setup({
    async verify(alternate, count) {
      if (count === 1) await gate.promise;
    },
  });
  const modes = x.types.SelectionMode;
  await x.start();
  x.ui.choose(modes.Primary);
  await x.advance(2200);
  assert.deepEqual(x.engine.checks, [false, false]);
  assert.equal(x.engine.active, 1);
  assert.deepEqual(selection(x.snapshot()), { mode: modes.Primary, alternate: false, checking: true });
  assert.equal(x.snapshot().delayMs, FIRST_DELAY);
  const frames = x.frames.filter(frame => frame.op === 'UsePrimary');
  assert(frames.length >= 1);
  for (const frame of frames) assertSelectionFrame(frame);
  gate.resolve();
  await x.advance(2200);
  assert.equal(x.engine.active, 0);
  assert.deepEqual(x.engine.checks, [false, false]);
  assert.deepEqual(selection(x.snapshot()), { mode: modes.Primary, alternate: false, checking: false });
  assert.deepEqual([x.snapshot().checks, x.snapshot().delayMs], [2, PRIMARY_DELAY]);
  await stopAndVerifyCleanup(x, 2);
});

test('manual selection validates immediately, dedupes repeats, and rechecks the chosen node every five seconds', async () => {
  const gate = Promise.withResolvers();
  const x = setup({
    async verify(alternate, count) {
      if (count === 1) await gate.promise;
    },
  });
  const modes = x.types.SelectionMode;
  await x.start();
  x.ui.choose(modes.Alternate);
  await x.advance(2200);
  const alternateFrames = x.frames.filter(frame => frame.op === 'UseAlternate');
  assert(alternateFrames.length >= 1);
  for (const frame of alternateFrames) assertSelectionFrame(frame);
  assert.deepEqual(x.engine.checks, [false, true]);
  assert.equal(x.engine.active, 1);
  assert.deepEqual(selection(x.snapshot()), { mode: modes.Alternate, alternate: false, checking: true });
  assert.equal(x.snapshot().delayMs, FIRST_DELAY);
  x.ui.choose(modes.Alternate); x.ui.choose(modes.Alternate);
  await x.advance(300);
  assert.deepEqual(x.engine.checks, [false, true]);
  assert.equal(x.engine.active, 1);
  gate.resolve();
  await x.advance(2200);
  assert.equal(x.engine.active, 0);
  assert.deepEqual(x.engine.checks, [false, true]);
  assert.deepEqual(selection(x.snapshot()), { mode: modes.Alternate, alternate: true, checking: false });
  assert.deepEqual([x.snapshot().checks, x.snapshot().delayMs], [2, ALTERNATE_DELAY]);
  x.ui.choose(modes.Alternate); x.ui.choose(modes.Alternate);
  await x.advance(300);
  assert.deepEqual(x.engine.checks, [false, true]);
  await x.advance(5200);
  assert.deepEqual(x.engine.checks, [false, true, true]);
  assert.deepEqual(selection(x.snapshot()), { mode: modes.Alternate, alternate: true, checking: false });
  assert.deepEqual([x.snapshot().checks, x.snapshot().delayMs], [3, ALTERNATE_DELAY]);
  x.ui.choose(modes.Primary);
  await x.advance(2200);
  const primaryFrames = x.frames.filter(frame => frame.op === 'UsePrimary');
  assert(primaryFrames.length >= 1);
  for (const frame of primaryFrames) assertSelectionFrame(frame);
  assert.deepEqual(x.engine.checks, [false, true, true, false]);
  assert.deepEqual(selection(x.snapshot()), { mode: modes.Primary, alternate: false, checking: false });
  assert.deepEqual([x.snapshot().checks, x.snapshot().delayMs], [4, PRIMARY_DELAY]);
  x.ui.choose(modes.Primary);
  await x.advance(300);
  assert.deepEqual(x.engine.checks, [false, true, true, false]);
  await x.advance(5200);
  assert.deepEqual(x.engine.checks, [false, true, true, false, false]);
  assert.deepEqual(selection(x.snapshot()), { mode: modes.Primary, alternate: false, checking: false });
  assert.deepEqual([x.snapshot().checks, x.snapshot().delayMs], [5, PRIMARY_DELAY]);
  await stopAndVerifyCleanup(x, 5);
});

test('returning to auto waits five seconds before rotating from the last verified node', async () => {
  const gate = Promise.withResolvers();
  const x = setup({
    async verify(alternate, count) {
      if (count === 1) await gate.promise;
    },
  });
  const modes = x.types.SelectionMode;
  await x.start();
  x.ui.choose(modes.Alternate);
  await x.advance(2200);
  gate.resolve();
  await x.advance(1200);
  assert.deepEqual(x.engine.checks, [false, true]);
  assert.deepEqual(selection(x.snapshot()), { mode: modes.Alternate, alternate: true, checking: false });
  assert.equal(x.snapshot().delayMs, ALTERNATE_DELAY);
  await x.advance(1500);
  assert.deepEqual(x.engine.checks, [false, true]);
  x.ui.choose(modes.Auto);
  await x.advance(1000);
  const autoFrames = x.frames.filter(frame => frame.op === 'UseAuto');
  assert(autoFrames.length >= 1);
  for (const frame of autoFrames) assertSelectionFrame(frame);
  assert.deepEqual(x.engine.checks, [false, true]);
  assert.deepEqual(selection(x.snapshot()), { mode: modes.Auto, alternate: true, checking: false });
  assert.equal(x.snapshot().delayMs, ALTERNATE_DELAY);
  await x.advance(3000);
  assert.deepEqual(x.engine.checks, [false, true]);
  await x.advance(2600);
  assert.deepEqual(x.engine.checks, [false, true, false]);
  assert.deepEqual(selection(x.snapshot()), { mode: modes.Auto, alternate: false, checking: false });
  assert.deepEqual([x.snapshot().checks, x.snapshot().delayMs], [3, PRIMARY_DELAY]);
  await stopAndVerifyCleanup(x, 3);
});

test('choose requires an observed ServiceRun and reattaching adopts the current selection snapshot', async () => {
  const x = setup();
  const modes = x.types.SelectionMode;
  x.ui.choose(modes.Alternate);
  await x.advance(200);
  assert.equal(x.frames.some(frame => frame.op.startsWith('Use')), false);
  await x.start();
  assert.deepEqual(selection(x.snapshot()), { mode: modes.Auto, alternate: false, checking: false });
  x.ui.choose(modes.Alternate);
  await x.advance(2200);
  assert.deepEqual(selection(x.snapshot()), { mode: modes.Alternate, alternate: true, checking: false });
  assert.deepEqual([x.snapshot().checks, x.snapshot().delayMs], [2, ALTERNATE_DELAY]);
  assert.deepEqual(x.engine.checks, [false, true]);
  x.ui.hide();
  const frameCount = x.frames.length;
  x.ui.choose(modes.Primary);
  await x.advance(5200);
  assert.equal(x.frames.length, frameCount);
  assert.deepEqual(x.engine.checks, [false, true, true]);
  x.page();
  await x.advance(1400);
  assert.equal(x.state(), 'ServiceRun');
  assert.deepEqual(selection(x.snapshot()), { mode: modes.Alternate, alternate: true, checking: false });
  assert.deepEqual([x.snapshot().checks, x.snapshot().delayMs], [3, ALTERNATE_DELAY]);
  const resumed = x.ops().slice(frameCount);
  assert.equal(resumed.some(op => op.startsWith('Use')), false);
  assert(resumed.includes('GetSnapshot') || resumed.includes('Attach'));
  await stopAndVerifyCleanup(x);
});

test('more than twenty rapid choices collapse to the final intent without concurrent verification', async () => {
  const gate = Promise.withResolvers();
  const x = setup({
    async verify(alternate, count) {
      if (count === 1) await gate.promise;
    },
  });
  const modes = x.types.SelectionMode;
  await x.start();
  x.ui.choose(modes.Alternate);
  await x.advance(2200);
  assert.equal(x.engine.active, 1);
  assert.deepEqual(x.engine.checks, [false, true]);
  assert.equal(x.snapshot().delayMs, FIRST_DELAY);
  for (let i = 0; i < 23; i++) {
    x.ui.choose([modes.Primary, modes.Alternate, modes.Auto][i % 3]);
  }
  x.ui.choose(modes.Primary);
  await x.advance(2500);
  assert.equal(x.engine.active, 1);
  assert.equal(x.engine.peak, 1);
  assert.deepEqual(x.engine.checks, [false, true]);
  gate.resolve();
  await x.advance(2500);
  assert.equal(x.engine.active, 0);
  assert.equal(x.engine.peak, 1);
  assert(x.engine.checks.length <= 3);
  assert.equal(x.engine.checks.at(-1), false);
  assert.deepEqual(selection(x.snapshot()), { mode: modes.Primary, alternate: false, checking: false });
  assert.equal(x.snapshot().delayMs, PRIMARY_DELAY);
  for (const frame of x.frames.filter(frame => frame.op.startsWith('Use'))) assertSelectionFrame(frame);
  await stopAndVerifyCleanup(x);
});

test('stop wins over an in-flight selection and queued choices, then releases everything', async () => {
  const gate = Promise.withResolvers();
  const x = setup({
    async verify(alternate, count) {
      if (count === 1) await gate.promise;
    },
  });
  const modes = x.types.SelectionMode;
  await x.start();
  x.ui.choose(modes.Alternate);
  await x.advance(2200);
  assert.deepEqual(selection(x.snapshot()), { mode: modes.Alternate, alternate: false, checking: true });
  assert.equal(x.snapshot().delayMs, FIRST_DELAY);
  for (let i = 0; i < 20; i++) x.ui.choose(i % 2 ? modes.Primary : modes.Alternate);
  x.ui.choose(modes.Primary);
  x.ui.stop();
  await x.advance(1500);
  assert.equal(x.state(), 'ServiceDrain');
  const stopAt = x.ops().lastIndexOf('Stop');
  assert(stopAt >= 0);
  assert.deepEqual(x.engine.checks, [false, true]);
  assert.equal(x.engine.active, 1);
  x.ui.choose(modes.Alternate);
  gate.resolve();
  await x.advance(6500);
  assert.equal(x.state(), 'ServiceComplete');
  assert.deepEqual(x.changes.at(-1), ['ServiceComplete', 1]);
  assert.deepEqual(x.engine.checks, [false, true]);
  assert.equal(x.ops().slice(stopAt + 1).some(op => op.startsWith('Use')), false);
  assert.deepEqual([
    x.stats.starts, x.stats.stops, x.stats.runs, x.stats.releases, x.stats.opens, x.stats.closes,
    x.stats.observers, x.listeners.size, x.timers.size,
  ], [1, 1, 1, 1, 1, 1, 0, 0, 0]);
  assert(x.states.some(state => state.phase === 'stopping' && state.delayMs === 0));
  assert(x.states.some(state => state.phase === 'idle' && state.checks === 1 && state.delayMs === 0));
});

test('a lost selection receipt is not replayed and reattaching reads the live snapshot before cleanup', async () => {
  const gate = Promise.withResolvers();
  const x = setup({
    reply: frame => frame.op === 'UseAlternate' ? '' : undefined,
    async verify(alternate, count) {
      if (count === 1) await gate.promise;
    },
  });
  const modes = x.types.SelectionMode;
  await x.start();
  x.ui.choose(modes.Alternate);
  await x.advance(2600);
  const alternateFrames = x.frames.filter(frame => frame.op === 'UseAlternate');
  assert.equal(alternateFrames.length, 1);
  assertSelectionFrame(alternateFrames[0]);
  const useAt = x.ops().indexOf('UseAlternate');
  assert(x.ops().slice(useAt + 1).includes('Attach'));
  assert.equal(x.engine.active, 1);
  assert.deepEqual(x.engine.checks, [false, true]);
  assert.equal(x.state(), 'ServiceRun');
  assert.deepEqual(selection(x.snapshot()), { mode: modes.Alternate, alternate: false, checking: true });
  assert.equal(x.snapshot().delayMs, FIRST_DELAY);
  await x.advance(1500);
  assert.equal(x.frames.filter(frame => frame.op === 'UseAlternate').length, 1);
  assert.equal(x.state(), 'ServiceRun');
  gate.resolve();
  await x.advance(2200);
  assert.equal(x.engine.active, 0);
  assert.deepEqual(selection(x.snapshot()), { mode: modes.Alternate, alternate: true, checking: false });
  assert.deepEqual([x.snapshot().checks, x.snapshot().delayMs], [2, ALTERNATE_DELAY]);
  await stopAndVerifyCleanup(x, 2);
  assert.equal(x.frames.filter(frame => frame.op === 'UseAlternate').length, 1);
});

for (const hidden of ['page', 'background']) {
  for (const end of ['stop', 'expiry']) {
    test(`visible traffic across ${hidden}, burst selection, lost response and ${end}`, async () => {
      const samples = [];
      let drop = true;
      const x = setup({
        async sample() {
          const at = x.now();
          samples.push(at);
          return { upload: 234 + at * 3, download: 43 + at * 7 };
        },
        reply(frame) {
          if (drop && frame.op === 'UsePrimary') {
            drop = false;
            return '';
          }
        },
      });
      await x.start();
      const instance = x.snapshot().instance;
      assert.equal(x.rates(), undefined);
      assert.equal(x.snapshot().delayMs, FIRST_DELAY);
      x.ui.choose('alternate');
      await x.advance(3700);
      assert.equal(x.snapshot().alternate, true);
      assert.equal(x.snapshot().delayMs, ALTERNATE_DELAY);
      const before = x.snapshot().traffic;
      assert.deepEqual(before, { at: before.at, upload: 234 + 3 * before.at, download: 43 + 7 * before.at });
      assert.deepEqual(x.rates(), { upload: 3000, download: 7000 });
      if (hidden === 'page') x.ui.hide();
      else x.ui.visible(false);
      const lastRequested = samples.at(-1);
      const counts = [samples.length, x.frames.length];
      x.ui.choose('primary');
      await x.advance(7400);
      assert.deepEqual([samples.length, x.frames.length], counts);
      assert(x.engine.checks.length > 2);
      if (hidden === 'page') x.ui.show();
      else x.ui.visible(true);
      await x.advance(100);
      assert.equal(x.snapshot().instance, instance);
      assert.equal(x.snapshot().traffic.at, lastRequested);
      assert.equal(x.rates(), undefined);
      await x.advance(1000);
      assert(x.snapshot().traffic.at > lastRequested);
      assert.equal(x.rates(), undefined);
      await x.advance(1100);
      assert.deepEqual(x.rates(), { upload: 3000, download: 7000 });
      for (let i = 0; i < 21; ++i) x.ui.choose(i % 2 ? 'alternate' : 'primary');
      await x.advance(100);
      assert.equal(x.state(), 'ServiceLost');
      assert.equal(x.rates(), undefined);
      await x.advance(1100);
      assert.equal(x.snapshot().mode, 'primary');
      assert.equal(x.snapshot().delayMs, PRIMARY_DELAY);
      assert.equal(x.rates(), undefined);
      await x.advance(3500);
      assert.deepEqual(x.rates(), { upload: 3000, download: 7000 });
      assert.equal(x.ops().filter(op => op === 'UsePrimary').length, 1);
      const requests = samples.length;
      if (end === 'stop') {
        await stopAndVerifyCleanup(x);
        assert.equal(samples.length, requests);
      } else {
        x.ui.visible(false);
        await x.advance(70000);
        assert.equal(samples.length, requests);
        x.ui.visible(true);
        await x.advance(0);
        assert.equal(x.state(), 'ServiceComplete');
        assert.equal(x.ops().includes('Stop'), false);
      }
      assert.equal(x.rates(), undefined);
      assert(samples.every((at, i) => i === 0 || at - samples[i - 1] >= 1000));
      assert.deepEqual([x.stats.starts, x.stats.runs, x.stats.releases, x.timers.size], [1, 1, 1, 0]);
    });
  }
}

test('background during launch finishes the single handshake without polling or sampling', async () => {
  let reads = 0;
  const x = setup({ sample: async () => ({ upload: ++reads, download: 0 }) });
  await x.advance(0);
  x.ui.start();
  x.ui.visible(false);
  await x.advance(12000);
  assert.deepEqual(x.ops(), ['Attach', 'Attach', 'Start']);
  assert.deepEqual([reads, x.stats.checks], [0, 3]);
  x.ui.visible(true);
  await x.advance(4500);
  assert(reads >= 4);
  assert.equal(x.snapshot().checks, 4);
  await stopAndVerifyCleanup(x);
});
