import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { compile } from './ets.mjs';

const sourceUrl = new URL('../flutter/ProfileQr.ets', import.meta.url);
const load = compile(sourceUrl);
const QR_CODE = 11;
const CANCELED = 1000500002;
const GENERIC_ERROR = { code: 'qr', message: 'Could not read a QR code', details: null };
const BUSY_ERROR = { code: 'busy', message: 'QR scanner is busy', details: null };

function harness(config = {}) {
  const context = {};
  const events = [];
  const selects = [];
  const decodes = [];
  const scans = [];
  const handlers = {
    select: config.select ?? (() => Promise.resolve({ photoUris: [] })),
    decode: config.decode ?? (() => Promise.resolve([])),
    scan: config.scan ?? (() => Promise.resolve({ scanType: QR_CODE, originalValue: '' })),
  };
  class PhotoSelectOptions {}
  class PhotoViewPicker {
    select(options) {
      selects.push(options);
      events.push('select');
      return handlers.select(options);
    }
  }
  const photoAccessHelper = {
    PhotoSelectOptions,
    PhotoViewPicker,
    PhotoViewMIMETypes: { IMAGE_TYPE: 'image/*' },
  };
  const scanCore = {
    ScanType: { QR_CODE },
    ScanErrorCode: { SCAN_SERVICE_CANCELED: CANCELED },
    isDefaultScanSupported() {
      events.push('support');
      if (config.supportFault) throw config.supportFault;
      return config.supported ?? true;
    },
  };
  const scanBarcode = {
    startScanForResult(scanContext, options) {
      scans.push({ context: scanContext, options });
      events.push('scan');
      return handlers.scan(scanContext, options);
    },
  };
  const detectBarcode = {
    decode(image, options) {
      decodes.push({ image, options });
      events.push('decode');
      return handlers.decode(image, options);
    },
  };
  const out = {};
  load(out, id => ({
    './Documents': {
      Documents: {
        async pick(requestContext, imageOnly) {
          assert.equal(requestContext, context);
          assert.equal(imageOnly, true);
          events.push('document');
          return config.file?.() ?? null;
        },
        async readSelected(uri) {
          events.push('read');
          return config.read(uri);
        },
      },
    },
    '@kit.AbilityKit': { common: {} },
    '@kit.BasicServicesKit': { BusinessError: Error },
    '@kit.MediaLibraryKit': { photoAccessHelper },
    '@kit.ScanKit': { detectBarcode, scanBarcode, scanCore },
    '@ohos/flutter_ohos': { MethodCall: class {}, MethodCallHandler: class {}, MethodResult: class {} },
  })[id], name => {
    if (name === 'SystemCapability.Multimedia.Scan.Core') return config.core ?? true;
    if (name === 'SystemCapability.FileManagement.PhotoAccessHelper.Core') return config.gallery ?? true;
    assert.equal(name, 'SystemCapability.Multimedia.Scan.ScanBarcode');
    return config.capable ?? true;
  });
  const qr = new out.ProfileQr(context);
  function call(method, args) {
    return new Promise(resolve => {
      let settled = false;
      const finish = value => {
        assert.equal(settled, false);
        settled = true;
        resolve(value);
      };
      qr.onMethodCall({ method, args }, {
        success: value => finish({ value }),
        error: (code, message, details) => finish({ error: { code, message, details } }),
        notImplemented: () => finish({ notImplemented: true }),
      });
    });
  }
  return { context, events, selects, decodes, scans, handlers, call };
}

test('direct gallery selects one image and returns raw decoded QR strings', async () => {
  const h = harness({
    select: () => Promise.resolve({ photoUris: ['file://media/Photo/7'] }),
    decode: () => Promise.resolve([
      { scanType: QR_CODE, originalValue: '  https://example.invalid/profile?x=1&y=2\n' },
      { scanType: QR_CODE, originalValue: '' },
      { scanType: QR_CODE, originalValue: 'WIFI:T:WPA;S:guest;;' },
    ]),
  });
  assert.deepEqual(await h.call('pick', true), {
    value: ['  https://example.invalid/profile?x=1&y=2\n', 'WIFI:T:WPA;S:guest;;'],
  });
  assert.deepEqual(h.events, ['select', 'decode']);
  assert.equal(h.selects.length, 1);
  assert.equal(h.selects[0].MIMEType, 'image/*');
  assert.equal(h.selects[0].maxSelectNumber, 1);
  assert.deepEqual(h.decodes, [{
    image: { uri: 'file://media/Photo/7' },
    options: { scanTypes: [QR_CODE] },
  }]);
  assert.deepEqual(h.scans, []);
});

test('gallery cancellation and empty recognition return null and []', async () => {
  const canceled = harness({ select: () => Promise.resolve({ photoUris: [] }) });
  assert.deepEqual(await canceled.call('pick', true), { value: null });
  assert.deepEqual(canceled.events, ['select']);
  assert.deepEqual(canceled.decodes, []);

  const empty = harness({
    select: () => Promise.resolve({ photoUris: ['file://media/Photo/1'] }),
    decode: () => Promise.resolve([]),
  });
  assert.deepEqual(await empty.call('pick', true), { value: [] });

  const blank = harness({
    select: () => Promise.resolve({ photoUris: ['file://media/Photo/1'] }),
    decode: () => Promise.resolve([{ scanType: QR_CODE, originalValue: '' }]),
  });
  assert.deepEqual(await blank.call('pick', true), { value: [] });
});

