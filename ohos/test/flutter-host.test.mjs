import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compile } from './ets.mjs';

const loadEntry = compile(new URL('../flutter/EntryAbility.ets', import.meta.url));
const loadDocuments = compile(new URL('../flutter/Documents.ets', import.meta.url));

function host(deviceType, { free = false, fault } = {}) {
  const sent = [];
  const channels = new Map();
  const lifecycle = [];
  let subscriptions = 0;
  let queries = 0;
  class FlutterAbility {
    onWindowStageCreate() { lifecycle.push('create'); }
    onWindowStageWillDestroy() { lifecycle.push('destroy'); }
    onForeground() { lifecycle.push('foreground'); }
    configureFlutterEngine() { lifecycle.push('configure'); }
    cleanUpFlutterEngine() { lifecycle.push('cleanup'); }
  }
  class MethodChannel {
    constructor(messenger, name) { channels.set(name, this); }
    setMethodCallHandler(handler) { this.handler = handler; }
    invokeMethod(...args) { sent.push(args); }
  }
  const deviceInfo = { deviceType, DeviceTypes: { TYPE_2IN1: '2in1' }, sdkApiVersion: 26 };
  const out = {};
  loadEntry(out, id => ({
    '@kit.BasicServicesKit': { deviceInfo },
    '@kit.PerformanceAnalysisKit': { hilog: { info() {}, warn() {} } },
    '@ohos/flutter_ohos': { FlutterAbility, MethodChannel },
    './Documents': { Documents: class {} },
  })[id]);
  const app = new out.default();
  const engine = { getDartExecutor: () => ({ getBinaryMessenger: () => ({}) }) };
  class MainWindow {
    listener = new Set();
    constructor(mode) { this.free = mode; }
    isInFreeWindowMode() {
      queries++;
      if (fault === 'query') throw new Error('no query');
      return this.free;
    }
    on(name, callback) {
      subscriptions++;
      if (fault === 'listen') throw new Error('no listener');
      assert.equal(name, 'freeWindowModeChange');
      this.listener.add(callback);
    }
    off(name, callback) {
      if (fault === 'off') throw new Error('closed');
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
    sent, lifecycle, channels,
  };
}

for (const type of ['phone', 'tablet', '2in1']) {
  for (const free of [false, true]) {
    test(`${type} free=${free} selects desktop independently of window size`, () => {
      const app = host(type, { free });
      app.create();
      app.configure();
      assert.equal(app.listener.size, 1);
      assert.equal(app.desktop(), type === '2in1' || free);
      assert.deepEqual(app.sent, []);
      for (const mode of [free, !free, !free, free]) app.toggle(mode);
      assert.deepEqual(app.sent, type === '2in1' ? [] : [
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
    assert.equal(app.desktop(), type === '2in1');
    app.resume(true);
    app.resume(true);
    app.resume(false, 'window');
    assert.equal(app.desktop(), true);
    app.resume(false, 'query');
    assert.equal(app.desktop(), true);
    app.resume(false);
    assert.equal(app.desktop(), type === '2in1');
    assert.equal(app.subscriptions, 1);
    assert.deepEqual(app.sent, type === '2in1' ? [] : [
      ['desktopLayoutChanged', true], ['desktopLayoutChanged', false],
    ]);
    assert.equal(app.lifecycle.filter(event => event === 'foreground').length, 5);
  }
});

test('foreground retries a transient stage or listener failure, then resumes live delivery', () => {
  for (const fault of ['window', 'listen', 'query']) {
    const app = host('tablet', { fault });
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
  const app = host('tablet');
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

test('an unreadable replacement window does not inherit free mode from the previous one', () => {
  for (const fault of [undefined, 'listen']) {
    const app = host('tablet', { free: true, fault });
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
    assert.equal(app.desktop(), type === '2in1');
    assert.deepEqual(app.sent, type === '2in1' ? [] : [['desktopLayoutChanged', false]]);
    app.cleanup();
    app.configure(app.replacement());
    assert.equal(app.desktop(), type === '2in1');
  }
});

test('destroy after engine cleanup clears free mode before the next engine subscribes', () => {
  const app = host('tablet', { free: true });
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
  const app = host('tablet', { fault: 'listen' });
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
  const app = host('tablet', { free: true });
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
  const app = host('tablet');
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

test('a queued callback from a closed stage cannot change a recreated tablet window', () => {
  const app = host('tablet');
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
  const app = host('tablet', { fault: 'off' });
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
  const app = host('tablet', { free: true });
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

test('window failure preserves PC identity and keeps the Flutter lifecycle intact', () => {
  for (const fault of ['window', 'listen', 'query']) {
    for (const type of ['2in1', 'tablet']) {
      const app = host(type, { free: true, fault });
      app.create();
      app.configure();
      assert.equal(app.desktop(), type === '2in1' || fault === 'listen');
      if (fault === 'query') {
        app.toggle(true);
        assert.equal(app.desktop(), true);
      }
      app.destroy();
      assert.deepEqual(app.lifecycle, ['create', 'configure', 'destroy']);
    }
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
