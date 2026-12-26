import assert from 'node:assert/strict';
import test from 'node:test';
import { compile } from './ets.mjs';

const MAX_BYTES = 2 * 1024 * 1024;
const URI = 'datashare://private/secret/config.yaml';
const context = { filesDir: '/private/files' };
const load = compile('profile/ProfileImport');

function setup(config = {}) {
  const calls = [];
  const fsCalls = [];
  const required = [];
  const source = config.source ?? Uint8Array.from([0x61, 0x3a, 0x20, 0x31]);
  const file = { fd: 27 };
  let offset = 0;
  let selectedOptions;
  let receivedContext;

  class DocumentSelectOptions {}

  class DocumentViewPicker {
    constructor(actual) {
      receivedContext = actual;
    }

    async select(options) {
      selectedOptions = options;
      if ('pickerError' in config) {
        throw config.pickerError;
      }
      return config.selection ?? [URI];
    }
  }

  class FileUri {
    constructor(uri) {
      calls.push(['uri', uri]);
      this.uri = uri;
      if ('uriError' in config) {
        throw config.uriError;
      }
    }

    get name() {
      calls.push(['name']);
      if ('nameError' in config) {
        throw config.nameError;
      }
      if ('name' in config) {
        return config.name;
      }
      return decodeURIComponent(this.uri.slice(this.uri.lastIndexOf('/') + 1));
    }

    isRemoteUri() {
      calls.push(['remote']);
      if ('remoteError' in config) {
        throw config.remoteError;
      }
      return config.remote === true;
    }
  }

  const fileIo = {
    OpenMode: { READ_ONLY: 0 },
    async open(path, mode) {
      fsCalls.push(['open', path, mode]);
      if ('openError' in config) {
        throw config.openError;
      }
      return file;
    },
    async stat(fd) {
      fsCalls.push(['stat', fd]);
      if ('statError' in config) {
        throw config.statError;
      }
      return {
        size: config.statSize ?? source.byteLength,
        isFile: () => config.regular !== false,
      };
    },
    async read(fd, buffer, readOptions) {
      assert(buffer instanceof ArrayBuffer);
      assert(Number.isInteger(readOptions.length));
      assert(readOptions.length > 0 && readOptions.length <= buffer.byteLength);
      fsCalls.push(['read', fd, readOptions.length]);
      if ('readError' in config) {
        throw config.readError;
      }
      if ('readCount' in config) {
        return config.readCount;
      }
      const bounded = Math.min(readOptions.length, config.maxRead ?? readOptions.length);
      const count = Math.min(source.byteLength - offset, bounded);
      if (count > 0) {
        new Uint8Array(buffer).set(source.subarray(offset, offset + count));
        offset += count;
      }
      return count;
    },
    async close(handle) {
      fsCalls.push(['close', handle]);
      if ('closeError' in config) {
        throw config.closeError;
      }
    },
  };

  class BrokerPicker extends DocumentViewPicker {}

  const modules = {
    '@kit.AbilityKit': { common: {} },
    '@kit.CoreFileKit': {
      fileIo,
      fileUri: { FileUri },
      picker: {
        DocumentSelectOptions,
        DocumentSelectMode: { FILE: 0 },
        DocumentViewPicker: BrokerPicker,
      },
    },
  };
  const out = {};
  load(out, key => {
    required.push(key);
    if (!(key in modules)) {
      throw new Error(`Unknown import ${key}`);
    }
    return modules[key];
  });
  return {
    required,
    run: () => out.pickProfile(context),
    fsCalls,
    calls,
    file,
    get selectedOptions() { return selectedOptions; },
    get receivedContext() { return receivedContext; },
    get consumed() { return offset; },
  };
}

async function expectFixed(promise, message, original) {
  await assert.rejects(promise, error => {
    assert(error instanceof Error);
    assert.equal(error.message, message);
    assert.equal(error.cause, undefined);
    assert(!String(error.stack).includes(URI));
    if (original !== undefined) {
      assert.notEqual(error, original);
    }
    return true;
  });
}

test('selects one YAML and assembles bytes across short asynchronous reads', async () => {
  const source = Uint8Array.from([1, 2, 3, 4, 5, 6, 7]);
  const x = setup({ source, name: 'Config.YAML', maxRead: 2 });
  const result = await x.run();
  assert(result instanceof ArrayBuffer);
  assert.deepEqual(new Uint8Array(result), source);
  assert.equal(x.receivedContext, context);
  assert.equal(x.selectedOptions.maxSelectNumber, 1);
  assert.equal(x.selectedOptions.selectMode, 0);
  assert.deepEqual(x.selectedOptions.fileSuffixFilters, ['YAML|.yaml,.yml']);
  assert.deepEqual(x.fsCalls, [
    ['open', URI, 0],
    ['stat', 27],
    ['read', 27, 65536],
    ['read', 27, 65536],
    ['read', 27, 65536],
    ['read', 27, 65536],
    ['read', 27, 65536],
    ['close', x.file],
  ]);
  assert(x.required.every(key => key === '@kit.AbilityKit' || key === '@kit.CoreFileKit'));
});

