import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { sandbox } from './service-fixture.mjs';

const root = '/private/应用/files', home = `${root}/profile-runtime/trial`;
const methods = JSON.parse(readFileSync(new URL('../../concord/schema/api.json', import.meta.url)))
  .methods.map(entry => entry.name);
const A = 'a'.repeat(64), B = 'b'.repeat(64);
const draftRevision = 987;
const path = rev => `${root}/profile-trial/sample-${rev}.yaml`;
const checks = ['config.validate', 'config.apply', 'config.general', 'rule.list', 'engine.state', 'proxy.groups'];

function resultFor(method, pass) {
  switch (method) {
    case 'core.hello': return {
      protocol: 1, methods: [...methods], engine: { state: 'created' },
      platform: { os: 'ohos', privileged: false, capabilities: ['host.protect', 'tun.inherited'] },
    };
    case 'core.init': return {};
    case 'config.validate': return { issues: [] };
    case 'config.apply': return { warnings: [], digest: pass === 2 ? B : A };
    case 'config.general': return {
      port: 0, mixedPort: 0, socksPort: 0, redirPort: 0, tproxyPort: 0, mode: 'rule',
      allowLan: false, geoAutoUpdate: false, tun: { enable: false }, selections: {},
      geoxUrl: { mmdb: '', asn: '', geosite: '' },
    };
    case 'rule.list': return { rules: [
      { type: 'IPCIDR', payload: '192.0.2.2/32', target: 'GLOBAL' },
      { type: 'Match', payload: '', target: 'REJECT' },
    ] };
    case 'engine.state': return { snapshot: { state: 'configured', faults: [] } };
    case 'proxy.groups': return {
      order: ['GLOBAL'],
      groups: [{ name: 'GLOBAL', type: 'Selector', now: 'TEST-NODE', all: ['TEST-NODE'],
        hidden: false, emptyFallback: 'REJECT' }],
      nodes: [{ name: 'DIRECT', type: 'Direct' }, { name: 'TEST-NODE', type: 'Vmess' }],
    };
    default: throw new Error('Unexpected RPC');
  }
}

function setup({ lab = true, baseline = 'stage', request = randomUUID(), revision = draftRevision, journal, rpc, close } = {}) {
  const trace = [], calls = [], entries = [], logs = [];
  let active = true, pass = 0;
  const bridge = {
    serviceLab: lab, version: '1.2.3',
    async profileTrial(dir, op, rev, input) {
      trace.push(`${op}:${rev}`);
      entries.push({ dir, op, rev, input });
      const reply = await journal?.(op, rev, pass);
      if (reply !== undefined) return reply;
      if (op === 'open') return baseline;
      if (op === 'stage' || op === 'restore') return rev === 1 ? A : B;
      return 'ok';
    },
    open() {
      trace.push('connect');
      return {
        async request(frame) {
          const request = JSON.parse(frame), { method, id } = request;
          if (method === 'config.validate') pass++;
          calls.push(request);
          trace.push(method);
          const reply = { jsonrpc: '2.0', id, result: resultFor(method, pass) };
          await rpc?.(method, pass, reply, () => { active = false; });
          return JSON.stringify(reply);
        },
        close() { trace.push('disconnect'); close?.(); },
      };
    },
  };
  const log = (...args) => logs.push(args);
  const x = sandbox({
    'libflclash_bridge.so': { default: bridge },
    '@kit.ArkTS': { util: { generateRandomUUID: () => randomUUID() } },
    '@kit.PerformanceAnalysisKit': { hilog: { info: log, error: log } },
  });
  x.load('extension/CoreClient');
  const config = x.load('extension/Configuration');
  x.load('extension/ProxyGroups');
  const { ApplyTransaction } = x.load('extension/ApplyTransaction');
  const run = () => new ApplyTransaction(() => active, request).run(root, revision);
  return { run, request, revision, config, trace, calls, entries, logs, cancel: () => { active = false; } };
}

