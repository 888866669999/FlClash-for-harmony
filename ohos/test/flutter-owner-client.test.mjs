import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { compile } from './ets.mjs';

const filesDir = '/app/files';
const protocolUrl = new URL('../entry/src/main/ets/service/ControlProtocol.ets', import.meta.url);
const snapshotUrl = new URL('../entry/src/main/ets/service/TunnelSnapshot.ets', import.meta.url);
const linkUrl = new URL('../flutter/vpn/OwnerLink.ets', import.meta.url);
const connectionUrl = new URL('../flutter/vpn/OwnerConnection.ets', import.meta.url);
const entryUrl = new URL('./owner/EntryAbility.ets', import.meta.url);
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function evaluate(url, modules, timers = {}) {
  const out = {};
  compile(url)(out, id => {
    assert(Object.hasOwn(modules, id), `Unknown import: ${id}`);
    return modules[id];
  }, () => true, timers.setTimeout ?? setTimeout, timers.clearTimeout ?? clearTimeout);
  return out;
}

const snapshot = evaluate(snapshotUrl, {});
const protocol = evaluate(protocolUrl, {
  './TunnelCoordinator': { TunnelCoordinator: class {} },
  './TunnelSnapshot': snapshot,
});
const { ControlProtocol } = protocol;

function ids() {
  let next = 0;
  return () => {
    next++;
    return `00000000-0000-4000-8000-${String(next).padStart(12, '0')}`;
  };
}

function coordinator(instance, { beatOnSnapshot = false } = {}) {
  const state = {
    instance,
    generation: 0,
    seq: 0,
    phase: 'idle',
    fault: 'none',
    checks: 0,
    delayMs: 0,
    mode: 'auto',
    alternate: false,
    checking: false,
    traffic: undefined,
    snapshot() {
      const value = {
        instance: state.instance,
        generation: state.generation,
        seq: state.seq,
        phase: state.phase,
        revision: snapshot.LOCAL_REVISION,
        scope: 'app-local',
        errorCode: state.fault,
        checks: state.checks,
        delayMs: state.delayMs,
        mode: state.mode,
        alternate: state.alternate,
        checking: state.checking,
      };
      if (state.traffic !== undefined) value.traffic = state.traffic;
      return value;
    },
    start() {
      if (state.generation !== 0) return;
      state.generation = 1;
      state.fault = 'none';
      state.checks = 0;
      state.phase = 'preparing';
      state.delayMs = 0;
      state.mode = 'auto';
      state.alternate = false;
      state.checking = false;
      state.seq++;
    },
    stop() {
      if (!['preparing', 'attaching', 'running'].includes(state.phase)) return;
      state.phase = 'stopping';
      state.delayMs = 0;
      state.checking = false;
      state.seq++;
    },
    choose(mode) {
      if (state.phase !== 'running') return false;
      if (state.mode !== mode) {
        state.mode = mode;
        state.seq++;
      }
      return true;
    },
    requestTraffic() {
      if (state.phase === 'preparing') {
        state.phase = 'attaching';
        state.seq++;
      } else if (state.phase === 'attaching') {
        state.phase = 'running';
        state.checks = 1;
        state.delayMs = 100;
        state.seq++;
      } else if (state.phase === 'running' && beatOnSnapshot) {
        state.beat();
      } else if (state.phase === 'stopping') {
        state.settle();
      }
    },
    beat() {
      if (state.phase !== 'running') return;
      state.checks++;
      state.alternate = !state.alternate;
      state.delayMs = 120;
      state.seq++;
    },
    settle() {
      if (state.phase !== 'stopping') return;
      state.phase = 'idle';
      state.delayMs = 0;
      state.seq++;
    },
  };
  return state;
}

