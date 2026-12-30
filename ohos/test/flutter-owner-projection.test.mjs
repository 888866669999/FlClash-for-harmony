import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  checkOwnerClient, controller, coreWatch, ownerControllerEdits, ownerWatchEdits, projectOwnerClient,
} from '../flutter/owner-projection.mjs';
import { adapt } from '../flutter/project.mjs';

const read = file => readFileSync(new URL('../../' + file, import.meta.url), 'utf8').replaceAll('\r\n', '\n');

test('the client can be staged without the test UI, launcher, extension or owner library', () => {
  const files = new Map(), dependencies = {};
  projectOwnerClient((source, dest) => {
    assert(!source.includes('/test/'));
    files.set(dest, read(source));
  }, (dest, text) => files.set(dest, text), dependencies);
  const entry = 'entry/src/main/ets/entryability/';
  const library = 'libflclash_client.so';
  assert.deepEqual(dependencies, { [library]: 'file:../native/' + library });
  assert.equal(JSON.parse(files.get('native/' + library + '/oh-package.json5')).name, library);
  assert.equal(files.get(entry + 'OwnerConnection.ets'), read('ohos/flutter/vpn/OwnerConnection.ets'));
  assert.equal(files.get(entry + 'OwnerLink.ets'), read('ohos/flutter/vpn/OwnerLink.ets'));
  for (const [dest, source] of files) {
    assert.doesNotMatch(dest, /EntryAbility|OwnerLauncher|extension|CoreOwner/);
    assert.doesNotMatch(source, /ownerLab|OwnerLab|libconcord|libflclash_bridge|@ohos\/flutter_ohos/);
  }
});

test('only owner projections require a remote controller and reject local launch', () => {
  const original = read(controller);
  const owner = adapt(controller, original, { mode: 'owner-lab' });
  assert.equal(adapt(controller, original, { mode: 'vpn-owner' }), owner);
  assert.match(owner, /factory CoreController[.]owner[(]AttachedOwner owner[)]/);
  assert.match(owner, /factory CoreController[(][)] => throw StateError/);
  assert.doesNotMatch(owner, /HarmonyBackend|ohos_backend|installResourceHost/);
  for (const mode of ['', 'tunnel-lab', 'vpn-check']) {
    assert.doesNotMatch(adapt(controller, original, { mode, ordinary: !mode }), /AttachedOwner/);
  }
  for (const [anchor] of ownerControllerEdits) {
    for (const changed of [original.replace(anchor, ''), original + anchor, owner]) {
      assert.throws(() => adapt(controller, changed, { mode: 'owner-lab' }), /expected 1 occurrences/);
    }
  }
});

test('only the two owner projections extend the upstream watch', () => {
  const original = read(coreWatch);
  const owner = adapt(coreWatch, original, { mode: 'owner-lab' });
  assert.notEqual(owner, original);
  assert.equal(adapt(coreWatch, original, { mode: 'vpn-owner' }), owner);
  for (const mode of ['', 'tunnel-lab', 'vpn-check']) {
    assert.equal(adapt(coreWatch, original, { mode, ordinary: !mode }), original);
  }
  for (const [anchor] of ownerWatchEdits) {
    for (const changed of [original.replace(anchor, ''), original + anchor, owner]) {
      assert.throws(() => adapt(coreWatch, changed, { mode: 'owner-lab' }), /expected 1 occurrences/);
    }
  }
});

test('review credit, timeout and pending cleanup when the upstream client changes', () => {
  const original = read('lib/core/api/core_client.dart');
  checkOwnerClient(original);
  for (const detail of ['const _initialCredit = 4;', '_abandon(id, TimeoutException(',
    '_pending.remove(id)', "_notify('\\$/cancel', {'id': id});", 'pending.completer.completeError(error);']) {
    assert.throws(() => checkOwnerClient(original.replaceAll(detail, 'changed')), /Review owner watch/);
  }
});
