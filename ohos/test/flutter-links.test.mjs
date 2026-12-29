import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { compile } from './ets.mjs';
import { profileLinkSkill } from '../flutter/project.mjs';

const load = compile(new URL('../flutter/ProfileLinkEntry.ets', import.meta.url));
const launcher = {};
compile(new URL('../flutter/PublicLinks.ets', import.meta.url))(launcher);
const cold = 'flclash://install-config?url=https%3A%2F%2Fexample.invalid%2Fone';
const hot = 'clashmeta://install-config?url=https%3A%2F%2Fexample.invalid%2Ftwo';
const action = 'ohos.want.action.viewData';

function harness(openLink) {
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
    context = { openLink };
    onForeground() {}
    onCreate() { calls.push('create'); }
    onNewWant() { calls.push('want'); }
    configureFlutterEngine() { calls.push('attach'); }
    cleanUpFlutterEngine() { calls.push('detach'); }
  }
  let channel;
  class MethodChannel {
    constructor(messenger, name) {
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
    './SharedEntry': { default: SharedEntry },
  })[name]);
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
  return {
    calls, sends, channels, foreground: () => app.onForeground(),
    start: (uri, launchReason = 1) => app.onCreate({ action, uri }, { launchReason }),
    receive: (uri, verb = action, launchReason = 1) => app.onNewWant({ uri, action: verb }, { launchReason }),
    attach: () => app.configureFlutterEngine(engine),
    replace: () => app.configureFlutterEngine(createEngine()),
    cleanupOld: () => app.cleanUpFlutterEngine(engine),
    detach() { app.cleanUpFlutterEngine(engine); assert.equal(channel.handler, null); },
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
