import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { applicationContext, profileArea, protectedDir } from './profile-area-fixture.mjs';
import { compile } from './ets.mjs';

const bundle = 'org.flclash.harmony.dev';
const name = `${bundle}.CORE_PROBE`;
const request = '11111111-1111-4111-8111-111111111111';
const secret = '22222222-2222-4222-8222-222222222222';
const wrong = '33333333-3333-4333-8333-333333333333';
const loadChannel = compile('diagnostic/ProbeChannel');
const loadExtension = compile('extension/CoreVpnExtensionAbility');
const codes = x => x.sent.map(event => event.code);
const stopWant = x => ({ bundleName: bundle, abilityName: x.EXTENSION });

function setup(options = {}) {
  const subscriptions = [], unsubscribed = [], sent = [], stops = [], runs = [], tunnels = [], logs = [];
  const uuidArgs = [], timers = new Map();
  let callback, timerId = 0;
  const events = {
    createSubscriberSync: value => ({ ...value }),
    async subscribeToEvent(sub, receive) {
      subscriptions.push(sub); if (options.subscribeError) throw new Error('subscribe failed'); callback = receive;
    },
    unsubscribe: sub => unsubscribed.push(sub),
    publish(publishedEvent, data, done) {
      sent.push({ event: publishedEvent, ...data });
      done(options.publishErrorAt === sent.length ? new Error('publish failed') : undefined);
    },
  };
  const setTimer = (fn, ms) => (timers.set(++timerId, { fn, ms }), timerId);
  const clearTimer = id => timers.delete(id);
  const log = (...args) => logs.push(args);
  const modules = {
    'libflclash_bridge.so': { default: { serviceLab: options.lab === true } },
    '../profile/ProfileArea': profileArea,
    './ApplyTransaction': { ApplyTransaction: class {
      constructor(active, owner) { Object.assign(this, { active, owner }); }
      async run(root, revision) { await options.trial(root, this.active, this.owner, revision); }
    } },
    '@kit.AbilityKit': {},
    '@kit.ArkTS': { util: { generateRandomUUID(secure) { uuidArgs.push(secure); return secret; } } },
    '@kit.NetworkKit': {
      VpnExtensionAbility: class {},
      vpnExtension: { async stopVpnExtensionAbility(want) { stops.push(want); } },
    },
    '@kit.PerformanceAnalysisKit': { hilog: { info: log, warn: log, error: log } },
    '@kit.BasicServicesKit': { commonEventManager: events },
  };
  class EngineCheck {
    constructor(active) { this.active = active; }
    async run(cacheDir, tunnel) {
      runs.push({ cacheDir, tunnel, active: this.active }); await options.run?.(this.active, tunnel, runs.length);
    }
  }
  class SystemTunnel {
    constructor(context, active) { Object.assign(this, { context, active, owned: false, destroyed: 0 }); tunnels.push(this); }
    async destroy() { ++this.destroyed; if (options.destroyError) throw new Error('destroy failed'); this.owned = false; }
  }
  const channel = {}, extension = {};
  loadChannel(channel, key => modules[key], () => true, setTimer, clearTimer);
  modules['../diagnostic/ProbeChannel'] = channel;
  modules['./EngineCheck'] = { EngineCheck }; modules['./SystemTunnel'] = { SystemTunnel };
  loadExtension(extension, key => modules[key], () => true, setTimer, clearTimer);
  const context = { ...applicationContext('/app/files'), applicationInfo: { name: bundle }, cacheDir: '/cache' };
  const ability = new extension.default();
  ability.context = context;
  const { Signal, EXTENSION } = channel;
  return {
    ability, context, Signal, EXTENSION, sent, subscriptions, unsubscribed, stops, runs, tunnels, logs, timers, uuidArgs,
    open(want = { parameters: { request } }) { ability.onCreate(want); return flush(); },
    emit(code, parameters = { challenge: secret }) {
      assert(callback, 'ProbeChannel is not subscribed');
      callback({ event: name, bundleName: bundle, data: request, code, parameters });
    },
    expire(ms) {
      const entry = [...timers].find(([, value]) => value.ms === ms);
      assert(entry, `No ${ms} timer`);
      timers.delete(entry[0]); entry[1].fn();
    },
  };
}
test('malformed Want and failed handshakes stop without Ready', async () => {
  for (const want of [{}, { parameters: null }, { parameters: { request: '' } },
    { parameters: { request: request.slice(1) } }, { parameters: { request: 7 } }]) {
    const x = setup();
    await x.open(want);
    assert.deepEqual(x.stops, [stopWant(x)]);
    assert.deepEqual([x.subscriptions.length, x.sent.length, x.timers.size], [0, 0, 0]);
  }
  for (const [phase, expected] of [[{ subscribeError: true }, [0, 0, 1]], [{ publishErrorAt: 1 }, [1, 1, 1]]]) {
    const x = setup(phase);
    await x.open(); await flush();
    assert.deepEqual([x.sent.length, x.unsubscribed.length, x.stops.length], expected);
    assert.equal(x.timers.size, 0);
  }
});
test('valid Want completes the real channel handshake and arms one 15-second watchdog', async () => {
  const x = setup();
  await x.open();
  assert.deepEqual(x.subscriptions, [{ events: [name], publisherBundleName: bundle }]);
  assert.deepEqual(x.sent, [{ event: name, bundleName: bundle, data: request,
    code: x.Signal.Ready, parameters: { challenge: secret } }]);
  assert.deepEqual(x.uuidArgs, [false]);
  assert.deepEqual([...x.timers.values()].map(timer => timer.ms), [15000]);
  assert.equal(x.stops.length, 0); x.ability.onDestroy();
  assert.deepEqual([x.unsubscribed.length, x.timers.size, x.stops.length], [1, 0, 0]);
});
test('Want hints cannot choose the mode; only an authenticated Run signal can', async () => {
  const local = setup();
  await local.open({ action: 'RunTunnel', parameters: {
    request, mode: 'system', system: true, tunnel: true, code: local.Signal.RunTunnel,
  } });
  assert.deepEqual([local.runs.length, ...codes(local)], [0, local.Signal.Ready]);
  local.emit(local.Signal.Run);
  await flush();
  assert.equal(local.runs[0].cacheDir, local.context.cacheDir);
  assert.equal(local.runs[0].tunnel, undefined);
  assert.deepEqual(codes(local), [local.Signal.Ready, local.Signal.Passed]);
  const system = setup();
  await system.open({ action: 'Run', parameters: { request, mode: 'local', system: false, tunnel: false } });
  system.emit(system.Signal.RunTunnel);
  await flush();
  assert.equal(system.runs[0].tunnel, system.tunnels[0]);
  assert.equal(system.tunnels[0].context, system.context);
  assert.deepEqual(codes(system), [system.Signal.Ready, system.Signal.TunnelPassed]);
});
test('wrong challenges are ignored and an early CancelTunnel wins over later Runs', async () => {
  const x = setup();
  await x.open();
  for (const code of [x.Signal.Run, x.Signal.RunTunnel, x.Signal.CancelTunnel]) {
    x.emit(code, { challenge: wrong });
  }
  await flush();
  assert.deepEqual(codes(x), [x.Signal.Ready]);
  assert.equal(x.runs.length, 0);
  x.emit(x.Signal.CancelTunnel);
  await flush();
  assert.deepEqual(x.sent.at(-1), { event: name, bundleName: bundle, data: request,
    code: x.Signal.TunnelFailed, parameters: { challenge: secret } });
  for (const code of [x.Signal.CancelTunnel, x.Signal.Run, x.Signal.RunTunnel]) x.emit(code);
  await flush();
  assert.deepEqual(codes(x), [x.Signal.Ready, x.Signal.TunnelFailed]);
  assert.deepEqual([x.runs.length, x.tunnels.length], [0, 0]);
});
test('duplicate and conflicting signals execute exactly one check in the first mode', async () => {
  for (const system of [false, true]) {
    const x = setup();
    await x.open();
    const run = system ? x.Signal.RunTunnel : x.Signal.Run;
    const other = system ? x.Signal.Run : x.Signal.RunTunnel;
    x.emit(run); x.emit(run); x.emit(other);
    await flush();
    x.emit(other); x.emit(run);
    await flush();
    assert.equal(x.runs.length, 1);
    assert.equal(x.tunnels.length, system ? 1 : 0);
    assert.deepEqual(codes(x), [x.Signal.Ready, system ? x.Signal.TunnelPassed : x.Signal.Passed]);
  }
});
test('check failures map by mode and stay TunnelStopFailed while tunnel cleanup is unconfirmed', async () => {
  for (const [system, owned, result] of [
    [false, false, 'Failed'], [true, false, 'TunnelFailed'], [true, true, 'TunnelStopFailed'],
  ]) {
    const x = setup({
      destroyError: owned,
      async run(active, tunnel) {
        assert(active());
        if (owned) { tunnel.owned = true; await tunnel.destroy().catch(() => {}); }
        throw new Error('check failed');
      },
    });
    await x.open();
    x.emit(system ? x.Signal.RunTunnel : x.Signal.Run);
    await flush();
    assert.equal(x.sent.at(-1).code, x.Signal[result]);
    if (owned) {
      assert.deepEqual([x.tunnels[0].owned, x.tunnels[0].destroyed], [true, 1]);
      x.ability.onDestroy(); await flush();
      assert.equal(x.tunnels[0].destroyed, 2);
      assert(x.logs.some(args => args.includes('extension.cleanup_failed')));
    }
  }
});
test('watchdog closes the channel, survives destroy failure and ignores late events or results', async () => {
  const result = Promise.withResolvers(), started = Promise.withResolvers();
  const x = setup({
    destroyError: true,
    run(active, tunnel) { tunnel.owned = true; started.resolve(); return result.promise; },
  });
  await x.open(); x.emit(x.Signal.RunTunnel);
  await started.promise;
  x.expire(15000);
  await flush();
  assert.equal(x.unsubscribed.length, 1);
  assert.deepEqual(x.unsubscribed[0], x.subscriptions[0]);
  assert.deepEqual([x.timers.size, x.runs[0].active()], [0, false]);
  assert.deepEqual([x.tunnels[0].destroyed, x.tunnels[0].owned], [1, true]);
  assert.deepEqual(x.stops, [stopWant(x)]);
  assert(x.logs.some(args => args.includes('extension.watchdog_cleanup_failed')));
  x.emit(x.Signal.Run); x.emit(x.Signal.Passed);
  result.resolve();
  await flush();
  assert.deepEqual(codes(x), [x.Signal.Ready]);
  assert.equal(x.stops.length, 1);
});

