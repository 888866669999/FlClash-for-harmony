import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compile } from './ets.mjs';

const loadEntry = compile(new URL('../flutter/EntryAbility.ets', import.meta.url));
const loadDocuments = compile(new URL('../flutter/Documents.ets', import.meta.url));

function host(deviceType, { free = false, fault, api = 26 } = {}) {
  const sent = [];
  const channels = new Map();
  const lifecycle = [];
  let subscriptions = 0;
  let queries = 0;
  const timers = new Set();
  class FlutterAbility {
    onWindowStageCreate() { lifecycle.push('create'); }
    onWindowStageWillDestroy() { lifecycle.push('destroy'); }
    onForeground() { lifecycle.push('foreground'); }
    onBackPressed() { lifecycle.push('back'); }
    configureFlutterEngine() { lifecycle.push('configure'); }
    cleanUpFlutterEngine() { lifecycle.push('cleanup'); }
  }
  class MethodChannel {
    constructor(messenger, name) { channels.set(name, this); }
    setMethodCallHandler(handler) { this.handler = handler; }
    invokeMethod(...args) {
      if (fault === 'send') throw new Error('no engine');
      sent.push(args);
    }
  }
  const deviceInfo = {
    deviceType, sdkApiVersion: api,
    DeviceTypes: { TYPE_2IN1: '2in1', TYPE_TABLET: 'tablet', TYPE_PHONE: 'phone' },
  };
  const out = {};
  loadEntry(out, id => ({
    '@kit.BasicServicesKit': { deviceInfo },
    '@kit.PerformanceAnalysisKit': { hilog: { info() {}, warn() {} } },
    '@ohos/flutter_ohos': { FlutterAbility, MethodChannel },
    './Documents': { Documents: class {} },
  })[id], undefined, callback => { timers.add(callback); return callback; }, timer => timers.delete(timer));
  const app = new out.default();
  app.context = { terminateSelf: async () => lifecycle.push('exit') };
  const engine = { getDartExecutor: () => ({ getBinaryMessenger: () => ({}) }) };
  class MainWindow {
    listener = new Set();
    closing = new Set();
    constructor(mode) { this.free = mode; }
    async minimize() { lifecycle.push('minimize'); }
    isInFreeWindowMode() {
      queries++;
      if (fault === 'query') throw new Error('no query');
      return this.free;
    }
    on(name, callback) {
      if (name === 'windowWillClose') {
        if (fault === 'close') throw new Error('no close listener');
        this.closing.add(callback);
        return;
      }
      subscriptions++;
      if (fault === 'listen') throw new Error('no listener');
      assert.equal(name, 'freeWindowModeChange');
      this.listener.add(callback);
    }
    off(name, callback) {
      if (fault === 'off') throw new Error('closed');
      if (name === 'windowWillClose') return assert.ok(this.closing.delete(callback));
      assert.equal(name, 'freeWindowModeChange');
      assert.ok(this.listener.delete(callback));
    }
  }
  let current = new MainWindow(free);
  const stage = { getMainWindowSync() {
    if (fault === 'window') throw new Error('no window');
    return current;
  } };
  return {
    create: (target = stage) => app.onWindowStageCreate(target),
    destroy: (target = stage) => app.onWindowStageWillDestroy(target),
    newStage: () => ({ getMainWindowSync: () => current }),
    replaceWindow: () => { current = new MainWindow(current.free); },
    configure: (target = engine) => app.configureFlutterEngine(target),
    cleanup: (target = engine) => app.cleanUpFlutterEngine(target),
    replacement: () => ({ ...engine }),
    toggle: value => {
      current.free = value;
      for (const callback of current.listener) callback(value);
    },
    resume(value, failure) {
      current.free = value;
      fault = failure;
      app.onForeground();
    },
    get listener() { return current.listener; },
    get subscriptions() { return subscriptions; },
    get queries() { return queries; },
    desktop() {
      let value;
      channels.get('org.flclash.harmony/platform').handler.onMethodCall(
        { method: 'desktopLayout' }, { success: result => { value = result; } });
      return value;
    },
    observeClose() {
      channels.get('org.flclash.harmony/platform').handler.onMethodCall(
        { method: 'observeWindowClose' }, { success: value => assert.equal(value, null) });
    },
    back: () => app.onBackPressed(),
    confirm: args => new Promise(resolve => app.onMethodCall({ method: 'confirmWindowClose', args },
      { success: resolve })),
    finish: args => new Promise(resolve => app.onMethodCall({ method: 'finishWindowClose', args },
      { success: resolve })),
    background: args => new Promise(resolve => app.onMethodCall({ method: 'background', args },
      { success: resolve, error: resolve })),
    pop: () => app.popSystemNavigator(),
    get closing() { return current.closing; },
    sent, lifecycle, channels, timers,
  };
}