test('returns undefined only for an empty picker selection', async () => {
  const x = setup({ selection: [] });
  assert.equal(await x.run(), undefined);
  assert.deepEqual(x.fsCalls, []);
  assert.equal(x.selectedOptions.maxSelectNumber, 1);
});

test('treats picker rejection as a fixed file error rather than cancellation', async () => {
  const original = Object.assign(new Error(URI), { code: 13900042 });
  const x = setup({ pickerError: original });
  await expectFixed(x.run(), 'file', original);
  assert.deepEqual(x.fsCalls, []);
  assert.equal(x.calls.some(call => call[0] === 'uri'), false);
});

test('requires one selection and checks yaml or yml suffixes without case sensitivity', async () => {
  const multiple = setup({ selection: [URI, 'datashare://private/secret/other.yaml'] });
  await expectFixed(multiple.run(), 'file');
  assert.deepEqual(multiple.fsCalls, []);

  for (const name of ['config.yaml', 'config.yml', 'CONFIG.YML']) {
    const accepted = setup({ name });
    assert((await accepted.run()) instanceof ArrayBuffer);
  }
  for (const name of ['config.json', 'config.yaml.txt', 'yaml', '']) {
    const rejected = setup({ name });
    await expectFixed(rejected.run(), 'file');
    assert.deepEqual(rejected.fsCalls, []);
  }
});

test('rejects recognizable remote URIs and fixed-maps URI inspection failures', async () => {
  const remote = setup({ remote: true, nameError: new Error(URI) });
  await expectFixed(remote.run(), 'file');
  assert.deepEqual(remote.fsCalls, []);
  assert.equal(remote.calls.some(call => call[0] === 'name'), false);

  const original = new Error(URI);
  for (const key of ['uriError', 'nameError', 'remoteError']) {
    const x = setup({ [key]: original });
    await expectFixed(x.run(), 'file', original);
    assert.deepEqual(x.fsCalls, []);
  }
});

test('accepts an empty regular file and closes its descriptor', async () => {
  const x = setup({ source: new Uint8Array(0), statSize: 99 });
  const result = await x.run();
  assert(result instanceof ArrayBuffer);
  assert.equal(result.byteLength, 0);
  assert.deepEqual(x.fsCalls.map(call => call[0]), ['open', 'stat', 'read', 'close']);
});

test('uses actual reads rather than stat size for both shrink and growth cases', async () => {
  const shrunk = Uint8Array.from([9, 8, 7]);
  const small = setup({ source: shrunk, statSize: MAX_BYTES + 100 });
  const result = await small.run();
  assert.deepEqual(new Uint8Array(result), shrunk);

  const grown = new Uint8Array(MAX_BYTES + 1);
  grown[MAX_BYTES] = 0x7f;
  const large = setup({ source: grown, statSize: 2 });
  await expectFixed(large.run(), 'size');
  assert.equal(large.consumed, MAX_BYTES + 1);
  assert.equal(large.fsCalls.at(-2).at(-1), 1);
  assert.equal(large.fsCalls.at(-1)[0], 'close');
});

test('accepts exactly 2 MiB and rejects one byte more before copying it', async () => {
  const exact = new Uint8Array(MAX_BYTES);
  exact[0] = 0x11;
  exact[MAX_BYTES - 1] = 0x22;
  const accepted = setup({ source: exact });
  const result = await accepted.run();
  assert.equal(result.byteLength, MAX_BYTES);
  assert.equal(new Uint8Array(result)[0], 0x11);
  assert.equal(new Uint8Array(result)[MAX_BYTES - 1], 0x22);
  assert.equal(accepted.fsCalls.filter(call => call[0] === 'close').length, 1);

  const tooLarge = new Uint8Array(MAX_BYTES + 1);
  const rejected = setup({ source: tooLarge });
  await expectFixed(rejected.run(), 'size');
  assert.equal(rejected.fsCalls.filter(call => call[0] === 'close').length, 1);
});

test('rejects non-regular files and invalid read counts as file errors', async () => {
  const nonRegular = setup({ regular: false });
  await expectFixed(nonRegular.run(), 'file');
  assert.deepEqual(nonRegular.fsCalls.map(call => call[0]), ['open', 'stat', 'close']);

  for (const readCount of [-1, 65537, 1.5]) {
    const invalid = setup({ readCount });
    await expectFixed(invalid.run(), 'file');
    assert.equal(invalid.fsCalls.filter(call => call[0] === 'close').length, 1);
  }
});

test('normalizes open, stat, read and close failures without leaking originals', async () => {
  for (const [key, expected, closed] of [
    ['openError', ['open'], false],
    ['statError', ['open', 'stat', 'close'], true],
    ['readError', ['open', 'stat', 'read', 'close'], true],
    ['closeError', ['open', 'stat', 'read', 'read', 'close'], true],
  ]) {
    const original = Object.assign(new Error(`${URI} raw failure`), { code: 13900012 });
    const x = setup({ [key]: original, source: Uint8Array.from([1]) });
    await expectFixed(x.run(), 'file', original);
    assert.deepEqual(x.fsCalls.map(call => call[0]), expected);
    assert.equal(x.fsCalls.some(call => call[0] === 'close'), closed);
  }
});