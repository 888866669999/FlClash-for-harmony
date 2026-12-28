import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { applicationContext, profileArea, protectedDir } from './profile-area-fixture.mjs';
import { compile } from './ets.mjs';

const bundle = 'org.flclash.harmony.dev';
const event = `${bundle}.CORE_PROBE`;

const channel = compile('diagnostic/ProbeChannel');
const controller = compile('diagnostic/CoreProbe');

const directory = '/private/files';
const revision = '4294967295';

function setup({ launch, stop, register, startError, lab = true, prepare = () => revision,
  verify = () => 'ok', filesDir = directory } = {}) {
  const handoff = [];
  const starts = [], stops = [], sent = [], timers = new Map();
  const challenge = randomUUID();
  let state, listener, subscription, authorization;
  let unregistered = 0;
  const events = {
    createSubscriberSync(options) { return options; },
    async subscribeToEvent(sub, callback) { subscription = sub; listener = callback; },
    unsubscribe(sub) { if (sub === subscription) listener = undefined; },
    publish(name, options, done) { sent.push({ event: name, ...options }); done(); },
  };
  const vpn = {
    createVpnObserver: () => ({
      onAuthorizationResult(callback) {
        authorization = callback;
        register?.(callback);
      },
      offAuthorizationResult() { unregistered++; },
    }),
    startVpnExtensionAbility(want) {
      starts.push(want);
      if (startError) throw startError;
      return Promise.resolve(launch);
    },
    stopVpnExtensionAbility(want) { stops.push(want); return Promise.resolve(stop?.()); },
  };
  const modules = {
    '../profile/ProfileArea': profileArea,
    '../service/ServiceLink': {
      LinkState: { Closed: 0 },
      ServiceLink: class {
        constructor(directory, changed) { this.changed = changed; }
        observe() { this.changed(0); }
      },
    },
    'libflclash_bridge.so': { default: {
      serviceLab: lab,
      async profileTrial(...args) {
        handoff.push(args);
        return args[1] === 'prepare' ? prepare() : verify();
      },
    } },
    '@kit.ArkTS': { util: { generateRandomUUID: () => randomUUID() } },
    '@kit.BasicServicesKit': { commonEventManager: events },
    '@kit.NetworkKit': { vpnExtension: vpn },
    '@kit.PerformanceAnalysisKit': { hilog: { info() {}, warn() {} } },
  };
  function load(run) {
    const exports = {};
    run(exports, key => modules[key], () => true, (fn, ms) => {
      timers.set(fn, ms);
      return fn;
    }, fn => timers.delete(fn));
    return exports;
  }
  modules['./ProbeChannel'] = load(channel);
  const { coreProbe: probe, ProbeKind, ProbeState } = load(controller);
  const changed = value => { state = ProbeState[value]; };
  probe.attach(changed, filesDir);
  return {
    probe, starts, stops, sent, challenge, handoff, detach: () => probe.detach(changed),
    attach: () => probe.attach(changed), ...modules['./ProbeChannel'].Signal,
    get state() { return state; },
    get subscription() { return subscription; },
    get request() { return starts.at(-1).parameters.request; },
    async start(name = bundle, system = false) { probe.start(name, system ? ProbeKind.Tunnel : ProbeKind.Loopback); await flush(); },
    async trial(context = applicationContext(filesDir)) { probe.start(bundle, ProbeKind.Trial, context); await flush(); },
    deny() { authorization(false); },
    get unregistered() { return unregistered; },
    send(code, overrides = {}) {
      const trial = code === this.TrialPassed || code === this.TrialFailed;
      const parameters = trial ? { challenge, revision } : { challenge };
      listener({ event, data: this.request, code, parameters, ...overrides });
    },
    expire(ms) {
      const entry = [...timers].find(([, delay]) => delay === ms);
      assert(entry, `No ${ms} ms timer`);
      timers.delete(entry[0]);
      entry[0]();
    },
    checkClosed() {
      assert.equal(listener, undefined);
      assert.equal(timers.size, 0);
      assert.deepEqual(stops, starts);
    },
  };
}