for (const type of ['phone', 'tablet', '2in1']) {
  for (const free of [false, true]) {
    test(`${type} free=${free} selects desktop independently of window size`, () => {
      const app = host(type, { free });
      app.create();
      app.configure();
      assert.equal(app.listener.size, 1);
      assert.equal(app.desktop(), type !== 'phone' || free);
      assert.deepEqual(app.sent, []);
      for (const mode of [free, !free, !free, free]) app.toggle(mode);
      assert.deepEqual(app.sent, type !== 'phone' ? [] : [
        ['desktopLayoutChanged', !free], ['desktopLayoutChanged', free],
      ]);
      app.destroy();
      app.cleanup();
      assert.equal(app.listener.size, 0);
      assert.deepEqual(app.lifecycle, ['create', 'configure', 'destroy', 'cleanup']);
      for (const channel of app.channels.values()) assert.equal(channel.handler, null);
    });
  }
}

test('foreground reconciles missed changes without resizing, duplicate subscriptions or spurious events', () => {
  for (const type of ['tablet', 'phone', '2in1']) {
    const app = host(type);
    app.create();
    app.configure();
    assert.equal(app.desktop(), type !== 'phone');
    app.resume(true);
    app.resume(true);
    app.resume(false, 'window');
    assert.equal(app.desktop(), true);
    app.resume(false, 'query');
    assert.equal(app.desktop(), true);
    app.resume(false);
    assert.equal(app.desktop(), type !== 'phone');
    assert.equal(app.subscriptions, 1);
    assert.deepEqual(app.sent, type !== 'phone' ? [] : [
      ['desktopLayoutChanged', true], ['desktopLayoutChanged', false],
    ]);
    assert.equal(app.lifecycle.filter(event => event === 'foreground').length, 5);
  }
});

test('foreground retries a transient stage or listener failure, then resumes live delivery', () => {
  for (const fault of ['window', 'listen', 'query']) {
    const app = host('phone', { fault });
    app.create();
    app.configure();
    assert.equal(app.desktop(), false);
    app.resume(true);
    assert.equal(app.desktop(), true);
    assert.equal(app.listener.size, 1);
    app.toggle(false);
    assert.deepEqual(app.sent, [['desktopLayoutChanged', true], ['desktopLayoutChanged', false]]);
    app.destroy();
    assert.equal(app.listener.size, 0);
  }
});

test('foreground moves the subscription to the current main window and ignores the old callback', () => {
  const app = host('phone');
  app.create();
  app.configure();
  assert.equal(app.desktop(), false);
  const old = app.listener;
  const [stale] = old;
  app.replaceWindow();
  app.resume(true);
  assert.equal(old.size, 0);
  assert.equal(app.listener.size, 1);
  stale(false);
  assert.equal(app.desktop(), true);
  app.resume(true);
  assert.equal(app.subscriptions, 2);
  app.toggle(false);
  assert.deepEqual(app.sent, [['desktopLayoutChanged', true], ['desktopLayoutChanged', false]]);
  app.destroy();
  assert.equal(app.listener.size, 0);
});

test('a queued mode event cannot overwrite the last known layout while the window is unreadable', () => {
  const app = host('phone');
  app.create();
  app.configure();
  assert.equal(app.desktop(), false);
  const [stale] = app.listener;
  app.replaceWindow();
  app.resume(false, 'window');
  stale(true);
  assert.equal(app.desktop(), false);
  app.resume(true);
  stale(false);
  assert.equal(app.desktop(), true);
  assert.deepEqual(app.sent, [['desktopLayoutChanged', true]]);
});

test('an unreadable replacement window does not inherit free mode from the previous one', () => {
  for (const fault of [undefined, 'listen']) {
    const app = host('phone', { free: true, fault });
    app.create();
    app.configure();
    assert.equal(app.desktop(), true);
    app.replaceWindow();
    app.resume(true, 'query');
    assert.equal(app.desktop(), false);
    app.toggle(true);
    assert.equal(app.desktop(), true);
    assert.deepEqual(app.sent, [['desktopLayoutChanged', false], ['desktopLayoutChanged', true]]);
  }
});

