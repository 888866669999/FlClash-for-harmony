import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import test from 'node:test';
import { compile } from './ets.mjs';
import { ownerHost } from './owner/project.mjs';

const bundle = 'org.flclash.harmony.vpncheck';
const directory = '/app/files';
const want = () => ({ parameters: { instance: randomUUID(), request: randomUUID() } });
const source = name => new URL('../flutter/vpn/' + name + '.ets', import.meta.url);
const launch = compile(source('VpnOwnerLauncher'));
const extension = compile(source('VpnOwnerAbility'));

test('only the private VPN extension imports the real owner graph, never a child or the loopback-only network', () => {
  const files = new Map(), deps = {};
  ownerHost((from, dest) => {
    if (dest.endsWith('.ets')) files.set(dest, readFileSync(new URL('../../' + from, import.meta.url), 'utf8'));
  }, (dest, text) => files.set(dest, text), deps, true);
  assert.deepEqual(Object.keys(deps).sort(), ['libflclash_bridge.so', 'libflclash_client.so']);
  const root = 'entry/src/main/ets/';
  const trace = file => {
    const seen = new Set(), native = new Set();
    function visit(current) {
      if (seen.has(current)) return;
      seen.add(current);
      const text = files.get(current);
      assert(text, 'missing ' + current);
      for (const [, spec] of text.matchAll(/(?:from\s+|import\s+)['"]([^'"]+)['"]/g)) {
        if (spec.startsWith('.')) visit(posix.join(posix.dirname(current), spec + '.ets'));
        if (spec.endsWith('.so')) native.add(spec);
      }
    }
    visit(root + file + '.ets');
    return { seen, native: [...native] };
  };
  const ui = trace('entryability/EntryAbility');
  const owner = trace('extension/CoreVpnExtensionAbility');
  assert.deepEqual(ui.native, ['libflclash_client.so']);
  assert.deepEqual(owner.native, ['libflclash_bridge.so']);
  assert(![...ui.seen].some(file => file.includes('/extension/')));
  assert(![...files.keys()].some(file => /CoreOwner|LoopbackOwner|UnavailableNetwork|ApplyTransaction|ProfileLink/.test(file)));
  for (const name of ['NetworkMonitor', 'NetworkSnapshot', 'EngineCheck', 'SystemTunnel', 'LocalService']) {
    assert(owner.seen.has(root + 'extension/' + name + '.ets'));
  }
});

function load(code, modules, supported = true) {
  const out = {}, timers = new Map();
  const log = () => {};
  modules['@kit.PerformanceAnalysisKit'] = { hilog: { info: log, warn: log } };
  code(out, key => { assert(key in modules, key); return modules[key]; }, () => supported,
    (fn, ms) => { timers.set(ms, fn); return ms; }, key => timers.delete(key));
  return { out, timers };
}

function launcher(options = {}) {
  const gate = Promise.withResolvers(), wants = [];
  let permission, removed = 0;
  const observer = {
    onAuthorizationResult(fn) { permission = fn; if (options.early) fn(false); },
    offAuthorizationResult(fn) { assert.equal(fn, permission); removed++; },
  };
  const vpnExtension = {
    createVpnObserver: () => observer,
    startVpnExtensionAbility(value) { wants.push(value); return gate.promise; },
  };
  const { out, timers } = load(launch, { '@kit.NetworkKit': { vpnExtension } }, !options.unsupported);
  const service = new out.OwnerLauncher();
  const { parameters } = want();
  const start = (name = bundle) => service.launch(name, directory, parameters.instance, parameters.request);
  return { service, start, gate, wants, timers, parameters, removed: () => removed, authorize: ok => permission(ok) };
}

test('a previously authorized system launches once with only the two one-time identifiers', async () => {
  const x = launcher();
  const result = x.start();
  await assert.rejects(x.start(), /unavailable/);
  assert.deepEqual(x.wants, [{ bundleName: bundle, abilityName: 'CoreVpnExtensionAbility', parameters: x.parameters }]);
  x.gate.resolve();
  await result;
  x.authorize(false);
  x.service.dispose();
  assert.equal(x.removed(), 1);
  assert.equal(x.timers.size, 0);
});

for (const mode of ['early', 'denial', 'timeout', 'teardown', 'launch error']) {
  test('cancellation ignores subsequent success and detaches the authorization observer: ' + mode, async () => {
    const x = launcher({ early: mode === 'early' });
    const result = x.start();
    if (mode === 'denial') x.authorize(false);
    if (mode === 'timeout') x.timers.get(30000)();
    if (mode === 'teardown') x.service.dispose();
    if (mode === 'launch error') x.gate.reject(new Error('private'));
    x.gate.resolve();
    await assert.rejects(result, /cancelled/);
    x.authorize(true);
    assert.equal(x.wants.length, mode === 'early' ? 0 : 1);
    assert.equal(x.removed(), 1);
    assert.equal(x.timers.size, 0);
  });
}

test('wrong package and missing VPN capability leave the system untouched', async () => {
  for (const x of [launcher(), launcher({ unsupported: true })]) {
    await assert.rejects(x.start('org.flclash.harmony.flutterlab'), /unavailable/);
    assert.deepEqual(x.wants, []);
  }
  await assert.rejects(launcher({ unsupported: true }).start(), /unavailable/);
});

