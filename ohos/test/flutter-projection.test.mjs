import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { backupEdits, backupView } from '../flutter/backup-projection.mjs';
import { controller, coreWatch, ownerTests } from '../flutter/owner-projection.mjs';
import { projectionPaths } from '../flutter/projection-sources.mjs';
import { prepareDevice } from './vpn/project.mjs';
import { adapt, checkBundleVersion, checkEditor, checkFrontend, checkInputs, checkResolution, edits,
  desktopWindowLimits, profileLinkSkill, verifyProjection } from '../flutter/project.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const ownerFixtures = ownerTests.map(name => 'ohos/test/owner/observation_' + name + '.dart.in');
const memoryFiles = [
  'lib/views/dashboard/widgets/memory_info.dart',
  'lib/views/dashboard/dashboard.dart',
  'lib/views/dashboard/flow.dart',
];
const addProfile = 'lib/views/profiles/add.dart';
const documentSources = ['lib/models/profile.dart', ...Object.keys(backupEdits)];
const generalView = 'lib/views/config/general.dart';
const recordFeed = 'lib/features/connection/record_feed.dart';
const recipe = 'lib/common/recipe.dart';
const sharedUiEdits = [...memoryFiles, recordFeed];
const responsive = ['lib/common/layout.dart', 'lib/providers/app.dart', 'lib/providers/state/navigation.dart'];
const source = path => readFileSync(join(root, path), 'utf8').replaceAll('\r\n', '\n');

test('ordinary log export only swaps the file transfer for UTF-8 bytes', () => {
  const file = 'lib/providers/app.dart';
  const before = source(file);
  const body = adapt(file, before, { ordinary: true });
  assert.equal(adapt(file, before), before);
  const start = before.indexOf('  Future<bool> exportLogs() async {');
  const end = before.indexOf('\n  }', start);
  assert.ok(start > 0 && end > start);
  assert.equal(body, before.slice(0, start).replace("import 'dart:io';", "import 'dart:convert';") +
    `  Future<bool> exportLogs() async {
    final bytes = utf8.encode(await encodeLogsTask(value.list));
    return await picker.saveFile(logFileName, bytes) != null;` + before.slice(end));
  assert.throws(() => adapt(file, before.replace('logFileName, tempFilePath', 'logFileName, otherPath'),
    { ordinary: true }), /expected 1 occurrences/);
});