for (const publisher of [{}, { bundleName: '' }, { bundleName: bundle }]) {
  test(`API 26 delivers same-bundle events with ${JSON.stringify(publisher)}`, async () => {
    const x = setup();
    await x.start();
    assert.deepEqual(x.subscription, { events: [event], publisherBundleName: bundle });
    x.send(x.Ready, publisher);
    assert.deepEqual(x.sent, [{
      event, bundleName: bundle, data: x.request, code: x.Run, parameters: { challenge: x.challenge },
    }]);
    x.send(x.Passed, publisher);
    assert.equal(x.state, 'Stopping');
    await flush();
    assert.equal(x.state, 'Passed');
    x.checkClosed();
  });
}

test('rejects missing local identity, foreign publishers, wrong requests, phases and challenges', async () => {
  const x = setup();
  await x.start('');
  assert.equal(x.state, 'StartFailed');
  assert.equal(x.starts.length, 0);
  await x.start();
  for (const bundleName of ['other.app', null, 0]) x.send(x.Ready, { bundleName });
  x.send(x.Ready, { data: randomUUID() });
  x.send(x.Ready, { event: 'other.event' });
  x.send(x.Ready, { parameters: { challenge: '' } });
  x.send(x.Passed);
  assert.equal(x.state, 'Waiting');
  x.send(x.Ready);
  x.send(x.Passed, { parameters: { challenge: randomUUID() } });
  x.send(x.Passed, { data: randomUUID() });
  x.send(x.Passed, { bundleName: 'other.app' });
  assert.equal(x.state, 'Checking');
  x.send(x.Failed);
  await flush();
  assert.equal(x.state, 'Failed');
  x.checkClosed();
});

test('cancel drains a pending launch and stop before permitting a new attempt', async () => {
  const launch = Promise.withResolvers(), stop = Promise.withResolvers();
  const x = setup({ launch: launch.promise, stop: () => stop.promise });
  await x.start();
  const old = x.request;
  x.send(x.Ready);
  x.probe.cancel();
  await x.start();
  assert.equal(x.starts.length, 1);
  assert.equal(x.stops.length, 0);
  launch.resolve();
  await flush();
  assert.equal(x.sent.length, 0);
  assert.equal(x.stops.length, 1);
  x.expire(5000);
  await x.start();
  assert.equal(x.state, 'StopPending');
  assert.equal(x.starts.length, 1);
  stop.resolve();
  await flush();
  assert.equal(x.state, 'TimedOut');
  await x.start();
  assert.notEqual(x.request, old);
  x.send(x.Ready, { data: old });
  assert.equal(x.state, 'Waiting');
  x.send(x.Ready);
  x.send(x.Passed);
  await flush();
  assert.equal(x.state, 'Passed');
  x.checkClosed();
});

for (const [reply, final] of [['TunnelPassed', 'Idle'], ['TunnelStopFailed', 'TunnelStopFailed']]) {
  test(`return from diagnostics drains once and reopens at ${final}`, async () => {
    const stop = Promise.withResolvers();
    const x = setup({ lab: false, filesDir: '', stop: () => stop.promise });
    assert.equal(x.probe.cancelDiagnostic(), false);
    await x.start(bundle, true);
    x.send(x.Ready);
    assert.equal(x.probe.cancelDiagnostic(), true);
    assert.equal(x.probe.cancelDiagnostic(), true);
    assert.equal(x.state, 'Stopping');
    assert.deepEqual(x.sent.map(e => e.code), [x.RunTunnel, x.CancelTunnel]);
    assert.equal(x.stops.length, 0);
    x.send(x[reply]);
    await flush();
    x.detach();
    x.attach();
    assert.equal(x.state, 'Stopping');
    await x.start();
    assert.equal(x.starts.length, 1);
    stop.resolve();
    await flush();
    assert.equal(x.probe.cancelDiagnostic(), false);
    x.detach();
    x.attach();
    assert.equal(x.state, final);
    x.checkClosed();
  });
}

