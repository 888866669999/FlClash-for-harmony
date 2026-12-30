import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { adapt } from '../flutter/project.mjs';
import { compile } from './ets.mjs';

const loadDocuments = compile(new URL('../flutter/Documents.ets', import.meta.url));

test('only ordinary profile exports adapt the upstream document suggestion', () => {
  const source = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  const path = 'lib/models/profile.dart';
  const original = source(path);
  const projected = dart => adapt(path, dart, { ordinary: true });
  const getter = '  String get exportFileName {';
  assert.equal(adapt(path, original), original);
  assert.equal(projected(original), original.replace("import 'package:fl_clash/common/common.dart';", match =>
    match + "\nimport 'package:fl_clash/common/ohos_picker.dart' show harmonyProfileExportName;")
    .replace(getter, '  String get exportFileName => harmonyProfileExportName(_exportSuggestion);\n\n  String get _exportSuggestion {'));
  assert.match(source('lib/views/profiles/profiles.dart'),
    /await picker\.saveFile\(\s*profile\.exportFileName,\s*mFile\.readAsBytesSync\(\),\s*\)/);
  for (const drift of [original.replace(getter, ''), original + getter, projected(original)]) {
    assert.throws(() => projected(drift), /expected 1 occurrences/);
  }
});

function documents({ source = Uint8Array.of(7, 11, 13), size = source.length, fail, cancel, cancelSave } = {}) {
  const events = [];
  let failure = fail;
  let selections = 0;
  let saves = 0;
  let offset = 0;
  const file = { fd: 19 };
  function check(operation) {
    if (failure !== operation) return;
    failure = undefined;
    throw new Error(operation);
  }
  class DocumentViewPicker {
    select() {
      events.push('select');
      check('select');
      selections++;
      return cancel && selections === 1 ? [] : ['file://docs/fixture.yaml'];
    }
    save() {
      events.push('save');
      check('save');
      saves++;
      return cancelSave && saves === 1 ? [] : ['file://docs/fixture.yaml'];
    }
  }
  const fileUri = { FileUri: class {
    name = 'fixture.yaml';
    isRemoteUri() { return false; }
  } };
  const fileIo = {
    OpenMode: { READ_ONLY: 0, WRITE_ONLY: 1, NOFOLLOW: 2, NONBLOCK: 4 },
    open(_uri, flags) {
      events.push('open:' + flags);
      check(flags === 6 ? 'open-read' : 'open-write');
      offset = 0;
      return file;
    },
    stat() {
      events.push('stat');
      check('stat');
      return { size, isFile: () => true };
    },
    read(_fd, buffer) {
      events.push('read');
      check('read');
      const count = Math.min(buffer.byteLength, source.length - offset);
      new Uint8Array(buffer).set(source.subarray(offset, offset + count));
      offset += count;
      return count;
    },
    write(_fd, buffer) {
      events.push('write');
      check('write');
      return buffer.byteLength;
    },
    fsync() {
      events.push('fsync');
      check('fsync');
    },
    close() {
      events.push('close');
      check('close');
    },
  };
  const out = {};
  loadDocuments(out, id => id === '@kit.CoreFileKit' ? {
    fileIo,
    fileUri,
    picker: {
      DocumentViewPicker,
      DocumentSelectOptions: class {},
      DocumentSaveOptions: class {},
      DocumentSelectMode: { FILE: 'file' },
    },
  } : {});
  const handler = new out.Documents({});
  const call = (method, args = {}) => new Promise(resolve => {
    handler.onMethodCall({ method, argument: key => args[key] }, {
      success: value => resolve({ value }),
      error: code => resolve({ code }),
      notImplemented: () => resolve({ code: 'unsupported' }),
    });
  });
  return { call, events };
}

test('picker cancellation returns null and permits a later selection', async () => {
  const docs = documents({ cancel: true });
  assert.deepEqual(await docs.call('open'), { value: null });
  const { value } = await docs.call('open');
  assert.deepEqual(value.get('bytes'), Uint8Array.of(7, 11, 13));
  assert.deepEqual(docs.events, ['select', 'select', 'open:6', 'stat', 'read', 'read', 'close']);
});

test('picker errors release the request slot for a subsequent selection', async () => {
  const docs = documents({ fail: 'select' });
  assert.deepEqual(await docs.call('open'), { code: 'document' });
  const { value } = await docs.call('open');
  assert.deepEqual(value.get('bytes'), Uint8Array.of(7, 11, 13));
  assert.deepEqual(docs.events, ['select', 'select', 'open:6', 'stat', 'read', 'read', 'close']);
});

test('failed document reads close their descriptor and permit a later selection', async () => {
  for (const fail of ['open-read', 'stat', 'read', 'close']) {
    const docs = documents({ fail });
    assert.deepEqual(await docs.call('open'), { code: 'document' });
    const retry = await docs.call('open');
    assert.ok(retry.value instanceof Map, fail + ': ' + JSON.stringify(retry));
    assert.deepEqual(retry.value.get('bytes'), Uint8Array.of(7, 11, 13));
    assert.equal(docs.events.filter(event => event === 'close').length, fail === 'open-read' ? 1 : 2);
  }
});

test('raw YAML and backup paths fail before opening the save picker', async () => {
  const docs = documents({ size: 0 });
  const bytes = Uint8Array.of(7);
  for (const name of ['a/b.yaml', 'a\\b.YmL', 'a\0b.yaml', '../backup.zip']) {
    assert.deepEqual(await docs.call('save', { name, bytes }), { code: 'document' });
  }
  assert.deepEqual(docs.events, []);
});

test('failed exports close their descriptor and permit another export', async () => {
  for (const fail of ['open-write', 'write', 'fsync', 'close']) {
    const docs = documents({ source: new Uint8Array(), size: 0, fail });
    const args = { name: 'fixture.yaml', bytes: Uint8Array.of(7, 11, 13) };
    assert.deepEqual(await docs.call('save', args), { code: 'document' });
    assert.deepEqual(await docs.call('save', args), { value: 'file://docs/fixture.yaml' });
    assert.equal(docs.events.filter(event => event === 'save').length, 2);
    assert.equal(docs.events.filter(event => event === 'close').length, fail === 'open-write' ? 1 : 2);
  }
});

test('save picker errors release the request slot for a later export', async () => {
  const docs = documents({ source: new Uint8Array(), size: 0, fail: 'save' });
  const args = { name: 'fixture.yaml', bytes: Uint8Array.of(7) };
  assert.deepEqual(await docs.call('save', args), { code: 'document' });
  assert.deepEqual(await docs.call('save', args), { value: 'file://docs/fixture.yaml' });
  assert.deepEqual(docs.events, ['save', 'save', 'open:7', 'stat', 'write', 'fsync', 'close']);
});

test('export cancellation returns null and permits a later document selection', async () => {
  const docs = documents({ source: new Uint8Array(), size: 0, cancelSave: true });
  assert.deepEqual(await docs.call('save', { name: 'fixture.yaml', bytes: new Uint8Array() }), {
    value: null,
  });
  const { value } = await docs.call('open');
  assert.deepEqual(value.get('bytes'), new Uint8Array());
  assert.deepEqual(docs.events, ['save', 'select', 'open:6', 'stat', 'read', 'close']);
});
