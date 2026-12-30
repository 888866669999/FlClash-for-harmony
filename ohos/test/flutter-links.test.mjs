import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { compile } from './ets.mjs';
import { checkDynamicColor, profileLinkSkill } from '../flutter/project.mjs';

const load = compile(new URL('../flutter/ProfileLinkEntry.ets', import.meta.url));
const launcher = {};
compile(new URL('../flutter/PublicLinks.ets', import.meta.url))(launcher);
const cold = 'flclash://install-config?url=https%3A%2F%2Fexample.invalid%2Fone';
const hot = 'clashmeta://install-config?url=https%3A%2F%2Fexample.invalid%2Ftwo';
const action = 'ohos.want.action.viewData';

function harness(openLink, getColorSync) {
  const sends = [];
  const calls = [];
  const channels = [];
  class NetworkEvents {
    foreground() { this.active = true; }
    detach() { this.closed = true; }
  }
  class EventChannel {
    constructor(messenger, name) {
      assert.equal(name, 'org.flclash.harmony/network');
      this.messenger = messenger;
    }
    setStreamHandler(handler) { this.messenger.network = handler; }
  }
  class SharedEntry {
    context = { openLink, resourceManager: { getColorSync } };
    onWindowStageCreate(stage) { calls.push(stage); }
    onWindowStageWillDestroy(stage) { calls.push(['destroy', stage]); }
    onForeground() {}
    onCreate() { calls.push('create'); }
    onNewWant() { calls.push('want'); }
    configureFlutterEngine() { calls.push('attach'); }
    cleanUpFlutterEngine() { calls.push('detach'); }
  }
  let channel;
  class MethodChannel {
    constructor(messenger, name) {
      if (name === 'io.material.plugins/dynamic_color') {
        messenger.colors = this;
        return;
      }
      if (name === 'plugins.flutter.io/url_launcher') {
        messenger.launcher = this;
        return;
      }
      if (name === 'org.flclash.harmony/profile-qr') {
        messenger.qr = this;
        return;
      }
      assert.equal(name, 'com.follow.clash/link');
      channel = this;
    }
    setMethodCallHandler(handler) { this.handler = handler; }
    invokeMethod(method, uri, reply) {
      assert.equal(method, 'link');
      sends.push({uri, reply});
    }
  }
  const out = {};
  load(out, name => ({
    '@ohos/flutter_ohos': { MethodChannel, EventChannel },
    './NetworkEvents': { NetworkEvents },
    './ProfileQr': { ProfileQr: class {} },
    './PublicLinks': launcher,
    '@kit.AbilityKit': { AbilityConstant: { LaunchReason: { START_ABILITY: 1 } } },
    '@kit.PerformanceAnalysisKit': { hilog: { warn() { calls.push('warn'); } } },
    './SharedEntry': { default: SharedEntry },
  })[name], undefined, undefined, undefined, name => ({ id: name === 'sys.color.brand' ? 73 : 0 }));
  const app = new out.default();
  function createEngine() {
    const messenger = {
      setMessageHandler(name, handler) {
        assert.equal(name, 'org.flclash.harmony/network');
        assert.equal(handler, null);
        this.removed = true;
      },
    };
    channels.push(messenger);
    return { getDartExecutor: () => ({ getBinaryMessenger: () => messenger }) };
  }
  const engine = createEngine();
  let current = engine;
  return {
    calls, sends, channels, foreground: () => app.onForeground(),
    createStage: stage => app.onWindowStageCreate(stage),
    destroyStage: stage => app.onWindowStageWillDestroy(stage),
    color(method) {
      let value;
      channels.at(-1).colors.handler.onMethodCall({ method }, {
        success: result => { value = result; }, notImplemented: () => { value = 'missing'; },
      });
      return value;
    },
    start: (uri, launchReason = 1) => app.onCreate({ action, uri }, { launchReason }),
    receive: (uri, verb = action, launchReason = 1) => app.onNewWant({ uri, action: verb }, { launchReason }),
    attach: () => app.configureFlutterEngine(current),
    replace() {
      current = createEngine();
      app.configureFlutterEngine(current);
    },
    cleanupOld: () => app.cleanUpFlutterEngine(engine),
    detach() { app.cleanUpFlutterEngine(current); assert.equal(channel.handler, null); },
    launch(url, method = 'launch') {
      const call = { method, argument: key => key === 'url' ? url : null };
      return new Promise(resolve => channels.at(-1).launcher.handler.onMethodCall(call, {
        success: resolve, notImplemented: () => resolve('missing'), error: (...args) => resolve(args),
      }));
    },
    take(method = 'takeLinks') {
      let result;
      channel.handler.onMethodCall({ method }, { success: value => { result = value; }, notImplemented: () => { result = false; } });
      return result;
    },
  };
}