test('an unanswered OS launch permits leaving diagnostics but not starting a competing check', async () => {
  const launch = Promise.withResolvers();
  const x = setup({ lab: false, filesDir: '', launch: launch.promise });
  await x.start();
  assert.equal(x.probe.cancelDiagnostic(), true);
  x.expire(5000);
  assert.equal(x.state, 'LaunchPending');
  assert.equal(x.probe.cancelDiagnostic(), false);
  x.detach();
  x.attach();
  assert.equal(x.state, 'LaunchPending');
  await x.start();
  assert.equal(x.starts.length, 1);
  launch.resolve();
  await flush();
  assert.equal(x.state, 'TimedOut');
  x.checkClosed();
});

test('a successful handshake cannot mask a failed stop', async () => {
  const x = setup({ stop: () => Promise.reject(new Error('stop failed')) });
  await x.start();
  x.send(x.Ready);
  x.send(x.Passed);
  await flush();
  assert.equal(x.state, 'StopFailed');
  x.checkClosed();
});

for (const system of [false, true]) {
  test(`a ${system ? 'system' : 'local'} check ignores results for the other mode`, async () => {
    const x = setup();
    await x.start(bundle, system);
    assert.deepEqual(Object.keys(x.starts[0].parameters), ['request']);
    x.send(x.Ready);
    assert.equal(x.sent[0].code, system ? x.RunTunnel : x.Run);
    for (const signal of system ? [x.Passed, x.Failed] : [x.TunnelPassed, x.TunnelFailed, x.TunnelStopFailed]) {
      x.send(signal);
    }
    x.send(system ? x.TunnelPassed : x.Passed, { parameters: { challenge: randomUUID() } });
    assert.equal(x.state, system ? 'TunnelChecking' : 'Checking');
    x.send(system ? x.TunnelPassed : x.Passed);
    await flush();
    assert.equal(x.state, system ? 'TunnelPassed' : 'Passed');
    x.checkClosed();
  });
}

for (const [action, response, result] of [
  ['cancel', 'TunnelPassed', 'Idle'], ['cancel', 'TunnelFailed', 'Idle'],
  ['timeout', 'TunnelPassed', 'TimedOut'], ['timeout', 'TunnelFailed', 'TimedOut'],
  ['cancel', 'TunnelStopFailed', 'TunnelStopFailed'], ['timeout', null, 'TunnelStopFailed'],
]) {
  test(`system ${action} drains ${response ?? 'a missing reply'} before stopping the extension`, async () => {
    const x = setup();
    await x.start(bundle, true);
    x.send(x.Ready);
    if (action === 'cancel') x.probe.cancel(); else x.expire(10000);
    x.probe.cancel();
    x.send(x.Passed);
    x.send(x.TunnelPassed, { data: randomUUID() });
    await x.start();
    assert.equal(x.state, 'Stopping');
    assert.equal(x.stops.length, 0);
    assert.equal(x.starts.length, 1);
    assert.deepEqual(x.sent.map(v => v.code), [x.RunTunnel, x.CancelTunnel]);
    if (response) x.send(x[response]); else x.expire(5000);
    await flush();
    assert.equal(x.state, result);
    assert.equal(x.handoff.length, 0);
    x.checkClosed();
  });
}

for (const [expected, register] of [
  ['Denied', callback => callback(false)],
  ['StartFailed', () => { throw new Error('observer failed'); }],
]) {
  test(`synchronous observer result ${expected} never launches or stops`, async () => {
    const x = setup({ register });
    await x.start();
    assert.equal(x.state, expected);
    assert.equal(x.starts.length, 0);
    if (expected === 'Denied') assert.equal(x.unregistered, 1);
    x.checkClosed();
  });
}