for (const baseline of ['stage', 'restore', 'recover']) {
  test(`${baseline}: verify A before B, veto B, reapply the same A before closing`, async () => {
    const x = setup({ baseline });
    await x.run();
    assert.deepEqual(x.trace, [
      'connect', 'core.hello', `open:${x.revision}`, 'core.init', baseline === 'stage' ? 'stage:1' : 'restore:1',
      ...checks, 'confirm:1', 'stage:2', ...checks, 'restore:1', ...checks, 'confirm:1', 'disconnect', 'close:0',
    ]);
    const ticket = x.entries[0].input;
    assert.equal(ticket, x.request);
    assert.equal(ticket.length, 36);
    assert.deepEqual(x.entries.map(({ op, rev }) => `${op}:${rev}`), [
      `open:${x.revision}`, baseline === 'stage' ? 'stage:1' : 'restore:1', 'confirm:1', 'stage:2',
      'restore:1', 'confirm:1', 'close:0',
    ]);
    assert.equal(x.entries.filter(({ rev }) => rev === x.revision).length, 1);
    for (const { dir, op, input } of x.entries) {
      assert.equal(dir, root);
      assert.equal(input, op === 'confirm' ? `${ticket}:${A}` : ticket);
    }
    assert.deepEqual(x.calls[1].params, { home });
    for (const method of ['config.validate', 'config.apply', 'engine.state']) {
      assert.deepEqual(x.calls.filter(r => r.method === method).map(r => r.params), [1, 2, 1].map(rev => {
        if (method === 'engine.state') return { credit: 0 };
        const profile = { path: path(rev) };
        return method === 'config.apply' ? { source: { whole: profile } } : { profile };
      }));
    }
    assert.deepEqual(x.logs.map(log => log[2]),
      ['trial.handoff', baseline === 'recover' ? 'trial.recovered' : 'trial.baseline', 'trial.veto', 'trial.restored']);
    assert(!JSON.stringify(x.logs).includes(ticket));
    assert(!JSON.stringify(x.logs).includes(String(x.revision)));
    x.config.claimEngine();
    x.config.releaseEngine();
  });
}

test('a pending B is not recovered until A is checked and confirmed', async () => {
  const x = setup({ baseline: 'recover', journal(op) { if (op === 'confirm') return 'stale'; } });
  await assert.rejects(x.run(), /trial failed/);
  assert.deepEqual(x.trace.slice(4), ['restore:1', ...checks, 'confirm:1', 'disconnect', 'close:0']);
  assert(!x.logs.some(log => log[2] === 'trial.recovered'));
});

for (const [condition, fail, attemptsClose] of [
  ['expired draft', () => { throw new Error('private data'); }, false],
  ['missing draft', () => '', true],
]) {
  test(`${condition}: failed open leaves the core uninitialized and allows retry`, async () => {
    let first = true;
    const x = setup({
      journal(op) {
        if (op === 'open' && first) {
          first = false;
          return fail();
        }
      },
    });
    await assert.rejects(x.run(), /trial failed/);
    assert.deepEqual(x.entries[0], { dir: root, op: 'open', rev: x.revision, input: x.request });
    assert(!x.calls.some(({ method }) => ['core.init', 'config.validate', 'config.apply'].includes(method)));
    assert(!x.logs.some(log => log[2] === 'trial.handoff'));
    assert(!JSON.stringify(x.logs).includes('private data'));
    const expectedEntries = [`open:${x.revision}`];
    if (attemptsClose) {
      expectedEntries.push('close:0');
      assert.deepEqual(x.entries[1], { dir: root, op: 'close', rev: 0, input: x.request });
    }
    assert.deepEqual(x.entries.map(({ op, rev }) => `${op}:${rev}`), expectedEntries);
    await x.run();
    assert.equal(x.calls.filter(({ method }) => method === 'config.apply').length, 3);
    assert.equal(x.logs.filter(log => log[2] === 'trial.handoff').length, 1);
    assert.equal(x.trace.at(-1), 'close:0');
    x.config.claimEngine();
    x.config.releaseEngine();
  });
}