test('the upstream entrypoint and pages only apply the expected platform adaptations', () => {
  checkInputs();
  for (const path of Object.keys(edits)) {
    if (![...sharedUiEdits, addProfile, backupView, generalView].includes(path)) {
      assert.doesNotMatch(path, /^lib\/(views|pages|widgets|ui|features)\//);
    }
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

test('the shared port form and the core recipe use the same HarmonyOS capabilities', () => {
  const upstream = source(recipe);
  const patched = upstream.replace("redir: os != 'windows'", "redir: os != 'windows' && os != 'ohos'")
    .replace("outboundRows = os != 'android';", "outboundRows = os != 'android' && os != 'ohos';");
  for (const ordinary of [false, true]) {
    assert.equal(adapt(recipe, upstream, { ordinary }), patched);
    for (const drift of [upstream.replace("os != 'windows'", 'false'), upstream.replace('outboundRows =', 'rows ='),
      upstream + upstream]) {
      assert.throws(() => adapt(recipe, drift, { ordinary }), /expected 1 occurrences/);
    }
  }
  const form = source('lib/views/config/general/port_form.dart');
  for (const port of ['redir', 'tproxy']) assert.ok(form.includes('if (transparentPorts.' + port + ')'));
});

test('only the process check changes for RSS and both memory editor layouts', () => {
  const [card, grid, flow] = memoryFiles;
  const types = 'lib/enum/enum.dart';
  assert.match(adapt(types, source(types)), /bool get coreInProcess => this == Android \|\| this == HarmonyOS;/);
  for (const ordinary of [true, false]) {
    assert.equal(adapt(card, source(card), { ordinary }), source(card).replace(
      'widget.coreInProcess ?? system.isAndroid;', 'widget.coreInProcess ?? SupportPlatform.currentPlatform.coreInProcess;'));
    for (const [file, variable] of [[grid, 'platform'], [flow, 'widget.platform']]) {
      assert.equal(adapt(file, source(file), { ordinary }), source(file).replace(
        variable + ' != SupportPlatform.Android', '!' + variable + '.coreInProcess'));
    }
  }
});

test('feed input leaves buffering, follow physics, list content and selection upstream', () => {
  const dart = source(recordFeed);
  const unchanged = text => [
    text.slice(text.indexOf('class RecordFeed<T>'), text.indexOf('  final _pointersDown')),
    text.slice(text.indexOf('NullStatusSwitcher('), text.indexOf('\n    );', text.indexOf('RecordMinuteList<T>('))),
    text.slice(text.indexOf('T recordAtFraction<T>')),
  ];
  const expected = unchanged(dart);
  assert.ok(expected[0].includes('class _RecordFeedViewState<T>'));
  assert.ok(expected[1].includes('addAutomaticKeepAlives: widget.addAutomaticKeepAlives'));
  assert.ok(expected[2].includes('class RecordSelected<T>'));
  for (const ordinary of [true, false]) {
    assert.deepEqual(unchanged(adapt(recordFeed, dart, { ordinary })), expected);
  }
});

test('the lab skips both boot and recurring resource updates', () => {
  const app = adapt('lib/application.dart', source('lib/application.dart'));
  const boot = adapt('lib/bootstrap.dart', source('lib/bootstrap.dart'));
  assert.match(app, /if \(!system\.isOhos\) \{\s*_autoUpdateProfilesTask\(\);\s*_initLink\(\);\s*\}/);
  assert.match(boot, /if \(!system\.isOhos && !_bootDecision.isDegraded\) \{\s*unawaited\(.*\.autoUpdate\(\)/);
  assert.doesNotMatch(boot, /\.checkUpdate\(\)/);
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
  const ordinary = adapt('lib/application.dart', app, { ordinary: true });
  assert.match(ordinary, /await bootstrap\.attach\(\);[^]*if \(mounted && ref\.read\(initProvider\)\) \{\s*_autoUpdateProfilesTask\(\);\s*_initLink\(\);/);
  assert.equal(ordinary.split('_initLink();').length, 2);
  assert.doesNotMatch(adapt('lib/application.dart', app), /ref\.read\(initProvider\)\) _initLink/);
  const handlers = text => text.slice(text.indexOf('  void _initLink()'), text.indexOf('  Future<void> _handleConnectivityChanged'));
  assert.equal(handlers(ordinary), handlers(app));
});

test('only ordinary projections wire platform events and restore guarded updates', () => {
  const project = path => adapt(path, source(path), { ordinary: true });
  const app = project('lib/application.dart');
  assert.match(app, /ConnectivityManager\(\s*connectivityStream: harmonyNetworkChanges\(\),\s*readSsid: \(\) async => null,\s*onConnectivityChanged: onConnectivityChanged,/);
  assert.match(app, /if \(system.isDesktop \|\| system.isOhos\) \{\s*debouncer.call\(\s*FunctionTag.networkChange,/);
  assert.match(app, /debouncer.cancel\(FunctionTag.networkChange\)/);
  assert.match(app, /reportNetworkChange,\s*args: \[state.uplink\],\s*duration: const Duration\(milliseconds: 200\)/);
  assert.doesNotMatch(adapt('lib/application.dart', source('lib/application.dart')), /harmonyNetworkChanges/);
  const boot = project('lib/bootstrap.dart');
  assert.match(boot, /if \(!await _handlerDisclaimer\(\)\) \{\s*return;\s*\}[^]*initProvider.notifier\).value = true;[^]*if \(!_bootDecision.isDegraded\) \{\s*unawaited\(.*\.autoUpdate\(\)\);\s*unawaited\(.*\.checkUpdate\(\)\);/);
  assert.equal(boot.match(/\.checkUpdate\(\)/g).length, 1);
  assert.equal(project(addProfile), source(addProfile).replace('if (system.isDesktop)', 'if (system.isDesktop || system.isOhos)'));
  assert.equal(adapt(addProfile, source(addProfile)), source(addProfile));
  assert.match(project('lib/common/picker.dart'), /if \(system.isOhos\) return pickHarmonyProfileQr\(\);/);
  assert.doesNotMatch(adapt('lib/common/picker.dart', source('lib/common/picker.dart')), /pickHarmonyProfileQr/);
});

test('only the ordinary controller installs a resource host, never a VPN or tunnel fixture', () => {
  const path = 'lib/core/controller.dart';
  const regular = adapt(path, source(path), { ordinary: true });
  assert.match(regular, /import 'ohos_resource_host\.dart';/);
  assert.match(regular, /system\.isOhos \? HarmonyBackend\(resourceHost: installResourceHost\)/);
  const lab = adapt(path, source(path));
  assert.doesNotMatch(lab, /resourceHost|installResourceHost|ohos_resource_host/);
  assert.match(lab, /system\.isOhos \? HarmonyBackend\(\)/);
});

test('only the ordinary app registers the platform launcher without changing confirmation or update logic', () => {
  const main = source('lib/main.dart');
  assert.doesNotMatch(adapt('lib/main.dart', main), /registerHarmonyPublicLinks|ohos_public_links/);
  assert.match(adapt('lib/main.dart', main, { ordinary: true }),
    /if \(system\.isOhos\) \{\s*registerHarmonyPicker\(\);\s*registerHarmonyPublicLinks\(\);\s*\}/);
  for (const path of ['lib/common/dialog.dart', 'lib/common/app_update.dart', 'lib/providers/actions/update.dart']) {
    assert.equal(adapt(path, source(path), { ordinary: true }), source(path));
  }
});

test('the About version and build number must track the upstream pubspec', () => {
  const { app } = JSON.parse(source('ohos/AppScope/app.json5'));
  const spec = source('pubspec.yaml');
  checkBundleVersion(app, spec);
  for (const version of [{ versionName: '0.0.0' }, { versionCode: app.versionCode + 1 }]) {
    assert.throws(() => checkBundleVersion({ ...app, ...version }, spec), /pubspec.yaml/);
  }
  assert.throws(() => checkBundleVersion(app, ''), /pubspec.yaml/);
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

function projectedLocks() {
  const lock = source('pubspec.lock');
  const resolved = lock.replace(/  cupertino_ui:\n[^]*?version: "1\.1\.7"\n/, '');
  const projected = resolved.replace(/  material_ui:\n[^]*?version: "1\.12\.0"/, `  material_ui:
    dependency: "direct overridden"
    description:
      path: cpf_material
      relative: true
    source: path
    version: "1.12.0+cpf"`);
  const ordinary = projected.replace('url_launcher_platform_interface:\n    dependency: transitive',
    'url_launcher_platform_interface:\n    dependency: "direct main"').replace(/^sdks:$/m, `  zxing2:
    dependency: "direct main"
    description:
      name: zxing2
      sha256: "2677c49a3b9ca9457cb1d294fd4bd5041cac6aab8cdb07b216ba4e98945c684f"
      url: "https://pub.dev"
    source: hosted
    version: "0.2.4"
sdks:`);
  const vpnOwner = projected.replace('material_ui:\n    dependency: "direct overridden"', 'material_ui:\n    dependency: "direct main"');
  return { lock, ordinary, projected, vpnOwner };
}

test('CPF limits ordinary app dependency changes to the locked launcher interface and QR decoder', () => {
  const { lock, ordinary, projected, vpnOwner } = projectedLocks();
  checkResolution(ordinary.replaceAll('\n', '\r\n'));
  for (const mode of ['tunnel-lab', 'owner-lab', 'vpn-check']) {
    checkResolution(projected, mode);
    assert.throws(() => checkResolution(ordinary, mode), /dependency change/);
  }
  assert.match(adapt('pubspec.yaml', source('pubspec.yaml'), { ordinary: true }), /^  zxing2: 0\.2\.4$/m);
  assert.match(adapt('pubspec.yaml', source('pubspec.yaml'), { ordinary: true }), /^  url_launcher_platform_interface: 2\.3\.2$/m);
  assert.doesNotMatch(adapt('pubspec.yaml', source('pubspec.yaml')), /zxing2|url_launcher_platform_interface/);
  assert.throws(() => checkResolution(ordinary.replace('552f8a1e', '00000000')), /dependency change/);
  assert.throws(() => checkResolution(ordinary.replace(/(url_launcher_platform_interface:\n    dependency: )"direct main"/, '$1transitive')), /dependency change/);
  assert.throws(() => checkResolution(projected), /dependency change/);
  assert.throws(() => checkResolution(ordinary.replace('2677c49', '0000000')), /dependency change/);
  checkResolution(vpnOwner, 'vpn-owner');
  assert.throws(() => checkResolution(vpnOwner), /dependency change/);
  assert.throws(() => checkResolution(projected, 'vpn-owner'), /dependency change/);
  assert.throws(() => checkResolution(lock), /dependency change/);
  assert.throws(() => checkResolution(ordinary.replace('cpf_material', 'other')), /dependency change/);
  assert.throws(() => checkResolution(ordinary.replace('3.9.3', '3.9.4')), /dependency change/);
  assert.throws(() => checkResolution(ordinary.replace('sha256:', 'different:')), /dependency change/);
});

function projectedFrontend(t) {
  const dir = mkdtempSync(join(tmpdir(), 'flutter-ohos-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(join(root, 'lib'), join(dir, 'lib'), { recursive: true });
  for (const file of [...sharedUiEdits, recipe]) writeFileSync(join(dir, file), adapt(file, source(file)));
  for (const path of ['plugins/dynamic_color/lib', 'plugins/prism_ui/lib', 'plugins/prism_ui/shaders', 'plugins/prism_ui/pubspec.yaml']) {
    cpSync(join(root, path), join(dir, path), { recursive: true });
  }
  writeFileSync(join(dir, 'lib/application.dart'), adapt('lib/application.dart', source('lib/application.dart')));
  for (const file of Object.keys(edits)) {
    if (file.startsWith('plugins/prism_ui/') || file === 'lib/manager/app_manager.dart' || file === 'lib/manager/theme_manager.dart') {
      writeFileSync(join(dir, file), adapt(file, source(file)));
    }
  }
  writeFileSync(join(dir, 'plugins/prism_ui/lib/ohos_input.dart'), source('ohos/flutter/ohos_input.dart'));
  writeFileSync(join(dir, 'lib/common/ohos_input.dart'), "export 'package:prism_ui/ohos_input.dart';\n");
  writeFileSync(join(dir, 'lib/common/ohos_window.dart'), source('ohos/flutter/ohos_window.dart'));
  return dir;
}

function projectEditor(dir, ordinary) {
  const files = ['plugins/native/lib', 'plugins/code_forge/lib', 'plugins/code_forge/pubspec.yaml'];
  if (ordinary) files.push('plugins/native/rust/src', 'plugins/native/rust/Cargo.lock');
  for (const file of files) cpSync(join(root, file), join(dir, file), { recursive: true });
  for (const file of Object.keys(edits)) {
    if (file === 'lib/main.dart' || (ordinary && /^(plugins\/(code_forge|native)\/)/.test(file))) {
      writeFileSync(join(dir, file), adapt(file, source(file), { ordinary }));
    }
  }
}

test('only ordinary startup loads FRB; OHOS is neither GTK Linux nor Android fonts', () => {
  const entry = 'lib/main.dart';
  const main = adapt(entry, source(entry), { ordinary: true });
  assert.match(main, /await harmonyWindow\.initialize\(\);\s*\}\s*await RustLib\.init\(\);\s*final version = await system\.init/);
  assert.equal(main.split('RustLib.init()').length, 2);
  assert.match(adapt(entry, source(entry)), /await harmonyWindow\.initialize\(\);\s*\} else \{\s*await RustLib\.init/);
  const project = file => adapt(file, source(file), { ordinary: true });
  const manifest = project('plugins/native/rust/Cargo.toml');
  assert.ok(manifest.includes('cfg(all(target_os = "linux", not(target_env = "ohos")))'));
  assert.ok(manifest.includes('cfg(not(any(target_os = "android", target_env = "ohos")))'));
  for (const module of ['hotkey', 'ipc']) {
    const code = project(`plugins/native/rust/src/${module}/mod.rs`);
    assert.ok(code.includes('#[cfg(any(target_os = "android", target_env = "ohos"))]\nmod unsupported;'));
  }
  const fonts = project('plugins/native/rust/src/fonts/mod.rs');
  assert.ok(fonts.includes('#[cfg(target_os = "android")]\n    let families = android::families()?;'));
  assert.ok(project('plugins/code_forge/pubspec.yaml').includes('prism_ui:\n    path: ../prism_ui'));
});

test('OHOS enumerates system families without bypassing the upstream font picker or sort', () => {
  const path = 'plugins/native/rust/src/fonts/mod.rs';
  const upstream = source(path);
  const fonts = adapt(path, upstream, { ordinary: true });
  assert.ok(fonts.includes('#[cfg(target_env = "ohos")]\n    let families = ohos::families()?;'));
  assert.ok(fonts.includes('#[cfg(not(any(\n        target_env = "ohos",'));
  const sort = upstream.indexOf('    Ok(sort_families(families))');
  assert.notEqual(sort, -1);
  assert.ok(fonts.endsWith(upstream.slice(sort)));
  for (const file of ['lib/common/system_fonts.dart', 'lib/views/font_family.dart', 'lib/views/theme.dart',
    'plugins/native/rust/src/api/fonts.rs']) {
    assert.equal(adapt(file, source(file), { ordinary: true }), source(file));
  }
});

test('editor parity covers unmodified bindings, Rust sources, lock, input hooks and engine', t => {
  const dir = projectedFrontend(t);
  projectEditor(dir, false);
  checkEditor(dir, false);
  assert.throws(() => checkEditor(dir, true), /native editor/);
  projectEditor(dir, true);
  checkEditor(dir, true);
  assert.throws(() => checkEditor(dir, false), /native editor/);
  for (const path of ['lib/main.dart', 'plugins/native/lib/src/rust/frb_generated.dart',
    'plugins/native/rust/Cargo.lock', 'plugins/native/rust/src/frb_generated.rs', 'plugins/native/rust/src/api/editor.rs',
    'plugins/native/rust/src/editor/buffer.rs', 'plugins/native/rust/src/fonts/mod.rs',
    'plugins/code_forge/lib/code_forge/code_area/renderer.dart', 'plugins/code_forge/lib/code_forge/rope.dart']) {
    const file = join(dir, path);
    const expected = readFileSync(file);
    writeFileSync(file, 'changed');
    assert.throws(() => checkEditor(dir, true), /differs from upstream/);
    writeFileSync(file, expected);
  }
  checkEditor(dir, true);
});

const shared = {
  'lib/common/ohos_picker.dart': 'ohos/flutter/ohos_picker.dart',
  'lib/core/ohos_backend.dart': 'ohos/flutter/ohos_backend.dart',
  'lib/core/ohos_tunnel.dart': 'ohos/flutter/ohos_tunnel.dart',
};
const owner = {
  'lib/owner_lab.dart': 'ohos/test/owner/main.dart.in',
  'lib/owner_manager.dart': 'ohos/test/owner/manager.dart.in',
  'lib/core/ohos_observation.dart': 'ohos/flutter/ohos_observation.dart',
  'lib/core/ohos_dashboard.dart': 'ohos/flutter/ohos_dashboard.dart',
};
const modes = {
  '': {
    'lib/core/ohos_resource_host.dart': 'ohos/flutter/ohos_resource_host.dart',
    'lib/common/ohos_network.dart': 'ohos/flutter/ohos_network.dart',
    'lib/common/ohos_profile_qr.dart': 'ohos/flutter/ohos_profile_qr.dart.in',
    'lib/common/ohos_public_links.dart': 'ohos/flutter/ohos_public_links.dart.in',
    'plugins/native/rust/ohos_fonts.rs': 'ohos/flutter/ohos_fonts.rs',
  },
  'owner-lab': owner,
  'vpn-owner': { ...owner, 'lib/vpn_owner.dart': 'ohos/test/owner/vpn.dart.in' },
  'tunnel-lab': { 'lib/tunnel_lab.dart': 'ohos/test/tunnel/main.dart.in' },
  'vpn-check': {
    'lib/core/system_check.dart': 'ohos/test/vpn/system_check.dart',
    'lib/core/vpn/vpn_port.dart': 'ohos/flutter/vpn/vpn_port.dart',
  },
};

function put(dir, file, content) {
  const path = join(dir, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

for (const [mode, files] of Object.entries(modes)) {
  test('projection requires exact adapters and rejects other modes: ' + (mode || 'ordinary'), t => {
    const dir = projectedFrontend(t);
    const { projected, ordinary, vpnOwner } = projectedLocks();
    put(dir, 'pubspec.lock', !mode ? ordinary : mode === 'vpn-owner' ? vpnOwner : projected);
    projectEditor(dir, !mode);
    for (const path of ['arb', 'l10n.yaml']) cpSync(join(root, path), join(dir, path), { recursive: true });
    for (const path of Object.keys(edits)) {
      if (!path.startsWith('lib/')) continue;
      if (mode && [addProfile, generalView, 'lib/providers/app.dart', ...documentSources].includes(path)) continue;
      put(dir, path, adapt(path, source(path), { ordinary: !mode, mode }));
    }
    const adapters = { ...shared, ...files };
    for (const [dest, from] of Object.entries(adapters)) {
      const text = source(from);
      put(dir, dest, dest === 'lib/core/system_check.dart' ? text.replaceAll("'../../flutter/", "'") : text);
    }
    const required = Object.keys(adapters);
    const observing = mode === 'owner-lab' || mode === 'vpn-owner';
    if (observing) {
      put(dir, controller, adapt(controller, source(controller), { mode }));
      required.push(controller);
      put(dir, coreWatch, adapt(coreWatch, source(coreWatch), { mode }));
      const fixtures = mode === 'vpn-owner'
        ? [...ownerFixtures, 'ohos/test/owner/vpn_owner_test.dart.in'] : ownerFixtures;
      for (const from of fixtures) {
        const file = from.replace('ohos/test/owner/', 'test/ohos_native/').slice(0, -3);
        put(dir, file, source(from));
        required.push(file);
      }
    }
    if (mode === 'vpn-check') {
      prepareDevice(source, (file, content) => {
        if (Object.hasOwn(files, file)) return;
        put(dir, file, content);
        required.push(file);
      }, adapt);
    }
    const verify = () => verifyProjection(dir, mode);
    const { total, identical, adapted } = verify();
    const expected = mode ? [...sharedUiEdits] : [...sharedUiEdits, generalView, addProfile, backupView, 'lib/providers/app.dart'];
    assert.deepEqual(adapted, expected.sort());
    assert.equal(identical + adapted.length, total);
    if (!mode) {
      for (const file of ['lib/common/system.dart', 'lib/common/window.dart', 'lib/manager/window_manager.dart',
        'lib/providers/actions/system.dart', 'lib/providers/actions/system_exit.dart', 'lib/providers/actions/setup.dart',
        'lib/providers/config.dart', 'lib/l10n/l10n_zh.dart', 'arb/intl_en.arb', 'l10n.yaml']) {
        const original = readFileSync(join(dir, file));
        put(dir, file, 'changed');
        assert.throws(verify, { message: 'Frontend differs from upstream: ' + file });
        put(dir, file, original);
      }
      const l10n = 'lib/l10n/l10n.dart';
      const cpf = source(l10n).replace('GlobalMaterialLocalizations.delegates.',
        'GlobalMaterialLocalizations.delegate, GlobalCupertinoLocalizations.delegate,\n  /// and GlobalWidgetsLocalizations.delegate.')
        .replace('...GlobalMaterialLocalizations.delegates,',
          ['Material', 'Cupertino', 'Widgets'].map(name => 'Global' + name + 'Localizations.delegate,').join('\n        '));
      put(dir, l10n, cpf);
      verify();
      put(dir, l10n, cpf.replace('GlobalWidgetsLocalizations.delegate,', ''));
      assert.throws(verify, /Unexpected CPF localization output/);
      cpSync(join(root, l10n), join(dir, l10n));
      const file = 'lib/providers/actions/system_exit.dart';
      rmSync(join(dir, file));
      assert.throws(verify, { message: 'Missing app source: ' + file });
      const renamed = file + '.old';
      put(dir, renamed, source(file));
      assert.throws(verify, { message: 'Unexpected app source: ' + renamed });
      rmSync(join(dir, renamed));
      cpSync(join(root, file), join(dir, file));
    }
    for (const file of [coreWatch, 'lib/core/api/channels/ffi_channel.dart']) {
      const path = join(dir, file);
      const original = readFileSync(path);
      rmSync(path);
      assert.throws(verify, /Unexpected file count in lib\/core\/api/);
      const swap = observing ? source(file) : adapt(file, source(file), { mode: 'owner-lab' });
      writeFileSync(path, file === coreWatch ? swap : 'changed');
      assert.throws(verify, { message: 'Frontend differs from upstream: ' + file });
      writeFileSync(path, original);
    }
    const extra = join(dir, 'lib/core/api/extra.dart');
    writeFileSync(extra, 'unexpected');
    assert.throws(verify, { message: 'Unexpected file count in lib/core/api' });
    rmSync(extra);
    for (const file of required) {
      const path = join(dir, file);
      const original = readFileSync(path);
      rmSync(path);
      assert.throws(verify, { message: 'Frontend differs from adapter: ' + file });
      writeFileSync(path, 'changed');
      assert.throws(verify, { message: 'Frontend differs from adapter: ' + file });
      writeFileSync(path, original);
    }
    for (const file of new Set(Object.values(modes).flatMap(Object.keys))) {
      if (Object.hasOwn(adapters, file)) continue;
      put(dir, file, 'foreign');
      assert.throws(verify, { message: 'Unexpected projection source: ' + file });
      rmSync(join(dir, file));
    }
  });
}

test('frontend gate detects a changed page and an extra file in a disposable projection', t => {
  const dir = projectedFrontend(t);
  for (const file of [...sharedUiEdits, recipe]) {
    const expected = adapt(file, source(file));
    for (const content of [source(file), expected + 'changed']) {
      writeFileSync(join(dir, file), content);
      assert.throws(() => checkFrontend(dir), /Frontend differs/);
    }
    writeFileSync(join(dir, file), expected);
  }
  checkFrontend(dir);
  const ordinaryOnly = [generalView, 'lib/providers/app.dart', ...documentSources];
  for (const path of ordinaryOnly) {
    writeFileSync(join(dir, path), adapt(path, source(path), { ordinary: true }));
  }
  assert.throws(() => checkFrontend(dir, true), /Frontend differs.*add.dart/);
  const qr = adapt(addProfile, source(addProfile), { ordinary: true });
  writeFileSync(join(dir, addProfile), qr + 'changed');
  assert.throws(() => checkFrontend(dir, true), /Frontend differs.*add.dart/);
  writeFileSync(join(dir, addProfile), qr);
  const application = 'lib/application.dart';
  assert.throws(() => checkFrontend(dir, true), /Frontend differs.*application.dart/);
  writeFileSync(join(dir, application), adapt(application, source(application), { ordinary: true }));
  checkFrontend(dir, true);
  for (const path of ordinaryOnly) {
    const file = join(dir, path);
    const expected = readFileSync(file);
    cpSync(join(root, path), file);
    assert.throws(() => checkFrontend(dir, true), /Frontend differs/);
    writeFileSync(file, expected);
  }
  writeFileSync(join(dir, application), adapt(application, source(application)));
  for (const path of ordinaryOnly) cpSync(join(root, path), join(dir, path));
  assert.throws(() => checkFrontend(dir), /Frontend differs.*add.dart/);
  cpSync(join(root, addProfile), join(dir, addProfile));
  for (const path of responsive) {
    writeFileSync(join(dir, path), 'changed');
    assert.throws(() => checkFrontend(dir), /Frontend differs/);
    cpSync(join(root, path), join(dir, path));
  }
  writeFileSync(join(dir, 'lib/views/dashboard/status_settings.dart'), 'changed');
  assert.throws(() => checkFrontend(dir), /Frontend differs.*status_settings.dart/);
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

test('frontend gate rejects drift in Prism, shaders and the shared window adapters', t => {
  const dir = projectedFrontend(t);
  checkFrontend(dir);
  for (const path of ['plugins/dynamic_color/lib/dynamic_color.dart', 'plugins/prism_ui/lib/app.dart', 'plugins/prism_ui/lib/selectable_text.dart',
    'plugins/prism_ui/lib/scroll_behavior.dart', 'plugins/prism_ui/lib/ohos_input.dart', 'plugins/prism_ui/lib/text_field.dart',
    'plugins/prism_ui/shaders/liquid_glass.frag', 'plugins/prism_ui/pubspec.yaml', 'lib/common/ohos_input.dart',
    'lib/common/ohos_window.dart', 'lib/manager/app_manager.dart', 'lib/manager/theme_manager.dart']) {
    const file = join(dir, path);
    const expected = readFileSync(file);
    writeFileSync(file, 'changed');
    assert.throws(() => checkFrontend(dir), /Frontend differs/, path);
    writeFileSync(file, expected);
  }
  checkFrontend(dir);
  writeFileSync(join(dir, 'plugins/prism_ui/lib/extra.dart'), 'extra');
  assert.throws(() => checkFrontend(dir), /Unexpected file count/);
});

test('the Flutter window inherits the upstream desktop minimum, not the diagnostic shell minimum', () => {
  const window = source('lib/common/window.dart');
  const anchor = 'await desktopWindow.setMinimumSize(const Size(380, 400));';
  assert.deepEqual(desktopWindowLimits(window), { minWindowWidth: 380, minWindowHeight: 400 });
  assert.deepEqual(desktopWindowLimits(window.replace('380, 400', '390, 420')),
    { minWindowWidth: 390, minWindowHeight: 420 });
  for (const changed of ['', anchor + '\n' + anchor, anchor.replace('400', '0'), 'await desktopWindow.setMinimumSize(minimum);']) {
    assert.throws(() => desktopWindowLimits(window.replace(anchor, changed)), /desktop window minimum/);
  }
});

test('desktop mode selects Prism input, never overrides upstream breakpoints, navigation or OS services', () => {
  const projected = path => adapt(path, source(path));
  const actions = 'lib/providers/actions/system.dart';
  assert.doesNotMatch(projected(actions), /finishClose/);
  assert.match(adapt(actions, source(actions), { ordinary: true }),
    /if \(system\.isOhos && await harmonyWindow\.finishClose\(\)\) return;\n    await system\.exit\(\);/);
  assert.match(projected('lib/main.dart'), /await harmonyWindow\.initialize\(\);[^]*await bootstrap\.init\(/);
  for (const path of responsive) {
    assert.equal(projected(path), source(path));
    if (path !== 'lib/providers/app.dart') {
      assert.equal(adapt(path, source(path), { ordinary: true }), source(path));
    }
  }
  assert.match(projected('lib/manager/theme_manager.dart'), /desktop: ref.watch\(harmonyDesktopProvider\)/);
  assert.doesNotMatch(projected('lib/common/system.dart'), /harmonyDesktop|harmonyWindow/);
  for (const name of ['scroll_behavior', 'text_selection_controls', 'theme_data', 'tooltip', 'drag_back']) {
    const prism = projected(`plugins/prism_ui/lib/${name}.dart`);
    assert.match(prism, /import 'package:prism_ui\/ohos_input.dart';/);
    assert.match(prism, /TargetPlatform\.ohos (?:=> !?|when )harmonyDesktop\.value/);
  }
});

function projectScript(dir) {
  for (const file of ['flutter/project.mjs', 'flutter/projection-sources.mjs', 'flutter/backup-projection.mjs',
    'flutter/owner-projection.mjs', 'flutter/selection-projection.mjs', 'flutter/input-projection.mjs', 'test/vpn/project.mjs']) {
    cpSync(join(root, 'ohos', file), join(dir, 'ohos', file));
  }
  return join(dir, 'ohos/flutter/project.mjs');
}

test('an upstream claim stops projection before cleaning, even for identical sources and Prism gitlink contents', t => {
  const dir = mkdtempSync(join(tmpdir(), 'flutter-claims-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = projectScript(dir);
  const marker = 'build/ohos-flutter/arm64/lib/previous.dart';
  put(dir, marker, 'keep');
  const expected = new Set(['plugins/prism_ui/lib/ohos_input.dart', 'lib/common/ohos_input.dart',
    'lib/common/ohos_window.dart', ...Object.keys(shared), ...Object.values(modes).flatMap(Object.keys)]);
  assert.deepEqual(projectionPaths, expected);
  for (const file of expected) {
    const content = file in shared ? source(shared[file]) : 'upstream';
    put(dir, file, content);
    const result = spawnSync(process.execPath, [script, 'project', 'arm64'], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes('Upstream now owns ' + file), file);
    assert.equal(readFileSync(join(dir, marker), 'utf8'), 'keep');
    assert.equal(readFileSync(join(dir, file), 'utf8'), content);
    rmSync(join(dir, file));
  }
});

test('clean keeps the last HAP, cache, other ABI and unrelated files', t => {
  const dir = mkdtempSync(join(tmpdir(), 'flutter-clean-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = projectScript(dir);
  const output = join(dir, 'build/ohos-flutter');
  mkdirSync(join(output, 'x64/build'), { recursive: true });
  mkdirSync(join(output, 'arm64/build'), { recursive: true });
  mkdirSync(join(output, 'arm64/test/common'), { recursive: true });
  mkdirSync(join(output, 'arm64/test/ohos_native/views'), { recursive: true });
  writeFileSync(join(output, 'arm64/test/ohos_native/views/theme_test.dart'), 'scratch');
  const projectedTest = join(output, 'arm64/test/common/link_test.dart');
  writeFileSync(projectedTest, 'scratch');
  const keep = ['arm64/test/common/unrelated.dart', 'arm64/FlClash-Flutter-arm64-v8a-unsigned.hap',
    'arm64/FlClash-Flutter-AOT-arm64-v8a-unsigned.hap', 'arm64/FlClash-VpnOwnerCheck-arm64-v8a-unsigned.hap',
    'sqlite.zip', 'arm64/notes.txt', 'x64/build/cache'];
  for (const name of keep) writeFileSync(join(output, name), 'safe');
  const clean = abi => spawnSync(process.execPath, [script, 'clean', abi], { encoding: 'utf8' });
  assert.notEqual(clean('../..').status, 0);
  const result = clean('arm64');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(join(output, 'arm64/build')), false);
  assert.equal(existsSync(projectedTest), false);
  assert.equal(existsSync(join(output, 'arm64/test/ohos_native')), false);
  for (const name of keep) assert.equal(readFileSync(join(output, name), 'utf8'), 'safe');
});

test('the CLI rejects mismatched ABIs, multiple modes and mixed sources before staging a host', t => {
  const dir = mkdtempSync(join(tmpdir(), 'flutter-tunnel-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = projectScript(dir);
  function rejects(args, reason) {
    const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, reason);
  }
  rejects(['project', 'x64', 'vpn-check'], /Expected arm64/);
  rejects(['project', 'x64', 'vpn-owner'], /Expected arm64/);
  rejects(['project', 'arm64', 'owner-lab'], /Expected x64/);
  rejects(['project', 'x64', 'owner-lab', 'tunnel-lab'], /only one projection mode/);
  rejects(['project', 'arm64', 'tunnel-lab'], /Expected x64/);
  rejects(['project', 'x64', 'tunnel'], /Expected x64/);
  for (const from of [controller, coreWatch, ...ownerFixtures, ...Object.values(shared), ...Object.values(owner), 'ohos/flutter/ohos_input.dart',
    'ohos/flutter/ohos_window.dart']) put(dir, from, source(from));
  const out = join(dir, 'build/ohos-flutter/x64');
  put(out, 'lib/tunnel_lab.dart', 'lab');
  rejects(['host', 'x64', 'owner-lab'], /Unexpected projection source: lib\/tunnel_lab\.dart/);
  rmSync(join(out, 'lib/tunnel_lab.dart'));
  for (const [file, from] of Object.entries({ ...shared, ...owner })) put(out, file, source(from));
  for (const file of ['lib/core/ohos_observation.dart', 'lib/core/ohos_dashboard.dart']) {
    put(out, file, 'changed');
    rejects(['host', 'x64', 'owner-lab'], new RegExp('Frontend differs from adapter: ' + file));
    put(out, file, source(owner[file]));
  }
  assert.equal(existsSync(join(out, 'ohos')), false);
});