for (const [action, expected] of [['cancel', 'TimedOut'], ['timeout', 'StopFailed']]) {
  test(`${action} during a hung launch blocks retries and drains exactly once: ${expected}`, async () => {
    const launch = Promise.withResolvers(), stop = Promise.withResolvers();
    const x = setup({ launch: launch.promise, stop: () => stop.promise });
    await x.start();
    if (action === 'cancel') x.probe.cancel(); else x.expire(60000);
    assert.equal(x.unregistered, 1);
    const checkLocked = (state, calls) => {
      x.deny();
      x.probe.start(bundle);
      x.probe.cancel();
      assert.equal(x.state, state);
      assert.equal(x.starts.length, 1);
      assert.equal(x.stops.length, calls);
    };
    checkLocked('Stopping', 0);
    x.expire(5000);
    checkLocked('LaunchPending', 0);
    if (action === 'cancel') launch.resolve(); else launch.reject(new Error('late launch failure'));
    await flush();
    checkLocked('StopPending', 1);
    if (action === 'cancel') stop.resolve(); else stop.reject(new Error('late stop failure'));
    await flush();
    x.deny();
    assert.equal(x.state, expected);
    x.checkClosed();
  });
}

for (const [expected, options] of [
  ['StartFailed', { startError: new Error('start threw') }],
  ['StopFailed', { stop: () => { throw new Error('stop threw'); } }],
]) {
  test(`synchronous ${expected} attempts cleanup once`, async () => {
    const x = setup(options);
    await x.start();
    if (expected === 'StopFailed') x.probe.cancel();
    await flush();
    assert.equal(x.state, expected);
    assert.equal(x.starts.length, 1);
    x.checkClosed();
  });
}

test('trial waits for a matching challenge and extension shutdown, not another probe result', async () => {
  const stop = Promise.withResolvers();
  const x = setup({ stop: () => stop.promise });
  await x.trial();
  x.send(x.Ready);
  assert.equal(x.state, 'TrialChecking');
  assert.deepEqual(x.handoff, [[protectedDir, 'prepare', 0, x.request]]);
  assert.deepEqual(x.starts[0].parameters, { request: x.request });
  assert.deepEqual(x.sent, [{ event, bundleName: bundle, data: x.request, code: x.RunTrial,
    parameters: { challenge: x.challenge, revision } }]);
  for (const code of [x.Passed, x.Failed, x.TunnelPassed, x.ServiceReady]) x.send(code);
  x.send(x.TrialPassed, { parameters: { challenge: randomUUID(), revision } });
  x.send(x.TrialPassed, { data: randomUUID() });
  for (const bad of [undefined, 4294967295, '2', '4294967296', '04294967295', [revision], '0', '-1']) {
    x.send(x.TrialPassed, { parameters: { challenge: x.challenge, revision: bad } });
    x.send(x.TrialFailed, { parameters: { challenge: x.challenge, revision: bad } });
  }
  assert.equal(x.state, 'TrialChecking');
  x.send(x.TrialPassed);
  assert.equal(x.state, 'Stopping');
  await x.trial();
  assert.equal(x.starts.length, 1);
  assert.equal(x.handoff.length, 1);
  stop.resolve();
  await flush();
  assert.equal(x.state, 'TrialPassed');
  assert.deepEqual(x.handoff[1], [protectedDir, 'verify', Number(revision), x.request]);
  x.checkClosed();
});

for (const result of ['TrialFailed', 'StopFailed', 'Idle', 'TimedOut']) {
  test(`configuration trial cannot report success after ${result}`, async () => {
    const x = setup({ stop: () => result === 'StopFailed' ? Promise.reject(new Error()) : undefined });
    await x.trial();
    x.send(x.Ready);
    if (result === 'TimedOut') x.expire(10000);
    else if (result === 'Idle') x.probe.cancel();
    else x.send(result === 'StopFailed' ? x.TrialPassed : x.TrialFailed);
    await flush();
    assert.equal(x.state, result);
    assert.equal(x.handoff.length, 1);
    x.checkClosed();
  });
}