function server(instance, ticket, options = {}) {
  const coord = coordinator(instance, options);
  const protocolState = new ControlProtocol(coord, ticket);
  let online = true;
  let receipt = '';
  let remaining = null;
  let attachCount = 0;
  const events = [];
  const frames = [];
  const client = {
    async exchangeControl(directory, raw) {
      assert.equal(directory, filesDir);
      const request = JSON.parse(raw);
      frames.push(request);
      events.push({ type: 'exchange', op: request.op, online });
      if (!online) {
        events.push({ type: 'absent', op: request.op });
        return 'absent';
      }
      if (remaining !== null) {
        if (remaining <= 0) {
          coord.settle();
          online = false;
          const final = coord.snapshot();
          receipt = options.badReceipt ? JSON.stringify({ ...final, seq: 1 }) : JSON.stringify(final);
          events.push({ type: 'closed' });
          events.push({ type: 'absent', op: request.op });
          return 'absent';
        }
        if (!options.neverClose) {
          coord.settle();
          remaining--;
        }
      }
      let reply = protocolState.handle(raw);
      if (request.op === 'Stop' && reply && reply !== 'invalid' && reply !== 'stale') {
        remaining = options.linger ?? 2;
      }
      if (request.op === 'Attach') {
        attachCount++;
        if (options.tamperAttach && attachCount === 2) {
          const decoded = JSON.parse(reply);
          decoded.state.instance = randomUUID();
          reply = JSON.stringify(decoded);
        }
      }
      if (request.op === 'Start' && options.dropStartReply) return '';
      return reply;
    },
    async readControlResult(directory) {
      assert.equal(directory, filesDir);
      events.push({ type: 'read', online });
      if (!online) return options.hideReceipt ? '' : receipt;
      return '';
    },
  };
  return { coord, client, events, frames, isOnline: () => online, receipt: () => receipt };
}

function loadOwner(control, util, timers = {}) {
  return evaluate(linkUrl, {
    '@kit.ArkTS': { util },
    'libflclash_client.so': { default: control },
    '../service/ControlProtocol': protocol,
    '../service/TunnelSnapshot': snapshot,
  }, timers);
}

function host(options = {}) {
  const nextId = ids();
  const util = { generateRandomUUID: () => nextId() };
  const starts = [];
  const logs = [];
  const lifecycle = [];
  const messenger = {};
  let channel;
  let active;
  let serverState = options.runningServer;
  const control = {
    requestObservation: options.requestObservation,
    exchangeControl(directory, raw) {
      if (!serverState) {
        assert.equal(JSON.parse(raw).op, 'Attach');
        return options.preflight ?? 'absent';
      }
      const reply = serverState.client.exchangeControl(directory, raw);
      return options.intercept ? options.intercept(JSON.parse(raw).op, reply) : reply;
    },
    readControlResult(directory) {
      assert.ok(serverState, 'Owner has not started');
      return serverState.client.readControlResult(directory);
    },
  };
  class FlutterAbility {
    context = { filesDir, applicationInfo: { name: options.bundle ?? 'org.flclash.harmony.ownerlab' } };
    configureFlutterEngine() { lifecycle.push('configure'); }
    cleanUpFlutterEngine() { lifecycle.push('cleanup'); }
  }
  class MethodChannel {
    constructor(binaryMessenger, name) {
      assert.equal(binaryMessenger, messenger);
      assert.equal(name, 'org.flclash.harmony/ownerLab');
      channel = this;
    }
    setMethodCallHandler(handler) { this.handler = handler; }
  }
  const childProcessManager = {
    isArkChildProcessSupported: () => options.supported ?? true,
    async startArkChildProcess(module, launch) {
      starts.push({ module, launch });
      if (options.startReject) throw new Error('private launch failure /private/files');
      assert.ok(launch.entryParams);
      const parts = launch.entryParams.split('|');
      assert.equal(parts.length, 3);
      assert.equal(parts[0], filesDir);
      assert.ok(uuidPattern.test(parts[1]));
      assert.ok(uuidPattern.test(parts[2]));
      assert.notEqual(parts[1], parts[2]);
      serverState = server(parts[1], parts[2], options);
      await options.launch;
    },
  };
  const owner = loadOwner(control, util);
  const child = evaluate(new URL('./owner/ChildLauncher.ets', import.meta.url), {
    '@kit.AbilityKit': { childProcessManager }, './CoreOwner': {},
  });
  const connection = evaluate(connectionUrl, {
    './OwnerLauncher': child,
    './OwnerLink': owner,
    '@kit.ArkTS': { util },
    '../service/TunnelSnapshot': snapshot,
  });
  const entry = evaluate(entryUrl, {
    './OwnerConnection': connection,
    '@kit.ArkTS': { process: { ProcessManager: class {
      exit(code) {
        if (!options.exit) throw new Error('unexpected exit');
        options.exit(code);
      }
    } } },
    '@kit.PerformanceAnalysisKit': { hilog: { info: (...args) => logs.push(args) } },
    '@ohos/flutter_ohos': { FlutterAbility, MethodChannel },
    '../service/TunnelSnapshot': snapshot,
  });
  const Ability = entry.default;
  active = new Ability();
  const engine = { getDartExecutor: () => ({ getBinaryMessenger: () => messenger }) };
  active.configureFlutterEngine(engine);
  function invoke(method, args = {}) {
    return new Promise(resolve => {
      assert.ok(channel.handler, 'Owner test channel is not configured');
      channel.handler.onMethodCall({
        method,
        argument: name => args[name],
      }, {
        success: value => resolve({ ok: true, value }),
        error: (code, message, details) => resolve({ ok: false, code, message, details }),
        notImplemented: () => resolve({ notImplemented: true }),
      });
    });
  }
  return {
    invoke,
    starts,
    logs,
    lifecycle,
    channel,
    get server() { return serverState; },
    reopen: () => active.configureFlutterEngine(engine),
    cleanup: () => active.cleanUpFlutterEngine(engine),
  };
}