test('destroying a free stage restores device identity for the current and next engine', () => {
  for (const type of ['phone', 'tablet', '2in1']) {
    const app = host(type, { free: true, fault: 'off' });
    app.create();
    app.configure();
    assert.equal(app.desktop(), true);
    const [stale] = app.listener;
    app.destroy();
    stale(true);
    app.resume(true);
    assert.equal(app.queries, 1);
    assert.equal(app.desktop(), type !== 'phone');
    assert.deepEqual(app.sent, type !== 'phone' ? [] : [['desktopLayoutChanged', false]]);
    app.cleanup();
    app.configure(app.replacement());
    assert.equal(app.desktop(), type !== 'phone');
  }
});

test('destroy after engine cleanup clears free mode before the next engine subscribes', () => {
  const app = host('phone', { free: true });
  app.create();
  app.configure();
  assert.equal(app.desktop(), true);
  const [stale] = app.listener;
  app.cleanup();
  app.destroy();
  assert.equal(app.listener.size, 0);
  app.configure(app.replacement());
  stale(true);
  assert.equal(app.desktop(), false);
  assert.deepEqual(app.sent, []);
  app.create();
  assert.deepEqual(app.sent, [['desktopLayoutChanged', true]]);
});

test('foreground never revives a destroyed stage or sends updates to a detached engine', () => {
  const app = host('phone', { fault: 'listen' });
  app.create();
  app.configure();
  assert.equal(app.desktop(), false);
  app.destroy();
  app.resume(true);
  assert.equal(app.queries, 1);
  assert.equal(app.listener.size, 0);
  app.cleanup();
  app.create();
  app.resume(false);
  app.configure(app.replacement());
  assert.equal(app.desktop(), false);
  assert.deepEqual(app.sent, []);
  app.resume(true);
  assert.deepEqual(app.sent, [['desktopLayoutChanged', true]]);
});

test('engine-first launch and recreation deliver changes only to the active subscriber', () => {
  const app = host('phone', { free: true });
  app.configure();
  assert.equal(app.desktop(), false);
  app.create();
  assert.deepEqual(app.sent, [['desktopLayoutChanged', true]]);
  app.cleanup();
  app.toggle(false);
  app.configure();
  app.toggle(true);
  assert.equal(app.sent.length, 1);
  assert.equal(app.desktop(), true);
  app.toggle(false);
  assert.deepEqual(app.sent.at(-1), ['desktopLayoutChanged', false]);
});

test('replacing an engine drops old channels but late cleanup cannot silence the current window', () => {
  const app = host('phone');
  app.create();
  app.configure();
  assert.equal(app.desktop(), false);
  const old = [...app.channels.values()];
  const next = app.replacement();
  app.configure(next);
  for (const channel of old) assert.equal(channel.handler, null);
  app.toggle(true);
  assert.deepEqual(app.sent, []);
  assert.equal(app.desktop(), true);
  app.cleanup();
  app.toggle(false);
  assert.deepEqual(app.sent, [['desktopLayoutChanged', false]]);
  for (const channel of app.channels.values()) assert.ok(channel.handler);
  app.cleanup(next);
  for (const channel of app.channels.values()) assert.equal(channel.handler, null);
  app.toggle(true);
  assert.equal(app.sent.length, 1);
});

test('a queued callback from a closed stage cannot change a recreated phone window', () => {
  const app = host('phone');
  app.configure();
  app.create();
  assert.equal(app.desktop(), false);
  const [stale] = app.listener;
  app.destroy();
  stale(true);
  assert.equal(app.desktop(), false);
  app.create();
  app.toggle(true);
  stale(false);
  assert.equal(app.desktop(), true);
  assert.deepEqual(app.sent, [['desktopLayoutChanged', true]]);
});

test('a lost window during teardown cannot override the next stage', () => {
  const app = host('phone', { fault: 'off' });
  app.create();
  app.configure();
  const [stale] = app.listener;
  assert.equal(app.desktop(), false);
  app.destroy();
  app.create();
  stale(true);
  assert.equal(app.desktop(), false);
  app.toggle(true);
  assert.deepEqual(app.sent, [['desktopLayoutChanged', true]]);
});

test('directly replacing a free stage and receiving a late destroy never flashes touch mode', () => {
  const app = host('phone', { free: true });
  app.configure();
  app.create();
  assert.equal(app.desktop(), true);
  const [stale] = app.listener;
  const next = app.newStage();
  app.create(next);
  assert.equal(app.listener.size, 1);
  app.destroy();
  stale(false);
  assert.equal(app.desktop(), true);
  assert.deepEqual(app.sent, []);
  app.toggle(false);
  assert.deepEqual(app.sent, [['desktopLayoutChanged', false]]);
  app.destroy(next);
  assert.equal(app.listener.size, 0);
});