test('default scan requests QR only with album support and returns raw content', async () => {
  const h = harness({
    supported: true,
    scan: () => Promise.resolve({ scanType: QR_CODE, originalValue: '  deep-link\n' }),
  });
  assert.deepEqual(await h.call('pick', false), { value: ['  deep-link\n'] });
  assert.deepEqual(h.events, ['support', 'scan']);
  assert.equal(h.scans[0].context, h.context);
  assert.deepEqual(h.scans[0].options, { scanTypes: [QR_CODE], enableAlbum: true });
  assert.deepEqual(h.selects, []);
  assert.deepEqual(h.decodes, []);

  const empty = harness({
    supported: true,
    scan: () => Promise.resolve({ scanType: QR_CODE, originalValue: '' }),
  });
  assert.deepEqual(await empty.call('pick', false), { value: [] });
});

test('default scan cancellation returns null without opening the gallery', async () => {
  const h = harness({
    supported: true,
    scan: () => Promise.reject({ code: CANCELED, message: 'private scan text' }),
  });
  assert.deepEqual(await h.call('pick', false), { value: null });
  assert.deepEqual(h.events, ['support', 'scan']);
  assert.deepEqual(h.selects, []);
  assert.deepEqual(h.decodes, []);
});

test('unsupported default scanning falls back to the gallery', async () => {
  const gallery = {
    select: () => Promise.resolve({ photoUris: ['file://media/Photo/9'] }),
    decode: () => Promise.resolve([{ scanType: QR_CODE, originalValue: 'https://example.invalid/fallback' }]),
  };
  const unsupported = harness({ ...gallery, supported: false });
  assert.deepEqual(await unsupported.call('pick', false), {
    value: ['https://example.invalid/fallback'],
  });
  assert.deepEqual(unsupported.events, ['support', 'select', 'decode']);
  assert.deepEqual(unsupported.scans, []);

  const probeFault = harness({ ...gallery, supportFault: new Error('probe unavailable') });
  assert.deepEqual(await probeFault.call('pick', false), {
    value: ['https://example.invalid/fallback'],
  });
  assert.deepEqual(probeFault.events, ['support', 'select', 'decode']);

  const runtimeUnsupported = harness({
    ...gallery,
    supported: true,
    scan: () => Promise.reject({ code: 801, message: 'private scan capability' }),
  });
  assert.deepEqual(await runtimeUnsupported.call('pick', false), {
    value: ['https://example.invalid/fallback'],
  });
  assert.deepEqual(runtimeUnsupported.events, ['support', 'scan', 'select', 'decode']);
});

test('gallery rejects invalid selections without invoking the decoder', async () => {
  for (const photoUris of [['one', 'two'], [''], [42], undefined]) {
    const h = harness({ select: () => Promise.resolve({ photoUris }) });
    assert.deepEqual(await h.call('pick', true), { error: GENERIC_ERROR });
    assert.deepEqual(h.events, ['select']);
    assert.deepEqual(h.decodes, []);
  }
});

test('scan, picker, and decoder failures are sanitized and release the request slot', async () => {
  const scanFailure = harness({
    supported: true,
    scan: () => Promise.reject({ code: 1000500001, message: 'private-scan-source file:///secret' }),
  });
  const scanError = await scanFailure.call('pick', false);
  assert.deepEqual(scanError, { error: GENERIC_ERROR });
  assert.doesNotMatch(JSON.stringify(scanError), /private-scan-source|secret/);
  scanFailure.handlers.scan = () => Promise.resolve({ scanType: QR_CODE, originalValue: 'next' });
  assert.deepEqual(await scanFailure.call('pick', false), { value: ['next'] });

  const selectFailure = harness({
    select: () => Promise.reject(new Error('private-image-uri')),
  });
  const selectError = await selectFailure.call('pick', true);
  assert.deepEqual(selectError, { error: GENERIC_ERROR });
  assert.doesNotMatch(JSON.stringify(selectError), /private-image-uri/);
  selectFailure.handlers.select = () => Promise.resolve({ photoUris: ['file://media/Photo/2'] });
  selectFailure.handlers.decode = () => Promise.resolve([{ scanType: QR_CODE, originalValue: 'ok' }]);
  assert.deepEqual(await selectFailure.call('pick', true), { value: ['ok'] });

  const decodeFailure = harness({
    select: () => Promise.resolve({ photoUris: ['file://media/Photo/3'] }),
    decode: () => Promise.reject(new Error('private-qr-value')),
  });
  const decodeError = await decodeFailure.call('pick', true);
  assert.deepEqual(decodeError, { error: GENERIC_ERROR });
  assert.doesNotMatch(JSON.stringify(decodeError), /private-qr-value/);
});