function parseView(result) {
  assert.equal(result.ok, true, `request failed: ${result.code}`);
  const value = JSON.parse(result.value);
  assert.equal(Object.keys(value).length, 7);
  assert.equal(typeof value.phase, 'string');
  assert.equal(typeof value.generation, 'number');
  assert.equal(typeof value.seq, 'number');
  assert.equal(typeof value.checks, 'number');
  assert.equal(typeof value.delayMs, 'number');
  assert.equal(typeof value.sameInstance, 'boolean');
  assert.equal(typeof value.endpointAbsent, 'boolean');
  return value;
}

function noSecret(value, secrets) {
  const raw = JSON.stringify(value);
  for (const secret of secrets) {
    assert.equal(raw.includes(secret), false);
  }
}

function secrets(h) {
  const parts = h.starts[0].launch.entryParams.split('|');
  return [parts[1], parts[2], filesDir];
}

test('EntryAbility shells out to the referenced child and keeps the client library isolated', () => {
  const entry = readFileSync(entryUrl, 'utf8') + readFileSync(new URL('./owner/ChildLauncher.ets', import.meta.url), 'utf8');
  const link = readFileSync(linkUrl, 'utf8');
  const native = readFileSync(new URL('../native/owner_client.cpp', import.meta.url), 'utf8');
  const typesDir = new URL('../native/types/libflclash_client/', import.meta.url);
  const types = readFileSync(new URL('index.d.ts', typesDir), 'utf8');
  assert.equal(readdirSync(typesDir).includes('index.d.ts'), true);
  assert.match(entry, /import '\.\/CoreOwner';/);
  assert.match(entry, /entry\/ets\/entryability\/CoreOwner\.ets/);
  assert.match(entry, /startArkChildProcess/);
  assert.doesNotMatch(entry, /CoreOwner\.ets.*libconcord|libconcord|libflclash_bridge|TunnelPeer|LocalService|EngineCheck|SystemTunnel/);
  assert.match(link, /from '\.\.\/service\/ControlProtocol'/);
  assert.match(link, /from '\.\.\/service\/TunnelSnapshot'/);
  assert.match(link, /from 'libflclash_client\.so'/);
  assert.doesNotMatch(link, /libconcord|libflclash_bridge|LocalService|EngineCheck|CoreOwner/);
  assert.match(native, /#include "control_bridge\.h"/);
  assert.doesNotMatch(native, /concord_\w+|session|ListenControl/);
  assert.match(native, /dl_iterate_phdr\(Inspect, &modules\)/);
  assert.match(native, /!modules\.client \|\| !modules\.flutter \|\| modules\.owner/);
  assert.match(native, /ClientOnly<ExchangeControl>/);
  assert.match(native, /ClientOnly<ReadControlResult>/);
  assert.match(native, /NAPI_MODULE\(flclash_client, Init\)/);
  const methods = native.match(/const napi_property_descriptor methods\[\] = \{([\s\S]*?)\};/);
  assert.ok(methods);
  const exported = [...methods[1].matchAll(/\{"([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(exported, ['exchangeControl', 'requestObservation', 'readControlResult']);
  assert.match(native, /ClientOnly<RequestObservation>/);
  const declarations = [...types.matchAll(/^\s+(\w+)\(/gm)].map(match => match[1]);
  assert.deepEqual(declarations, ['send', 'receive', 'close', 'requestObservation', 'exchangeControl', 'readControlResult']);
  assert.doesNotMatch(types, /listenControl|open\(|profile|request\(/);
});

test('the Flutter lab orders start, disconnect, reattach, check growth, stop and verified cleanup', () => {
  const dart = readFileSync(new URL('./owner/main.dart.in', import.meta.url), 'utf8');
  const checks = [
    "await _status('start')",
    "invokeMethod<void>('disconnect')",
    "await _status('attach')",
    'while (state.checks <= baselineChecks)',
    'await manager.check(onDashboard: onDashboard)',
    "await _report('manager.ok')",
    "await _stopOwner(state, () => stage = 'cleanup')",
    "await _report('PASS')",
  ];
  const positions = checks.map(item => dart.indexOf(item));
  for (let index = 0; index < positions.length; index++) {
    assert.ok(positions[index] >= 0, `Missing lab step: ${checks[index]}`);
    if (index > 0) assert.ok(positions[index] > positions[index - 1]);
  }
  assert.match(dart, /org\.flclash\.harmony\/ownerLab/);
  assert.match(dart, /Future<void> _stopOwner[^]*await _status\('stop'\)[^]*await _status\('cleanup'\)[^]*await _report\('cleanup.ok'\)/);
  assert.doesNotMatch(dart, /print\(|debugPrint\(/);
  assert.match(dart, /final failure = 'FAIL\.\$stage\.\$kind\.\$\{line\.isEmpty \? '0' : line\}'/);
});

test('the UI releases a delayed observation without disposing its owner link', async () => {
  const pending = Promise.withResolvers();
  let closes = 0;
  const h = host({ requestObservation: () => pending.promise });
  await h.invoke('start');
  await h.invoke('snapshot');
  const running = parseView(await h.invoke('snapshot'));
  const opening = h.invoke('observe');
  const released = await h.invoke('endObservation');
  pending.resolve({ close() { closes++; } });
  assert.deepEqual(released, { ok: true, value: null });
  assert.equal((await opening).code, 'observe');
  assert.equal(closes, 1);
  assert.equal((await h.invoke('endObservation')).ok, true);
  assert.equal((await h.invoke('observe')).value, 'attached');
  assert.equal((await h.invoke('endObservation')).ok, true);
  assert.equal(closes, 2);
  const next = parseView(await h.invoke('snapshot'));
  assert.equal(next.sameInstance, true);
  assert.equal(next.generation, running.generation);
  assert.equal(next.phase, 'running');
  assert.equal(h.starts.length, 1);
  h.cleanup();
});

test('one child session survives client state disposal, reattaches freshly and cleans up only after absence', async () => {
  const h = host();
  const started = parseView(await h.invoke('start'));
  assert.equal(h.starts.length, 1);
  assert.equal(h.starts[0].module, 'entry/ets/entryability/CoreOwner.ets');
  assert.equal(started.generation, 1);
  assert.equal(started.sameInstance, true);
  assert.equal(started.endpointAbsent, false);
  noSecret(started, secrets(h));

  const attaching = parseView(await h.invoke('snapshot'));
  assert.equal(attaching.phase, 'attaching');
  const running = parseView(await h.invoke('snapshot'));
  assert.equal(running.phase, 'running');
  assert.equal(running.checks, 1);

  const detached = await h.invoke('disconnect');
  assert.equal(detached.ok, true);
  assert.equal(detached.value, null);
  const orphan = await h.invoke('snapshot');
  assert.equal(orphan.ok, false);
  assert.equal(orphan.code, 'snapshot');

  const attached = parseView(await h.invoke('attach'));
  assert.equal(attached.phase, 'running');
  assert.equal(attached.generation, 1);
  assert.equal(attached.sameInstance, true);
  assert.equal(attached.checks, running.checks);
  const last = h.server.frames.at(-1);
  assert.equal(last.op, 'Attach');
  assert.equal(last.instance, '');
  assert.equal(last.generation, 0);
  assert.equal(last.ticket, '');
  assert.equal(new Set(h.server.frames.map(frame => frame.id)).size, h.server.frames.length);
  noSecret(attached, secrets(h));

  h.server.coord.beat();
  const increased = parseView(await h.invoke('snapshot'));
  assert.equal(increased.phase, 'running');
  assert.ok(increased.checks > attached.checks);
  assert.ok(increased.seq > attached.seq);

  const stopping = parseView(await h.invoke('stop'));
  assert.equal(stopping.phase, 'stopping');
  assert.equal(stopping.generation, 1);
  const cleaned = parseView(await h.invoke('cleanup'));
  assert.equal(cleaned.phase, 'idle');
  assert.equal(cleaned.generation, 1);
  assert.equal(cleaned.endpointAbsent, true);
  noSecret(cleaned, secrets(h));

  const events = h.server.events;
  const readAt = events.findIndex(event => event.type === 'read');
  assert.ok(readAt >= 0);
  assert.equal(events[readAt].online, false);
  assert.ok(events.slice(0, readAt).some(event => event.type === 'absent'));
  assert.ok(events.slice(0, readAt).some(event => event.type === 'exchange' && event.op === 'Attach' && event.online));
  assert.ok(events.slice(readAt + 1).some(event => event.type === 'absent'));
  assert.equal(h.server.isOnline(), false);

  const pass = await h.invoke('report', { stage: 'PASS' });
  assert.equal(pass.ok, true);
  assert.equal(pass.value, null);
  assert.equal(h.logs.length, 1);
  assert.equal(h.logs[0][1], 'OwnerLab');
  assert.equal(h.logs[0][3], 'PASS');
  noSecret(h.logs, secrets(h));

  h.cleanup();
  assert.equal(h.channel.handler, null);
  assert.equal(h.lifecycle.includes('configure'), true);
  assert.equal(h.lifecycle.includes('cleanup'), true);
});

test('unsupported or failed child launch returns a fixed error without exposing the private path', async () => {
  const unsupported = host({ supported: false });
  const result = await unsupported.invoke('start');
  assert.equal(result.ok, false);
  assert.equal(result.code, 'start');
  assert.equal(result.message, 'Owner lab request failed');
  assert.equal(unsupported.starts.length, 0);
  assert.equal(JSON.stringify(result).includes(filesDir), false);

  const failed = host({ startReject: true });
  const launch = await failed.invoke('start');
  assert.equal(launch.ok, false);
  assert.equal(launch.code, 'start');
  assert.equal(JSON.stringify(launch).includes('/private/files'), false);
  assert.equal(failed.starts.length, 1);
});

test('a Start response that never arrives is not replayed with the single-use ticket', async () => {
  const h = host({ dropStartReply: true });
  const result = await h.invoke('start');
  assert.equal(result.ok, false);
  assert.equal(result.code, 'start');
  assert.equal(h.server.frames.filter(frame => frame.op === 'Start').length, 1);
  const again = await h.invoke('start');
  assert.equal(again.ok, false);
  assert.equal(h.server.frames.filter(frame => frame.op === 'Start').length, 1);
});

test('reattach rejects a response bound to another instance and reports only a fixed error', async () => {
  const h = host({ tamperAttach: true });
  parseView(await h.invoke('start'));
  parseView(await h.invoke('snapshot'));
  parseView(await h.invoke('snapshot'));
  await h.invoke('disconnect');
  const result = await h.invoke('attach');
  assert.equal(result.ok, false);
  assert.equal(result.code, 'attach');
  assert.equal(result.message, 'Owner lab request failed');
  noSecret(result, secrets(h));
});

test('cleanup rejects a syntactically valid but stale cleanup receipt', async () => {
  const h = host({ badReceipt: true });
  parseView(await h.invoke('start'));
  parseView(await h.invoke('snapshot'));
  parseView(await h.invoke('snapshot'));
  parseView(await h.invoke('stop'));
  const result = await h.invoke('cleanup');
  assert.equal(result.ok, false);
  assert.equal(result.code, 'cleanup');
  assert.equal(h.server.isOnline(), false);
  assert.ok(h.server.events.some(event => event.type === 'read' && event.online === false));
});

test('client keeps waiting for endpoint absence and fails when cleanup never settles', async () => {
  const util = { generateRandomUUID: () => randomUUID() };
  const instance = randomUUID();
  const ticket = randomUUID();
  const fake = server(instance, ticket, { neverClose: true });
  const owner = loadOwner(fake.client, util);
  const link = new owner.OwnerLink(filesDir, instance, ticket);
  const attached = await link.attach();
  assert.equal(attached.generation, 0);
  await link.start();
  await link.refresh();
  const running = await link.refresh();
  assert.equal(running.phase, 'running');
  await link.stop();
  await assert.rejects(link.waitForCleanup(20), /Owner cleanup timeout/);
  assert.equal(fake.events.filter(event => event.type === 'exchange' && event.op === 'Attach').length > 0, true);
});

test('reports are restricted to complete stage names and known failure kinds', async () => {
  const h = host();
  const allowed = [
    'start.ok', 'running.ok', 'disconnect.ok', 'attach.ok', 'checks.ok', 'stop.ok', 'cleanup.ok',
    'manager.ok', 'FAIL.manager.StateError.123',
    'PASS', 'FAIL.close', 'FAIL.start.StateError.1', 'FAIL.checks.TimeoutException.12.34',
    'FAIL.cleanup.PlatformException.0', 'FAIL.attach.Error.2.40', 'snapshot.bytes.65537',
  ];
  for (const stage of allowed) {
    const result = await h.invoke('report', { stage });
    assert.equal(result.ok, true);
    assert.equal(result.value, null);
    const logged = h.logs.pop();
    assert.equal(logged[0], 0);
    assert.equal(logged[1], 'OwnerLab');
    assert.equal(logged[2], '%{public}s');
    assert.equal(logged[3], stage);
  }
  for (const stage of [
    '', ' PASS', 'PASS ', 'PASS.extra', 'start.ok.extra', 'FAIL.unknown.Error.1',
    'FAIL.start.Error.', 'FAIL.start.Error.123456', 'FAIL.start.Private.1',
    'FAIL.start.Error.1.2.3', 'FAIL.start.Error.1\nprivate', 'FAIL.start.Error./private/files',
    'snapshot.bytes.private', 'snapshot.bytes.12345678', 'snapshot.bytes.65537.extra',
  ]) {
    const result = await h.invoke('report', { stage });
    assert.equal(result.ok, true);
    assert.equal(h.logs.length, 0, stage);
  }
});

for (const preflight of ['', 'unavailable', 'busy']) {
  test('an ambiguous or existing endpoint never launches a child: ' + JSON.stringify(preflight), async () => {
    const h = host({ preflight });
    assert.equal((await h.invoke('start')).ok, false);
    assert.equal(h.starts.length, 0);
  });
}

test('Flutter engine teardown while discovery is pending invalidates the launch', async () => {
  const gate = Promise.withResolvers();
  const h = host({ preflight: gate.promise });
  const attempt = h.invoke('start');
  h.cleanup();
  h.reopen();
  gate.resolve('absent');
  assert.equal((await attempt).ok, false);
  assert.equal(h.starts.length, 0);
  assert.equal((await h.invoke('inspect')).value, 'absent');
});

function delayReply() {
  const arrived = Promise.withResolvers();
  const gate = Promise.withResolvers();
  let target;
  return {
    hold(op) { target = op; return arrived.promise; },
    intercept(op, reply) {
      if (target !== op) return reply;
      target = undefined;
      arrived.resolve();
      return gate.promise.then(() => reply);
    },
    release: gate.resolve,
  };
}

async function running(options) {
  const h = host(options);
  parseView(await h.invoke('start'));
  parseView(await h.invoke('snapshot'));
  assert.equal(parseView(await h.invoke('snapshot')).phase, 'running');
  return h;
}

test('disconnect during discovery cancels launch even when the endpoint is absent', async () => {
  const gate = Promise.withResolvers();
  const h = host({ preflight: gate.promise });
  const opening = h.invoke('start');
  assert.equal((await h.invoke('disconnect')).ok, true);
  gate.resolve('absent');
  assert.equal((await opening).code, 'start');
  assert.equal(h.starts.length, 0);
  assert.equal((await h.invoke('start')).ok, false);
});

test('disconnect during a pending launch never redeems the ticket', async () => {
  const launch = Promise.withResolvers();
  const h = host({ launch: launch.promise });
  const opening = h.invoke('start');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.starts.length, 1);
  await h.invoke('disconnect');
  launch.resolve();
  assert.equal((await opening).code, 'start');
  assert.deepEqual(h.server.frames, []);
  assert.equal((await h.invoke('snapshot')).code, 'snapshot');
});

for (const op of ['Attach', 'Start']) {
  test('a delayed initial ' + op + ' cannot attach a disconnected engine or replay Start', async () => {
    const delay = delayReply();
    const h = host(delay);
    const arrived = delay.hold(op);
    const opening = h.invoke('start');
    await arrived;
    assert.equal((await h.invoke('attach')).code, 'attach');
    await h.invoke('disconnect');
    delay.release();
    assert.equal((await opening).code, 'start');
    assert.equal((await h.invoke('start')).code, 'start');
    assert.equal((await h.invoke('snapshot')).code, 'snapshot');
    assert.deepEqual(h.server.frames.map(f => f.op), op === 'Attach' ? ['Attach'] : ['Attach', 'Start']);
  });
}

test('repeated disconnect preserves one verified client exit until reattach', async () => {
  const exits = [];
  const h = await running({ bundle: 'org.flclash.harmony.vpncheck', exit: code => exits.push(code) });
  assert.equal((await h.invoke('exitClient')).code, 'exit');
  for (let i = 0; i < 2; i++) {
    await h.invoke('disconnect');
    await h.invoke('disconnect');
    if (i === 0) {
      assert.equal(parseView(await h.invoke('attach')).phase, 'running');
      assert.equal((await h.invoke('exitClient')).code, 'exit');
    }
  }
  void h.invoke('exitClient');
  assert.deepEqual(exits, [0]);
  await h.invoke('disconnect');
  assert.equal((await h.invoke('exitClient')).code, 'exit');
});

test('a second disconnect invalidates a pending reattach even if no replacement exists', async () => {
  const delay = delayReply();
  const h = await running(delay);
  await h.invoke('disconnect');
  const arrived = delay.hold('Attach');
  const stale = h.invoke('attach');
  await arrived;
  await h.invoke('disconnect');
  delay.release();
  assert.equal((await stale).code, 'attach');
  assert.equal((await h.invoke('snapshot')).code, 'snapshot');
  assert.equal(parseView(await h.invoke('attach')).phase, 'running');
});

test('only one attach is in flight per intent and an older completion cannot replace a newer one', async () => {
  const delay = delayReply();
  const h = await running(delay);
  await h.invoke('disconnect');
  const arrived = delay.hold('Attach');
  const stale = h.invoke('attach');
  await arrived;
  const before = h.server.frames.length;
  assert.equal((await h.invoke('attach')).code, 'attach');
  assert.equal(h.server.frames.length, before);
  await h.invoke('disconnect');
  h.server.coord.beat();
  const current = parseView(await h.invoke('attach'));
  delay.release();
  assert.equal((await stale).code, 'attach');
  assert.deepEqual(parseView(await h.invoke('snapshot')), current);
});

test('reattach uses the last connected snapshot to detect a counter rollback', async () => {
  const h = await running();
  h.server.coord.beat();
  assert.equal(parseView(await h.invoke('snapshot')).checks, 2);
  await h.invoke('disconnect');
  h.server.coord.checks = 1;
  assert.equal((await h.invoke('attach')).code, 'attach');
  assert.equal((await h.invoke('stop')).code, 'stop');
});

test('disconnect during inspection invalidates its result and cannot authorize recovery', async () => {
  const live = server(randomUUID(), randomUUID());
  live.coord.start(); live.coord.requestTraffic(); live.coord.requestTraffic();
  const delay = delayReply();
  const h = host({ runningServer: live, ...delay });
  const arrived = delay.hold('Attach');
  const stale = h.invoke('inspect');
  await arrived;
  assert.equal((await h.invoke('disconnect')).ok, true);
  delay.release();
  assert.equal((await stale).code, 'inspect');
  assert.equal((await h.invoke('recover')).code, 'recover');
  assert.deepEqual(live.frames.map(f => f.op), ['Attach']);
});

test('a disconnected pending stop can only retire, with a single cleanup probe and receipt', async () => {
  const delay = delayReply();
  const h = await running({ ...delay, linger: 0 });
  const arrived = delay.hold('Stop');
  const stopping = h.invoke('stop');
  await arrived;
  assert.equal((await h.invoke('disconnect')).ok, true);
  for (const method of ['stop', 'observe', 'attach', 'start', 'snapshot', 'cleanup']) {
    assert.equal((await h.invoke(method)).ok, false, method);
  }
  delay.release();
  assert.equal(parseView(await stopping).phase, 'stopping');
  const [a, b] = await Promise.all([h.invoke('cleanup'), h.invoke('cleanup')]);
  assert.equal(parseView(a).endpointAbsent, true);
  assert.deepEqual(a, b);
  assert.equal(h.server.frames.filter(f => f.op === 'Stop').length, 1);
  assert.equal(h.server.events.filter(e => e.type === 'read').length, 1);
  assert.equal((await h.invoke('attach')).code, 'attach');
});

test('destroying the engine fences delayed stop and cleanup replies', async () => {
  for (const method of ['stop', 'cleanup']) {
    const delay = delayReply();
    const h = await running({ ...delay, linger: 0 });
    if (method === 'cleanup') parseView(await h.invoke('stop'));
    const arrived = delay.hold(method === 'stop' ? 'Stop' : 'Attach');
    const closing = h.invoke(method);
    await arrived;
    h.cleanup();
    delay.release();
    assert.equal((await closing).code, method);
    assert.equal(h.server.events.filter(e => e.type === 'read').length, 0);
  }
});

test('cold recovery cannot take control of a replacement instance', async () => {
  const live = server(randomUUID(), randomUUID(), { tamperAttach: true });
  live.coord.start(); live.coord.requestTraffic(); live.coord.requestTraffic();
  const h = host({ runningServer: live });
  assert.equal((await h.invoke('inspect')).value, 'running');
  assert.equal((await h.invoke('recover')).ok, false);
  assert.equal((await h.invoke('stop')).ok, false);
  assert.deepEqual(live.frames.map(f => f.op), ['Attach', 'Attach']);
});

test('reopened UI resumes the running instance without Start, a new child or a saved ticket', async () => {
  const previous = server(randomUUID(), randomUUID(), { linger: 0 });
  previous.coord.start();
  previous.coord.requestTraffic();
  previous.coord.requestTraffic();
  previous.coord.beat();
  const h = host({ runningServer: previous });
  assert.equal((await h.invoke('inspect')).value, 'running');
  assert.equal(parseView(await h.invoke('recover')).checks, 2);
  assert.equal((await h.invoke('start')).ok, false);
  assert.equal((await h.invoke('recover')).ok, false);
  assert.equal((await h.invoke('exitClient')).ok, false);
  assert.equal((await h.invoke('disconnect')).ok, true);
  previous.coord.beat();
  assert.equal(parseView(await h.invoke('attach')).checks, 3);
  assert.equal(parseView(await h.invoke('stop')).phase, 'stopping');
  assert.equal(parseView(await h.invoke('cleanup')).endpointAbsent, true);
  assert.equal(h.starts.length, 0);
  assert.equal(previous.frames.filter(f => f.op === 'Start' || f.ticket).length, 0);
  assert.equal(previous.frames.filter(f => f.op === 'Stop').length, 1);
});

test('recover never creates an owner when no live generation exists', async () => {
  for (const options of [{}, { preflight: '' }, { runningServer: server(randomUUID(), randomUUID()) }]) {
    const h = host(options);
    assert.equal((await h.invoke('recover')).ok, false);
    assert.equal((await h.invoke('exitClient')).ok, false);
    assert.equal((await h.invoke('start')).ok, false);
    assert.deepEqual(h.starts, []);
  }
});