test('window failure preserves device identity and keeps the Flutter lifecycle intact', () => {
  for (const fault of ['window', 'listen', 'query']) {
    for (const type of ['2in1', 'tablet', 'phone']) {
      const app = host(type, { free: true, fault });
      app.create();
      app.configure();
      assert.equal(app.desktop(), type !== 'phone' || fault === 'listen');
      if (fault === 'query') {
        app.toggle(true);
        assert.equal(app.desktop(), true);
      }
      app.destroy();
      assert.deepEqual(app.lifecycle, ['create', 'configure', 'destroy']);
    }
  }
});

function windowHost(type = '2in1', options) {
  const app = host(type, options);
  app.create();
  app.configure();
  app.desktop();
  assert.equal(app.closing.size, 0);
  app.observeClose();
  return app;
}

test('tablet keeps desktop input from engine startup through window and title-bar changes', () => {
  const app = host('tablet');
  app.configure();
  assert.equal(app.desktop(), true);
  app.observeClose();
  app.create();
  assert.equal(app.closing.size, 0);
  app.toggle(true);
  const previous = app.closing;
  const [stale] = app.listener;
  assert.equal(previous.size, 1);
  app.replaceWindow();
  app.resume(false, 'query');
  stale(true);
  assert.equal(previous.size, 0);
  assert.equal(app.closing.size, 0);
  app.resume(true);
  assert.equal(app.closing.size, 1);
  app.toggle(false);
  assert.equal(app.closing.size, 0);
  app.destroy();
  assert.equal(app.desktop(), true);
  assert.deepEqual(app.sent, []);
});

test('only an opted-in window with a title bar subscribes; back always belongs to Flutter', () => {
  for (const [type, options, count] of [
    ['phone', {}, 0], ['phone', { free: true }, 1], ['tablet', {}, 0], ['tablet', { free: true }, 1],
    ['2in1', { api: 14 }, 0], ['2in1', { api: 15 }, 1],
  ]) {
    const app = windowHost(type, options);
    app.observeClose();
    app.back();
    assert.equal(app.lifecycle.at(-1), 'back');
    assert.equal(app.closing.size, count);
  }
  const retry = windowHost('2in1', { fault: 'close' });
  assert.equal(retry.closing.size, 0);
  retry.resume(false);
  assert.equal(retry.closing.size, 1);
});

test('a title-bar request coalesces clicks; SystemNavigator.pop allows exactly one termination', async () => {
  const app = windowHost();
  const [close] = app.closing;
  const first = close();
  assert.equal(close(), first);
  assert.equal(app.sent.length, 1);
  assert.deepEqual(app.sent[0].slice(0, 2), ['windowCloseRequested', 1]);
  app.sent[0][2].success(true);
  assert.equal(await first, true);
  const exit = close();
  assert.equal(app.pop(), true);
  app.sent[1][2].success(true);
  assert.equal(await exit, false);
  assert.equal(app.timers.size, 0);
  assert.ok(!app.lifecycle.includes('exit'));
  assert.equal(app.pop(), true);
  assert.equal(app.lifecycle.at(-1), 'exit');
});

test('a missing or failed close handler never wedges the system window', async () => {
  for (const fault of ['send', 'error', 'notImplemented', 'timeout', 'success']) {
    const app = windowHost('2in1', { fault });
    const pending = [...app.closing][0]();
    if (fault === 'timeout') [...app.timers][0]();
    else if (fault !== 'send') app.sent[0][2][fault](false);
    assert.equal(await pending, false);
    if (fault !== 'send') assert.equal(await app.background(app.sent[0][1]), 'background');
    assert.equal(await app.confirm(1), false);
    assert.equal(app.timers.size, 0);
  }
});

test('a tablet validates the pending close even if its desktop input never changes', async () => {
  const app = windowHost('tablet', { free: true });
  for (const id of [undefined, null, 1]) assert.equal(await app.confirm(id), false);
  const pending = [...app.closing][0]();
  assert.equal(await app.confirm(1), true);
  for (const id of [undefined, null, '1', 2]) assert.equal(await app.confirm(id), false);
  app.toggle(false);
  assert.equal(await pending, true);
  assert.equal(app.desktop(), true);
  assert.equal(await app.confirm(1), false);
  app.toggle(true);
  const fresh = [...app.closing][0]();
  assert.equal(await app.confirm(2), true);
  app.replaceWindow();
  assert.equal(await app.confirm(2), false);
  app.resume(true);
  assert.equal(await fresh, false);
  assert.equal(app.timers.size, 0);
});