for (const mode of ['normal', 'run', 'locked', 'failed', 'destroyed']) {
  test(`trial ${mode}: no tunnel, private directory only, one authenticated request`, async () => {
    const calls = [];
    const x = setup({ lab: mode !== 'normal', trial: async (root, active, owner, revision) => {
      calls.push([root, active(), owner, revision]);
      if (mode === 'failed') throw new Error('untrusted details');
      if (mode === 'destroyed') { x.ability.onDestroy(); assert(!active()); }
    } });
    await x.open();
    if (mode === 'locked') x.context.createAreaModeContext = () => { throw new Error('untrusted details'); };
    const parameters = { challenge: secret, revision: '4294967295' };
    x.emit(x.Signal.RunTrial, { ...parameters, challenge: wrong });
    for (const revision of [undefined, 1, '', '0', '01', '1.0', ' 1', '-1', '4294967296']) {
      x.emit(x.Signal.RunTrial, { challenge: secret, revision });
    }
    await flush();
    assert.deepEqual(codes(x), [x.Signal.Ready]);
    assert.deepEqual(calls, []);
    x.emit(x.Signal.RunTrial, parameters);
    x.emit(x.Signal.RunTrial, { ...parameters, revision: '1' });
    x.emit(x.Signal.RunTunnel);
    await flush();
    assert.deepEqual(calls, ['normal', 'locked'].includes(mode) ? [] : [[protectedDir, true, request, 4294967295]]);
    assert.deepEqual([x.tunnels.length, x.runs.length], [0, 0]);
    const expected = mode === 'run' ? x.Signal.TrialPassed : x.Signal.TrialFailed;
    assert.deepEqual(codes(x), mode === 'destroyed' ? [x.Signal.Ready] : [x.Signal.Ready, expected]);
    assert(!JSON.stringify([x.logs, x.sent]).includes('untrusted details'));
    if (mode !== 'destroyed') {
      assert.deepEqual(x.sent.at(-1).parameters, parameters);
      x.ability.onDestroy();
    }
  });
}