function host(flags = {}) {
  const stopped = [], services = [], gate = Promise.withResolvers(), runs = [];
  const vpnExtension = { async stopVpnExtensionAbility(value) { stopped.push(value); } };
  const { out } = load(extension, {
    '@kit.NetworkKit': { VpnExtensionAbility: class {}, vpnExtension },
    'libflclash_bridge.so': { default: { serviceLab: true, emulatorBuild: false, ...flags } },
    './CoreObservation': { CoreObservation: class {} },
    './LocalService': { LocalService: class {
      constructor(dir, instance, ticket, finish, start) { services.push({ dir, instance, ticket, finish, start }); }
      close() { return gate.promise; }
    } },
    './SystemTunnel': { SystemTunnel: class { constructor(context, active) { Object.assign(this, { context, active }); } } },
    './EngineCheck': { EngineCheck: class {
      constructor(active, lease) { Object.assign(this, { active, lease }); }
      async run(dir, tunnel) { runs.push({ dir, tunnel, lease: this.lease }); }
    } },
  });
  function create(value, name = bundle) {
    const ability = new out.default();
    ability.context = { applicationInfo: { name }, filesDir: directory };
    ability.onCreate(value);
    return ability;
  }
  return { create, services, stopped, runs, gate };
}

test('extension creation never starts the engine; only a leased Start reaches the system tunnel', async () => {
  const x = host(), request = want();
  const owner = x.create(request);
  const duplicate = x.create(want());
  duplicate.onDestroy();
  assert.equal(x.services.length, 1);
  assert.deepEqual(x.runs, []);
  const { dir, instance, ticket, start, finish } = x.services[0];
  assert.deepEqual([dir, instance, ticket], [directory, request.parameters.instance, request.parameters.request]);
  const lease = { active: () => true };
  await start(lease);
  assert.equal(x.runs[0].lease, lease);
  assert.equal(x.runs[0].tunnel.context, owner.context);
  const close = finish();
  await finish();
  assert.deepEqual(x.stopped, []);
  x.gate.resolve(true);
  await close;
  assert.deepEqual(x.stopped, [{ bundleName: bundle, abilityName: 'CoreVpnExtensionAbility' }]);
});

test('revocation while cleanup is pending cannot stop the replacement extension', async () => {
  const x = host();
  const original = x.create(want());
  const closing = x.services[0].finish();
  original.onDestroy();
  x.create(want());
  x.gate.resolve(false);
  await closing;
  assert.equal(x.services.length, 2);
  assert.deepEqual(x.stopped, []);
});

test('a malformed Want, disabled build, simulator or different application never opens a socket', () => {
  const id = randomUUID();
  for (const [flags, input, name] of [[{}, {}, bundle], [{}, { parameters: { instance: id, request: id } }, bundle],
    [{ serviceLab: false }, want(), bundle], [{ emulatorBuild: true }, want(), bundle], [{}, want(), 'other']]) {
    const x = host(flags);
    x.create(input, name);
    assert.deepEqual(x.services, []);
    assert.equal(x.stopped.length, 1);
  }
});

test('inspection uses only Attach and admits only explicit absence or a verified running session', async () => {
  const types = load(compile('service/TunnelSnapshot'), {}).out;
  const api = load(compile('service/ControlProtocol'), { './TunnelSnapshot': types }).out;
  const instance = randomUUID();
  const state = { instance, phase: 'running', generation: 1, checks: 2, seq: 6, errorCode: 'none',
    mode: 'auto', alternate: true, checking: false, delayMs: 5, revision: types.LOCAL_REVISION, scope: 'app-local' };
  const frames = [];
  let reply;
  const client = { async exchangeControl(dir, raw) {
    const frame = JSON.parse(raw);
    frames.push(frame);
    return reply(frame.id);
  } };
  const { OwnerLink } = load(compile(new URL('./owner/OwnerLink.ets', import.meta.url)), {
    '@kit.ArkTS': { util: { generateRandomUUID: () => randomUUID() } },
    'libflclash_client.so': { default: client },
    '../service/TunnelSnapshot': types,
    '../service/ControlProtocol': api,
  }).out;
  for (const [answer, status] of [
    [() => 'absent', 'absent'], [() => '', 'unknown'], [() => 'busy', 'unknown'],
    [() => { throw new Error('unavailable'); }, 'unknown'],
    [id => JSON.stringify({ v: 1, id, state }), 'running'],
    [() => JSON.stringify({ v: 1, id: randomUUID(), state }), 'unknown'],
    [id => JSON.stringify({ v: 1, id, state: { ...state, phase: 'stopping', delayMs: 0 } }), 'unknown'],
    [id => JSON.stringify({ v: 1, id, state: { ...state, phase: 'idle', delayMs: 0 } }), 'unknown'],
    [id => JSON.stringify({ v: 1, id, state: { ...state, generation: 0 } }), 'unknown'],
  ]) {
    reply = answer;
    const inspected = await OwnerLink.inspect(directory);
    assert.equal(inspected.status, status);
    assert.deepEqual(inspected.snapshot, status === 'running' ? state : undefined);
    if (status === 'absent') await OwnerLink.requireAbsent(directory);
    else await assert.rejects(OwnerLink.requireAbsent(directory), /uncertain/);
  }
  assert.equal(new Set(frames.map(f => f.id)).size, frames.length);
  assert(frames.every(f => f.op === 'Attach' && !f.instance && !f.ticket && f.generation === 0));
});
