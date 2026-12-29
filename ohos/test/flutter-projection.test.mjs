import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { adapt, checkFrontend, checkInputs, checkResolution, edits, profileLinkSkill } from '../flutter/project.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const memoryCard = 'lib/views/dashboard/widgets/memory_info.dart';
const responsive = ['lib/common/layout.dart', 'lib/providers/app.dart', 'lib/providers/state/navigation.dart'];
const source = path => readFileSync(join(root, path), 'utf8').replaceAll('\r\n', '\n');

test('the upstream entrypoint and pages are reused except for the local FFI process flag', () => {
  checkInputs();
  for (const path of Object.keys(edits)) {
    if (path !== memoryCard) assert.doesNotMatch(path, /^lib\/(views|pages|widgets|ui|features)\//);
    assert.doesNotMatch(path, /(?:generated\/|\.g\.dart$|\.freezed\.dart$)/);
  }
  const main = adapt('lib/main.dart', source('lib/main.dart'));
  assert.match(main, /registerHarmonyPicker\(\)/);
  assert.match(main, /bootstrap\.init\(/);
  assert.match(adapt('lib/application.dart', source('lib/application.dart')), /bootstrap\.attach\(/);
  assert.match(main, /Application\(/);
});

test('OS checks work on both the CPF host tester and the device runtime', () => {
  const system = adapt('lib/common/system.dart', source('lib/common/system.dart'));
  assert.match(system, /bool get isOhos => Platform\.operatingSystem == 'ohos';/);
  for (const path of Object.keys(edits)) {
    assert.doesNotMatch(adapt(path, source(path)), /Platform\.isOhos\b/);
  }
});

test('only the in-process flag changes in the dashboard so FFI RSS is not counted twice', () => {
  assert.equal(adapt(memoryCard, source(memoryCard)), source(memoryCard).replace(
    'widget.coreInProcess ?? system.isAndroid;', 'widget.coreInProcess ?? (system.isAndroid || system.isOhos);'));
});

test('the lab skips both boot and recurring resource updates', () => {
  const app = adapt('lib/application.dart', source('lib/application.dart'));
  const boot = adapt('lib/bootstrap.dart', source('lib/bootstrap.dart'));
  assert.match(app, /if \(!system\.isOhos\) \{\s*_autoUpdateProfilesTask\(\);\s*_initLink\(\);\s*\}/);
  assert.match(boot, /if \(!system\.isOhos && !_bootDecision.isDegraded\) \{\s*unawaited\(.*\.autoUpdate\(\)/);
});

test('link schemes, channel, parser and confirmation stay aligned with the upstream client', () => {
  const file = 'lib/common/link.dart';
  const dart = source(file);
  const skill = profileLinkSkill();
  const schemes = skill.uris.map(({ scheme }) => "'" + scheme + "'").join(', ');
  assert.ok(source('lib/common/protocol.dart').includes('const protocolSchemes = [' + schemes + '];'));
  assert.ok(skill.uris.every(item => item.host === 'install-config'));
  assert.ok(source('lib/common/constant.dart').includes("const packageName = 'com.follow.clash';"));
  assert.ok(dart.includes("MethodChannel('$packageName/link')"));
  assert.equal(adapt(file, dart), dart.replace('Platform.isAndroid', "(Platform.isAndroid || Platform.operatingSystem == 'ohos')"));
  const app = source('lib/application.dart');
  const ordinary = adapt('lib/application.dart', app, { profileLinks: true });
  assert.match(ordinary, /await bootstrap\.attach\(\);[^]*if \(mounted && ref\.read\(initProvider\)\) _initLink\(\);/);
  assert.equal(ordinary.split('_initLink();').length, 2);
  assert.doesNotMatch(adapt('lib/application.dart', app), /ref\.read\(initProvider\)\) _initLink/);
  assert.equal(ordinary.split('void _initLink()')[1], app.split('void _initLink()')[1]);
});

test('changed or duplicate upstream anchors stop the projection with the file name', () => {
  for (const [path, replacements] of Object.entries(edits)) {
    const original = source(path);
    for (const [anchor] of replacements) {
      for (const broken of [original.replace(anchor, ''), original + anchor]) {
        assert.throws(() => adapt(path, broken), error => error.message.startsWith(`${path}: expected`));
      }
    }
  }
});

test('only the CPF material export and its unused cupertino dependency may change', () => {
  const lock = source('pubspec.lock');
  const resolved = lock.replace(/  cupertino_ui:\n[^]*?version: "1\.1\.7"\n/, '');
  const projected = resolved.replace(/  material_ui:\n[^]*?version: "1\.12\.0"/, `  material_ui:
    dependency: "direct overridden"
    description:
      path: cpf_material
      relative: true
    source: path
    version: "1.12.0+cpf"`);
  checkResolution(projected.replaceAll('\n', '\r\n'));
  const vpnOwner = projected.replace('material_ui:\n    dependency: "direct overridden"', 'material_ui:\n    dependency: "direct main"');
  checkResolution(vpnOwner, true);
  assert.throws(() => checkResolution(vpnOwner), /dependency change/);
  assert.throws(() => checkResolution(projected, true), /dependency change/);
  assert.throws(() => checkResolution(lock), /dependency change/);
  assert.throws(() => checkResolution(projected.replace('cpf_material', 'other')), /dependency change/);
  assert.throws(() => checkResolution(projected.replace('3.9.3', '3.9.4')), /dependency change/);
  assert.throws(() => checkResolution(projected.replace('sha256:', 'different:')), /dependency change/);
});

test('frontend gate detects a changed page and an extra file in a disposable projection', t => {
  const dir = mkdtempSync(join(tmpdir(), 'flutter-ohos-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of ['pages', 'views', 'widgets', 'ui', 'features']) {
    cpSync(join(root, 'lib', name), join(dir, 'lib', name), { recursive: true });
  }
  for (const path of responsive) cpSync(join(root, path), join(dir, path));
  assert.throws(() => checkFrontend(dir), /Frontend differs.*memory_info.dart/);
  writeFileSync(join(dir, memoryCard), adapt(memoryCard, source(memoryCard)) + 'changed');
  assert.throws(() => checkFrontend(dir), /Frontend differs.*memory_info.dart/);
  writeFileSync(join(dir, memoryCard), adapt(memoryCard, source(memoryCard)));
  checkFrontend(dir);
  for (const path of responsive) {
    writeFileSync(join(dir, path), 'changed');
    assert.throws(() => checkFrontend(dir), /Frontend differs/);
    cpSync(join(root, path), join(dir, path));
  }
  writeFileSync(join(dir, 'lib/views/dashboard/dashboard.dart'), 'changed');
  assert.throws(() => checkFrontend(dir), /Frontend differs.*dashboard.dart/);
  writeFileSync(join(dir, 'lib/views/extra.dart'), 'extra');
  assert.throws(() => checkFrontend(dir), /Unexpected file count/);
});

test('developer build cannot enable VPN via startup, restore, tile, or the power button', () => {
  const config = adapt('lib/providers/config.dart', source('lib/providers/config.dart'));
  assert.equal(config.match(/config\.vpnProps\.copyWith\(enable: false\)/g)?.length, 2);
  assert.match(config, /VpnProps\(enable: false\)/);
  assert.match(config, /super\.value = next\.copyWith\(enable: false\)/);
  const setup = adapt('lib/providers/actions/setup.dart', source('lib/providers/actions/setup.dart'));
  assert.match(setup, /autoRun = !system\.isOhos &&/);
  assert.match(setup, /if \(system\.isOhos && running\) \{[^}]*return Future\.value\(false\);/);
});

test('desktop mode selects Prism input, never overrides upstream breakpoints, navigation or OS services', () => {
  const projected = path => adapt(path, source(path));
  assert.match(projected('lib/main.dart'), /await harmonyWindow\.initialize\(\);[^]*await bootstrap\.init\(/);
  for (const path of responsive) {
    assert.ok(!(path in edits));
    assert.equal(projected(path), source(path));
  }
  assert.match(projected('lib/manager/theme_manager.dart'), /desktop: ref.watch\(harmonyDesktopProvider\)/);
  assert.doesNotMatch(projected('lib/common/system.dart'), /harmonyDesktop|harmonyWindow/);
  for (const name of ['scroll_behavior', 'text_selection_controls', 'theme_data', 'tooltip', 'drag_back']) {
    const prism = projected(`plugins/prism_ui/lib/${name}.dart`);
    assert.match(prism, /import 'package:prism_ui\/ohos_input.dart';/);
    assert.match(prism, /TargetPlatform\.ohos (?:=> !?|when )harmonyDesktop\.value/);
  }
});

test('clean keeps the last HAP, cache, other ABI and unrelated files', t => {
  const dir = mkdtempSync(join(tmpdir(), 'flutter-clean-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = join(dir, 'ohos/flutter/project.mjs');
  cpSync(join(root, 'ohos/flutter/project.mjs'), script);
  const output = join(dir, 'build/ohos-flutter');
  mkdirSync(join(output, 'x64/build'), { recursive: true });
  mkdirSync(join(output, 'arm64/build'), { recursive: true });
  mkdirSync(join(output, 'x64/test/common'), { recursive: true });
  const projectedTest = join(output, 'x64/test/common/link_test.dart');
  writeFileSync(projectedTest, 'scratch');
  const keep = ['x64/test/common/unrelated.dart', 'x64/FlClash-Flutter-x86_64-unsigned.hap', 'x64/FlClash-TunnelLab-x86_64-unsigned.hap',
    'x64/FlClash-OwnerLab-x86_64-unsigned.hap',
    'sqlite.zip', 'x64/notes.txt', 'arm64/build/cache'];
  for (const name of keep) writeFileSync(join(output, name), 'safe');
  const clean = abi => spawnSync(process.execPath, [script, 'clean', abi], { encoding: 'utf8' });
  assert.notEqual(clean('../..').status, 0);
  const result = clean('x64');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(join(output, 'x64/build')), false);
  assert.equal(existsSync(projectedTest), false);
  for (const name of keep) assert.equal(readFileSync(join(output, name), 'utf8'), 'safe');
});

test('the tunnel lab requires an isolated x64 projection and a matching host', t => {
  const dir = mkdtempSync(join(tmpdir(), 'flutter-tunnel-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = join(dir, 'ohos/flutter/project.mjs');
  cpSync(join(root, 'ohos/flutter/project.mjs'), script);
  function rejects(args, reason) {
    const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, reason);
  }
  cpSync(join(root, 'ohos/test/vpn/project.mjs'), join(dir, 'ohos/test/vpn/project.mjs'));
  rejects(['project', 'x64', 'vpn-check'], /Expected arm64/);
  rejects(['host', 'arm64', 'vpn-check'], /Mismatched device VPN projection/);
  const device = join(dir, 'build/ohos-flutter/arm64/lib/core');
  mkdirSync(device, { recursive: true });
  writeFileSync(join(device, 'system_check.dart'), 'device');
  rejects(['host', 'arm64'], /Mismatched device VPN projection/);
  rejects(['project', 'x64', 'vpn-owner'], /Expected arm64/);
  rejects(['host', 'arm64', 'vpn-owner'], /Mismatched VPN owner projection/);
  writeFileSync(join(device, '../vpn_owner.dart'), 'vpn-owner');
  rejects(['host', 'arm64', 'vpn-check'], /Mismatched VPN owner projection/);
  rejects(['project', 'arm64', 'owner-lab'], /Expected x64/);
  rejects(['project', 'x64', 'owner-lab', 'tunnel-lab'], /only one projection mode/);
  rejects(['host', 'x64', 'owner-lab'], /Mismatched owner lab projection/);
  rejects(['project', 'arm64', 'tunnel-lab'], /Expected x64/);
  rejects(['project', 'x64', 'tunnel'], /Expected x64/);
  rejects(['host', 'x64', 'tunnel-lab'], /Mismatched tunnel lab projection/);
  const lib = join(dir, 'build/ohos-flutter/x64/lib');
  mkdirSync(lib, { recursive: true });
  writeFileSync(join(lib, 'tunnel_lab.dart'), 'lab');
  rejects(['host', 'x64'], /Mismatched tunnel lab projection/);
  writeFileSync(join(lib, 'owner_lab.dart'), 'owner');
  rejects(['host', 'x64'], /Mismatched owner lab projection/);
  rejects(['host', 'x64', 'tunnel-lab'], /Mismatched owner lab projection/);
  rejects(['host', 'x64', 'owner-lab'], /Mismatched tunnel lab projection/);
  assert.equal(existsSync(join(dir, 'build/ohos-flutter/x64/ohos')), false);
});