test('an exit after asynchronous cleanup can only finish its own title-bar close', async () => {
  const app = windowHost('tablet', { free: true });
  const original = [...app.closing][0]();
  assert.equal(await app.confirm(1), true);
  app.toggle(false);
  assert.equal(await original, true);
  await app.finish(1);
  app.toggle(true);
  const pending = [...app.closing][0]();
  for (const id of [undefined, null, '2', 1]) {
    await app.finish(id);
    assert.equal(await app.confirm(2), true);
  }
  await app.finish(2);
  assert.equal(await pending, false);
  assert.equal(app.timers.size, 0);
  assert.ok(!app.lifecycle.includes('exit'));
});

test('late replies cannot carry a close over to another window, mode or engine', async () => {
  for (const change of ['window', 'mode', 'engine', 'stage']) {
    const app = windowHost('tablet', { free: true });
    const old = app.closing;
    const [close] = old;
    const pending = close();
    if (change === 'window') { app.replaceWindow(); app.resume(true); }
    if (change === 'mode') { app.toggle(false); app.toggle(true); }
    if (change === 'engine') { app.configure(app.replacement()); app.cleanup(); app.desktop(); app.observeClose(); }
    if (change === 'stage') { app.destroy(); app.create(); }
    assert.equal(old.has(close), false);
    assert.equal(await pending, change === 'mode');
    assert.equal(await close(), false);
    const fresh = [...app.closing][0]();
    app.sent[0][2].success(false);
    assert.equal(await app.confirm(app.sent[0][1]), false);
    assert.equal(await app.confirm(app.sent.at(-1)[1]), true);
    assert.equal(await app.background(app.sent[0][1]), 'background');
    assert.equal(await app.background(app.sent.at(-1)[1]), null);
    assert.equal(app.lifecycle.filter(step => step === 'minimize').length, 1);
    app.sent.at(-1)[2].success(true);
    assert.equal(await fresh, true);
    assert.equal(app.timers.size, 0);
  }
});

function documents({ source = new Uint8Array(), size = source.length, local = true,
  regular = true, select, save, fault, imageOnly = false } = {}) {
  const uri = 'file://docs/fixture.yaml';
  const events = [];
  const written = [];
  const chunks = [];
  let position = 0;
  class DocumentViewPicker {
    select(options) {
      assert.deepEqual([options.maxSelectNumber, options.selectMode], [1, 'file']);
      assert.deepEqual(options.fileSuffixFilters, imageOnly ? ['.png,.jpg,.jpeg,.webp,.bmp,.gif'] : undefined);
      events.push('select');
      return select ? select() : [uri];
    }
    save(options) {
      assert.deepEqual(options.newFileNames, ['fixture.yaml']);
      events.push('save');
      return save ? save() : [uri];
    }
  }
  const picker = {
    DocumentViewPicker, DocumentSelectOptions: class {}, DocumentSaveOptions: class {},
    DocumentSelectMode: { FILE: 'file' },
  };
  const fileUri = { FileUri: class {
    name = 'fixture.yaml';
    isRemoteUri() { return !local; }
  } };
  const file = { fd: 19 };
  const fileIo = {
    OpenMode: { READ_ONLY: 0, WRITE_ONLY: 1, NOFOLLOW: 2, NONBLOCK: 4 },
    open(path, flags) {
      assert.equal(path, uri);
      events.push(`open:${flags}`);
      return file;
    },
    stat(fd) {
      assert.equal(fd, file.fd);
      return { size, isFile: () => regular };
    },
    read(fd, buffer) {
      assert.equal(fd, file.fd);
      chunks.push(buffer.byteLength);
      const part = source.subarray(position, position + Math.min(97003, buffer.byteLength));
      new Uint8Array(buffer).set(part);
      position += part.length;
      return part.length;
    },
    write(fd, buffer) {
      assert.equal(fd, file.fd);
      chunks.push(buffer.byteLength);
      if (fault === 'write') return 0;
      const part = Buffer.from(buffer).subarray(0, 113023);
      written.push(part);
      return part.length;
    },
    fsync(fd) {
      assert.equal(fd, file.fd);
      events.push('sync');
      if (fault === 'sync') throw new Error('sync failed');
    },
    close(handle) {
      assert.equal(handle, file);
      events.push('close');
    },
  };
  const out = {};
  loadDocuments(out, id => id === '@kit.CoreFileKit' ? { fileIo, picker, fileUri } : {});
  const docs = new out.Documents({});
  const call = (method, args = {}) => new Promise(resolve => {
    docs.onMethodCall({ method, argument: key => args[key] }, {
      success: value => resolve({ value }), error: code => resolve({ code }),
      notImplemented: () => resolve({ code: 'unsupported' }),
    });
  });
  return { call, events, written, chunks, uri, image: () => out.Documents.pick({}, true) };
}

