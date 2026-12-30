import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { checkOwnerClient, controller, coreWatch, ownerControllerEdits, ownerWatchEdits } from '../flutter/owner-projection.mjs';
import { adapt } from '../flutter/project.mjs';

const read = file => readFileSync(new URL('../../' + file, import.meta.url), 'utf8').replaceAll('\r\n', '\n');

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