test('only pick is implemented and arguments must be booleans', async () => {
  const h = harness({ supported: false });
  assert.deepEqual(await h.call('other', true), { notImplemented: true });
  for (const args of [undefined, null, 0, 1, 'true', {}, []]) {
    assert.deepEqual(await h.call('pick', args), {
      error: { code: 'arguments', message: 'Expected a boolean argument', details: null },
    });
  }
  assert.deepEqual(h.events, []);
  assert.deepEqual(h.selects, []);
  assert.deepEqual(h.scans, []);
});

test('concurrent default scan requests are rejected as busy until settlement', async () => {
  const pending = Promise.withResolvers();
  const h = harness({ supported: true, scan: () => pending.promise });
  const first = h.call('pick', false);
  assert.deepEqual(await h.call('pick', true), { error: BUSY_ERROR });
  assert.deepEqual(h.events, ['support', 'scan']);
  assert.deepEqual(h.selects, []);
  pending.resolve({ scanType: QR_CODE, originalValue: 'done' });
  assert.deepEqual(await first, { value: ['done'] });
  h.handlers.scan = () => Promise.resolve({ scanType: QR_CODE, originalValue: 'again' });
  assert.deepEqual(await h.call('pick', false), { value: ['again'] });
});

test('concurrent gallery requests are exclusive and failures release the slot', async () => {
  const pending = Promise.withResolvers();
  const h = harness({ select: () => pending.promise });
  const first = h.call('pick', true);
  assert.deepEqual(await h.call('pick', true), { error: BUSY_ERROR });
  assert.deepEqual(h.events, ['select']);
  pending.reject(new Error('private-gallery-error'));
  assert.deepEqual(await first, { error: GENERIC_ERROR });
  h.handlers.select = () => Promise.resolve({ photoUris: ['file://media/Photo/1'] });
  h.handlers.decode = () => Promise.resolve([{ scanType: QR_CODE, originalValue: 'ok' }]);
  assert.deepEqual(await h.call('pick', true), { value: ['ok'] });
});

test('module exports only ProfileQr and requests no permissions', () => {
  const source = readFileSync(sourceUrl, 'utf8');
  const exported = [...source.matchAll(
    /^export\s+(?:default\s+)?(?:class|function|const|let|var|interface|type|enum)\s+([A-Za-z0-9_]+)/gm,
  )].map(match => match[1]);
  assert.deepEqual(exported, ['ProfileQr']);
  assert.match(source, /export class ProfileQr implements MethodCallHandler/);
  assert.doesNotMatch(source,
    /abilityAccessCtrl|requestPermissions|ohos\.permission\.(?:CAMERA|READ_IMAGEVIDEO|WRITE_IMAGEVIDEO)/);
});

test('without ScanKit, pass a single image to Dart for offline decoding or cancel', async () => {
  const bytes = new Uint8Array([12, 34]);
  const file = new Map([['name', 'private.jpg'], ['bytes', bytes]]);
  const h = harness({ capable: false, file: () => file });
  for (const desktop of [true, false]) assert.deepEqual(await h.call('pick', desktop), { value: bytes });
  assert.deepEqual(h.events, ['document', 'document']);
  assert.deepEqual(await harness({ capable: false }).call('pick', true), { value: null });
  const failure = harness({ capable: false, file() { throw new Error('private file'); } });
  assert.deepEqual(await failure.call('pick', true), { error: GENERIC_ERROR });
});

test('missing Scan Core or gallery capability uses a single document picker', async () => {
  const bytes = new Uint8Array([1, 2, 3]);
  for (const config of [{ core: false }, { gallery: false }, { select: async () => { throw { code: 801 }; } }]) {
    const h = harness({ ...config, file: () => new Map([['bytes', bytes]]) });
    assert.deepEqual(await h.call('pick', true), { value: bytes });
    assert.deepEqual(h.events, config.select ? ['select', 'document'] : ['document']);
  }
});

test('a missing decoder reuses the selected photo without asking for a second file', async () => {
  const uri = 'file://media/Photo/9';
  const bytes = new Uint8Array([14, 87, 2]);
  for (const missing of [false, true]) {
    const h = harness({
      select: async () => ({ photoUris: [uri] }),
      decode: async () => { throw { code: 801 }; },
      read: selected => {
        assert.equal(selected, uri);
        if (missing) throw new Error('private selection');
        return bytes;
      },
    });
    assert.deepEqual(await h.call('pick', true), missing ? { error: GENERIC_ERROR } : { value: bytes });
    assert.deepEqual(h.events, ['select', 'decode', 'read']);
  }
});

test('ignore non-QR symbologies even if a system response disregards the requested format', async () => {
  const other = { scanType: 99, originalValue: 'https://example.invalid/other' };
  const h = harness({
    select: async () => ({ photoUris: ['file://media/Photo/1'] }),
    decode: async () => [other],
    scan: async () => other,
  });
  for (const desktop of [true, false]) assert.deepEqual(await h.call('pick', desktop), { value: [] });
});