test('each new stage requests native window memory without delaying Flutter startup', async () => {
  for (const failure of ['none', 'throw', 'reject']) {
    const h = harness();
    const requested = [];
    for (const id of [1, 2]) {
      const stage = { setWindowRectAutoSave(enabled) {
        requested.push([id, enabled]);
        if (failure === 'throw') throw new Error('unsupported');
        if (failure === 'reject') return Promise.reject(new Error('unavailable'));
        return Promise.resolve();
      } };
      h.createStage(stage);
      assert.equal(h.calls.at(-1), stage);
      h.foreground();
    }
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(requested, [[1, true], [2, true]]);
    assert.equal(h.calls.filter(item => item === 'warn').length, failure === 'none' ? 0 : 2);
  }
});

for (const code of [1300002, 1300003]) {
  test('native window memory retries ' + code + ' once per foreground and stops after success', async () => {
    const h = harness();
    let attempts = 0;
    const retry = Promise.withResolvers();
    h.createStage({ setWindowRectAutoSave(enabled) {
      assert.equal(enabled, true);
      if (++attempts === 1) return Promise.reject({ code });
      return retry.promise;
    } });
    h.foreground();
    assert.equal(attempts, 1);
    await Promise.resolve();
    h.foreground();
    h.foreground();
    assert.equal(attempts, 2);
    retry.resolve();
    await Promise.resolve();
    h.foreground();
    assert.equal(attempts, 2);
    assert.ok(!h.calls.includes('warn'));
  });
}

test('window memory bounds temporary failures and never retries permanent errors', () => {
  for (const code of [1300002, 1300003, 801, 401, undefined]) {
    const h = harness();
    let attempts = 0;
    h.createStage({ setWindowRectAutoSave() { attempts++; throw { code }; } });
    for (let i = 0; i < 10; i++) h.foreground();
    assert.equal(attempts, code === 1300002 || code === 1300003 ? 3 : 1);
    assert.equal(h.calls.filter(item => item === 'warn').length, 1);
  }
});

test('late completions neither cancel a replacement nor revive a destroyed stage', async () => {
  const h = harness();
  const first = Promise.withResolvers();
  const retry = Promise.withResolvers();
  const old = { setWindowRectAutoSave() { return first.promise; } };
  let attempts = 0;
  const stage = { setWindowRectAutoSave() {
    if (++attempts === 1) throw { code: 1300003 };
    return retry.promise;
  } };
  h.createStage(old);
  h.createStage(stage);
  h.destroyStage(old);
  first.resolve();
  await Promise.resolve();
  h.foreground();
  assert.equal(attempts, 2);
  h.destroyStage(stage);
  assert.deepEqual(h.calls.at(-1), ['destroy', stage]);
  retry.reject({ code: 1300002 });
  await Promise.resolve();
  h.foreground();
  assert.equal(attempts, 2);
});

test('a changed upstream color channel or result type requires host review', () => {
  const plugin = readFileSync(new URL('../../plugins/dynamic_color/lib/dynamic_color.dart', import.meta.url), 'utf8');
  checkDynamicColor(plugin);
  for (const anchor of ['io.material.plugins/dynamic_color', 'getCorePalette', 'getAccentColor', '<int>', '<List<dynamic>>']) {
    assert.throws(() => checkDynamicColor(plugin.replaceAll(anchor, 'other')), /system color channel/);
  }
  assert.throws(() => checkDynamicColor(plugin + plugin), /system color channel/);
});

test('the upstream color channel reads the system accent without inventing palette tones', () => {
  const calls = [];
  const h = harness(undefined, id => { calls.push(id); return 0xff123456; });
  h.attach();
  assert.equal(h.color('getCorePalette'), null);
  assert.equal(h.color('unknown'), 'missing');
  assert.equal(h.color('getAccentColor'), 0xff123456);
  assert.deepEqual(calls, [73]);
  h.replace();
  h.cleanupOld();
  assert.equal(h.channels[0].colors.handler, null);
  assert.equal(h.color('getAccentColor'), 0xff123456);
  h.detach();
  assert.equal(h.channels[1].colors.handler, null);
  const noColor = harness(undefined, () => { throw new Error('missing resource'); });
  noColor.attach();
  assert.equal(noColor.color('getAccentColor'), null);
});

test('launch and pre-listen links drain once, later ones reach the same Flutter engine', () => {
  const h = harness();
  h.start(cold);
  h.attach();
  h.receive(hot);
  assert.equal(h.take('unknown'), false);
  assert.deepEqual(h.take(), [cold, hot]);
  assert.deepEqual(h.take(), []);
  for (const {scheme, host} of profileLinkSkill().uris) {
    const uri = scheme + '://' + host + '?url=https%3A%2F%2Fexample.invalid%2Fpath%3Fx%3D1%26y%3D2';
    h.receive(uri);
    assert.equal(h.sends.at(-1).uri, uri);
    h.sends.at(-1).reply.success(null);
  }
  assert.equal(h.sends.length, 3);
  h.detach();
  assert.deepEqual(h.calls, ['create', 'attach', 'want', 'want', 'want', 'want', 'detach']);
});