test('document picker handles short reads and writes without dropping or duplicating bytes', async () => {
  const source = Uint8Array.from({ length: 600013 }, (_, i) => i % 251);
  const reader = documents({ source });
  const { value } = await reader.call('open');
  assert.equal(value.get('name'), 'fixture.yaml');
  assert.deepEqual(value.get('bytes'), source);
  assert.deepEqual(reader.events, ['select', 'open:6', 'close']);
  assert.equal(reader.chunks.at(-1), 1);
  const writer = documents();
  const result = await writer.call('save', { name: value.get('name'), bytes: value.get('bytes') });
  assert.deepEqual(result, { value: writer.uri });
  assert.deepEqual(writer.events, ['save', 'open:7', 'sync', 'close']);
  assert.deepEqual(Buffer.concat(writer.written), Buffer.from(source));
  for (const { chunks } of [reader, writer]) assert.equal(Math.max(...chunks), 256 * 1024);
});

test('QR document picker restricts extensions, omits the name and enforces the same read guards', async () => {
  const source = new Uint8Array([1, 2, 3]);
  const docs = documents({ source, imageOnly: true });
  assert.deepEqual(await docs.image(), new Map([['bytes', source]]));
  assert.deepEqual(docs.events, ['select', 'open:6', 'close']);
  assert.equal(await documents({ imageOnly: true, select: () => [] }).image(), null);
  for (const bad of [{ local: false }, { size: 32 * 1024 * 1024 + 1 }, { regular: false }]) {
    await assert.rejects(documents({ ...bad, imageOnly: true }).image(), /open/);
  }
});

test('picker cancellation releases the single request slot, without opening a file', async () => {
  const waiting = Promise.withResolvers();
  const docs = documents({ select: () => waiting.promise, save: () => [] });
  const args = { name: 'fixture.yaml', bytes: new Uint8Array() };
  const first = docs.call('open');
  assert.deepEqual(await docs.call('save', args), { code: 'busy' });
  waiting.resolve([]);
  assert.deepEqual(await first, { value: null });
  assert.deepEqual(await docs.call('save', args), { value: null });
  assert.deepEqual(await docs.call('other'), { code: 'unsupported' });
  assert.deepEqual(docs.events, ['select', 'save']);
});

test('invalid selections, file changes and oversize inputs fail without leaking a descriptor', async () => {
  for (const options of [{ local: false }, { select: () => ['one', 'two'] }]) {
    const docs = documents(options);
    assert.deepEqual(await docs.call('open'), { code: 'document' });
    assert.deepEqual(docs.events, ['select']);
  }
  for (const options of [{ size: 32 * 1024 * 1024 + 1 }, { regular: false }, { size: 1 },
    { size: 0, source: new Uint8Array([1]) }]) {
    const docs = documents(options);
    assert.deepEqual(await docs.call('open'), { code: 'document' });
    assert.deepEqual(docs.events, ['select', 'open:6', 'close']);
  }
});

test('save refuses unsafe names and nonempty destinations, closes on write or flush failure', async () => {
  const args = { name: 'fixture.yaml', bytes: new Uint8Array([9]) };
  const docs = documents({ size: 2 });
  for (const name of ['..', 'bad/name', 'bad\\name', 'bad\0name']) {
    assert.deepEqual(await docs.call('save', { ...args, name }), { code: 'document' });
  }
  assert.deepEqual(docs.events, []);
  assert.deepEqual(await docs.call('save', args), { code: 'document' });
  assert.deepEqual(docs.written, []);
  assert.deepEqual(docs.events, ['save', 'open:7', 'close']);
  for (const fault of ['write', 'sync']) {
    const destination = documents({ fault });
    assert.deepEqual(await destination.call('save', args), { code: 'document' });
    assert.equal(destination.events.at(-1), 'close');
    assert.equal(destination.events.includes('sync'), fault === 'sync');
  }
});