test('no extension launch when the handoff is disabled, unavailable or malformed', async () => {
  for (const options of [{ lab: false }, { filesDir: '' }, { prepare: () => Promise.reject(new Error()) },
    ...['', '0', '01', '1e3', '+4', ' 3', '123\n', '4294967296', '1.5', 1, ['1'], null].map(raw => ({ prepare: () => raw }))]) {
    const x = setup(options);
    await x.trial();
    assert.equal(x.state, 'TrialFailed');
    assert.equal(x.handoff.length, options.lab === false || options.filesDir === '' ? 0 : 1);
    assert.deepEqual([x.starts.length, x.sent.length, x.subscription], [0, 0, undefined]);
    x.checkClosed();
  }
});

test('unavailable, aliased or downgraded storage never prepares a handoff or starts the VPN extension', async () => {
  for (const unavailable of [() => undefined, () => { throw new Error('locked'); },
    () => ({ area: 2, filesDir: protectedDir }), () => ({ area: 3, filesDir: directory }),
    () => ({ area: 3, filesDir: '' }), () => ({ area: 3, filesDir: 'relative/files' }),
    () => ({ area: 3, filesDir: '/other/cache' }), function () { this.area = 3; return this; },
    function () { this.filesDir = '/new/files'; return { area: 3, filesDir: protectedDir }; }]) {
    const x = setup();
    await x.trial({ ...applicationContext(directory), createAreaModeContext: unavailable });
    assert.equal(x.state, 'TrialFailed');
    assert.deepEqual([x.handoff.length, x.starts.length, x.sent.length, x.subscription], [0, 0, 0, undefined]);
    await x.trial();
    assert.equal(x.starts.length, 1);
    x.probe.cancel();
    await flush();
    x.checkClosed();
  }
});

for (const action of ['cancel', 'detach', 'timeout']) {
  test(`a late prepare cannot launch after ${action}`, async () => {
    const late = Promise.withResolvers();
    const x = setup({ prepare: () => late.promise });
    await x.trial();
    assert.equal(x.state, 'Waiting');
    if (action === 'timeout') x.expire(60000);
    else if (action === 'detach') x.detach();
    else x.probe.cancel();
    late.resolve('1');
    await flush();
    assert.deepEqual([x.starts.length, x.sent.length, x.subscription], [0, 0, undefined]);
    if (action !== 'detach') assert.equal(x.state, action === 'timeout' ? 'TimedOut' : 'Idle');
    x.checkClosed();
  });
}

for (const reason of ['changed', 'rejected', 'cancel', 'timeout', 'slow stop']) {
  test(`handoff verification after TrialPassed: ${reason}`, async () => {
    const gate = Promise.withResolvers(), stop = Promise.withResolvers();
    const x = setup({ verify: () => gate.promise, stop: () => stop.promise });
    await x.trial();
    x.send(x.Ready);
    x.send(x.TrialPassed);
    if (reason === 'slow stop') x.expire(5000);
    stop.resolve();
    await flush();
    if (reason === 'slow stop') {
      assert.equal(x.state, 'TimedOut');
      assert.equal(x.handoff.length, 1);
    } else {
      assert.equal(x.state, 'Stopping');
      assert.equal(x.handoff.length, 2);
      if (reason === 'timeout') {
        x.expire(5000);
        assert.equal(x.state, 'TimedOut');
        await x.start();
        gate.resolve('ok');
        await flush();
        assert.equal(x.state, 'Waiting');
        x.probe.cancel();
      } else if (reason === 'cancel') {
        x.probe.cancel();
        gate.resolve('ok');
      } else if (reason === 'rejected') gate.reject(new Error());
      else gate.resolve('stale');
      await flush();
      assert.equal(x.state, ['cancel', 'timeout'].includes(reason) ? 'Idle' : 'TrialFailed');
    }
    x.checkClosed();
  });
}