for (const [method, name, change] of [
  ['config.validate', 'issues', v => v.issues.push('private data')],
  ['config.apply', 'wrong digest', v => { v.digest = A; }],
  ['config.apply', 'missing digest', v => { delete v.digest; }],
  ['config.apply', 'warning', v => v.warnings.push('private data')],
  ['config.apply', 'compose result', v => { v.compose = {}; }],
  ['config.general', 'fallback', v => { v.fellBack = true; }],
  ['config.general', 'non-boolean fallback', v => { v.fellBack = 0; }],
  ['config.general', 'listener', v => { v.mixedPort = 1; }],
  ['config.general', 'TUN', v => { v.tun.enable = true; }],
  ['config.general', 'GEO download', v => { v.geoxUrl.mmdb = 'private data'; }],
  ['config.general', 'extra GEO source', v => { v.geoxUrl.extra = ''; }],
  ['config.general', 'saved pin', v => { v.selections.GLOBAL = 'DIRECT'; }],
  ['config.general', 'invalid selections', v => { v.selections = []; }],
  ['rule.list', 'disabled rule', v => { v.rules[0].disabled = true; }],
  ['rule.list', 'unexpected subnet', v => { v.rules[0].payload = '192.0.2.0/24'; }],
  ['rule.list', 'direct fallback', v => { v.rules[1].target = 'DIRECT'; }],
  ['engine.state', 'service fault', v => v.snapshot.faults.push({})],
  ['engine.state', 'running', v => { v.snapshot.state = 'running'; }],
  ['proxy.groups', 'unexpected order', v => v.order.push('Other')],
  ['proxy.groups', 'empty fallback', v => { v.groups[0].emptyFallback = 'DIRECT'; }],
  ['proxy.groups', 'unexpected choice', v => { v.groups[0].now = 'DIRECT'; }],
  ['proxy.groups', 'implicit direct', v => v.groups[0].all.push('DIRECT')],
  ['proxy.groups', 'provider', v => { v.nodes[1].provider = 'private data'; }],
  ['proxy.groups', 'extra node', v => v.nodes.push({ name: 'Other' })],
  ['proxy.groups', 'wrong protocol', v => { v.nodes[1].type = 'Direct'; }],
]) {
  test(`B ${name}: reject the trial even after a clean rollback`, async () => {
    const x = setup({ rpc(m, pass, reply) { if (pass === 2 && m === method) change(reply.result); } });
    await assert.rejects(x.run(), /^Error: Configuration trial failed$/);
    assert.deepEqual(x.trace.slice(-10), ['restore:1', ...checks, 'confirm:1', 'disconnect', 'close:0']);
    assert.equal(x.trace.filter(t => t === 'config.apply').length, method === 'config.validate' ? 2 : 3);
    assert(!x.trace.includes('confirm:2'));
    assert(!JSON.stringify(x.logs).includes('private data'));
    assert(!x.logs.some(log => log[2] === 'trial.veto'));
    assert.notEqual(x.logs.at(-1)[3], 'confirm');
  });
}

test('an explicit RPC failure may have loaded fallback; restore and fail', async () => {
  const x = setup({ rpc(method, pass, reply) {
    if (pass === 2 && method === 'config.apply') reply.error = { data: { fellBack: true } };
  } });
  await assert.rejects(x.run(), /trial failed/);
  assert(x.trace.includes('restore:1'));
  assert.deepEqual(x.logs.at(-1).slice(2), ['trial.failed.%{public}s', 'apply']);
});

for (const failure of ['late receipt', 'transport', 'cancel']) {
  test(`B ${failure}: do not issue an overlapping apply or confirm`, async () => {
    const x = setup({ rpc(method, pass, reply, cancel) {
      if (pass !== 2 || method !== 'config.apply') return;
      if (failure === 'cancel') cancel();
      if (failure === 'late receipt') reply.id--;
      if (failure === 'transport') throw new Error('private data');
    } });
    await assert.rejects(x.run(), /trial failed/);
    assert.deepEqual(x.trace.slice(-4), ['config.validate', 'config.apply', 'disconnect', 'close:0']);
    assert(!JSON.stringify(x.logs).includes('private data'));
    if (failure !== 'cancel') await assert.rejects(x.run(), /Engine unavailable/);
    assert.equal(x.trace.filter(t => t === 'connect').length, 1);
  });
}