test('recovery, unrelated actions, invalid encoding and unexpected authorities are ignored', () => {
  const h = harness();
  h.start(cold, 4);
  h.attach();
  h.receive(hot, 'ohos.want.action.home');
  for (const reason of [2, 3, 4, 5, 8, 9, 10, 11]) h.receive(hot, action, reason);
  for (const uri of [undefined, '', cold + '%FF', cold + '%', cold + 'a'.repeat(65536),
    'https://install-config?url=test', 'flclash://install-config.example/?url=test',
    'clash://not-a-profile?url=test', 'clash://install-config@other/?url=test']) h.receive(uri);
  assert.deepEqual(h.take(), []);
  assert.deepEqual(h.sends, []);
});

test('undelivered links queue only for the current engine; detached listeners do not replay', () => {
  const h = harness();
  h.attach();
  h.take();
  h.receive(hot);
  h.sends[0].reply.notImplemented();
  h.receive(cold);
  h.sends[1].reply.error('missing', '', null);
  assert.deepEqual(h.take(), [hot, cold]);
  h.receive(hot);
  h.detach();
  h.receive(cold);
  h.attach();
  h.sends[2].reply.notImplemented();
  assert.deepEqual(h.take(), [cold]);
  assert.deepEqual(h.take(), []);
});

test('late engine cleanup leaves cold and live profile links on the replacement channel', () => {
  const h = harness();
  h.attach();
  h.take();
  h.receive(hot);
  h.replace();
  h.receive(cold);
  h.cleanupOld();
  h.sends[0].reply.notImplemented();
  assert.deepEqual(h.take(), [cold]);
  h.receive(hot);
  assert.deepEqual(h.sends.map(s => s.uri), [hot, hot]);
  assert.deepEqual(h.take(), []);
});

test('pending links are bounded without collapsing independent user requests', () => {
  const h = harness();
  h.start(cold);
  for (let i = 0; i < 10; i++) h.receive(hot);
  h.attach();
  assert.deepEqual(h.take(), [cold, ...Array(7).fill(hot)]);
});

test('only the current engine receives foreground refreshes and owns QR, URL and network channels', () => {
  const h = harness();
  h.attach();
  h.replace();
  h.cleanupOld();
  h.foreground();
  const [old, current] = h.channels;
  assert.equal(old.network.closed, true);
  assert.equal(old.network.active, undefined);
  assert.equal(old.removed, true);
  assert.equal(old.qr.handler, null);
  assert.equal(old.launcher.handler, null);
  assert.equal(current.network.active, true);
  assert.equal(current.removed, undefined);
  assert.ok(current.qr.handler);
  assert.ok(current.launcher.handler);
});

const project = 'https://github.com/concord-net/FlClash';
const release = project + '/releases/tag/';

test('the public launcher accepts every upstream About link and published stable and pre tags', async () => {
  const source = file => readFileSync(new URL('../../lib/' + file, import.meta.url), 'utf8');
  const repo = source('common/constant.dart').match(/^const repository = '([^']+)';/m)[1];
  const about = [...source('views/about.dart').matchAll(/url: '([^']+)'/g)].map(match => match[1].replace('$repository', repo));
  assert.deepEqual(about, [project, 'https://github.com/concord-net/concord',
    'https://github.com/chen08209/prism_ui', 'https://t.me/FlClash']);
  const opened = [];
  const h = harness(async url => opened.push(url));
  h.attach();
  const urls = [...about, ...['v0.9.7', '1.0.0', 'v1.2.3-pre.4', 'v1.2.3-pre.45+2'].map(tag => release + tag)];
  for (const url of urls) assert.equal(await h.launch(url), true);
  assert.deepEqual(opened, urls);
  assert.deepEqual(h.take(), []);
});

test('profile links, arbitrary notifications, decorated URLs and non-release targets never leave the app', async () => {
  const opened = [];
  const h = harness(async url => opened.push(url));
  h.attach();
  h.receive(hot);
  assert.equal(await h.launch(project, 'canLaunch'), 'missing');
  for (const url of [cold, hot, null, false, {}, 'file:///test', 'https://example.invalid/private',
    project + '?test', project + '#detail', project + '/issues', project.replace('https:', 'http:'),
    project.replace('github.com', 'github.com@example.invalid'), 'https://t.me/FlClash?start=test',
    ...['', 'v1.2.3/', 'v1.2.3+2', 'v1.2.3-beta', 'v1.2.3-rs.1', 'v1.2.3-pre.', 'v1.2.3?key=test',
      'v1.2.3%2Ftest', 'v1.2.3\n', 'v1.2.3-pre.' + '0'.repeat(64)].map(tag => release + tag)]) {
    assert.equal(await h.launch(url), false);
  }
  assert.deepEqual(opened, []);
  assert.deepEqual(h.take(), [hot]);
});

test('only a missing handler permits offering a copy; system errors never echo their details', async () => {
  for (const code of [16000019, 16000005, 16000053, 801, undefined]) {
    const h = harness(() => {
      const error = { code, message: 'system details' };
      if (code === 801) throw error;
      return Promise.reject(error);
    });
    h.attach();
    assert.deepEqual(await h.launch(project), code === 16000019
      ? ['no_handler', 'No application handles this link', null] : false);
  }
});