for (const failure of ['missing method', 'busy', 'unknown journal', 'stale journal', 'bad hash', 'A confirm']) {
  test(`reject before staging B: ${failure}`, async () => {
    const x = setup({
      baseline: failure === 'unknown journal' ? '2' : 'restore',
      rpc(method, pass, { result }) {
        if (method !== 'core.hello') return;
        if (failure === 'missing method') result.methods = result.methods.filter(m => m !== 'proxy.groups');
        if (failure === 'busy') result.engine.state = 'running';
      },
      journal(op) {
        if (failure === 'stale journal' && op === 'open') throw new Error('private data');
        if (failure === 'bad hash' && op === 'restore') return 'bad';
        if (failure === 'A confirm' && op === 'confirm') return 'stale';
      },
    });
    await assert.rejects(x.run(), /trial failed/);
    assert(!x.trace.includes('stage:2'));
    assert.equal(x.trace.includes('close:0'), ['unknown journal', 'bad hash', 'A confirm'].includes(failure));
    assert(!JSON.stringify(x.logs).includes('private data'));
  });
}

for (const failure of ['same digest', 'restore file', 'changed baseline', 'restore receipt', 'restore confirm']) {
  test(`never pass with ${failure}`, async () => {
    const x = setup({
      journal(op, rev, pass) {
        if (failure === 'same digest' && rev === 2) return A;
        if (failure === 'restore file' && op === 'restore') throw new Error();
        if (failure === 'changed baseline' && op === 'restore') return B;
        if (failure === 'restore confirm' && op === 'confirm' && pass === 3) return 'stale';
      },
      rpc(method, pass, { result }) {
        if (method === 'config.apply' && pass === 3 && ['changed baseline', 'restore receipt'].includes(failure)) {
          result.digest = B;
        }
      },
    });
    await assert.rejects(x.run(), /trial failed/);
    assert(!x.trace.includes('confirm:2'));
    if (failure === 'same digest') assert(!x.calls.some(r => JSON.stringify(r).includes('sample-2.yaml')));
    else assert(!x.logs.some(log => log[2] === 'trial.restored'));
    if (!['same digest', 'restore confirm'].includes(failure)) {
      assert.equal(x.trace.filter(t => t === 'confirm:1').length, 1);
    }
  });
}

test('lab and activity gates prevent opening the session or journal', async () => {
  for (const lab of [true, false]) {
    const x = setup({ lab });
    if (lab) x.cancel();
    await assert.rejects(x.run(), /unavailable/);
    assert.deepEqual(x.trace, []);
  }
});

test('hold the shared diagnostic gate while a response is pending, reject concurrent trials', async () => {
  const waiting = Promise.withResolvers(), started = Promise.withResolvers();
  const x = setup({ rpc(method, pass) {
    if (method === 'config.apply' && pass === 2) { started.resolve(); return waiting.promise; }
  } });
  const run = x.run();
  await started.promise;
  assert.throws(() => x.config.claimEngine(), /unavailable/);
  await assert.rejects(x.run(), /unavailable/);
  waiting.resolve();
  await run;
  assert.equal(x.trace.filter(t => t === 'connect').length, 1);
});

for (const failure of ['journal', 'client']) {
  test(`uncertain ${failure} teardown prevents success and reuse`, async () => {
    const x = setup({
      close() { if (failure === 'client') throw new Error(); },
      journal(op) { if (failure === 'journal' && op === 'close') return 'error'; },
    });
    await assert.rejects(x.run());
    assert.deepEqual(x.trace.slice(-2), ['disconnect', 'close:0']);
    await assert.rejects(x.run(), /Engine unavailable/);
  });
}
