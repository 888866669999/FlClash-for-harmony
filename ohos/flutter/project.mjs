import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { backupEdits, backupView } from './backup-projection.mjs';
import { checkOwnerClient, controller, coreWatch, ownerControllerEdits, ownerTests, ownerWatchEdits } from './owner-projection.mjs';
import { selectionEdits } from './selection-projection.mjs';
import { projectHarmonyInput } from './input-projection.mjs';
import { projectionPaths, projectionSources, vpnCheckPaths, windowSources } from './projection-sources.mjs';
import * as vpnCheck from '../test/vpn/project.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const memoryEdits = {
  'lib/views/dashboard/widgets/memory_info.dart': [
    ['widget.coreInProcess ?? system.isAndroid;', 'widget.coreInProcess ?? SupportPlatform.currentPlatform.coreInProcess;'],
  ],
  'lib/views/dashboard/dashboard.dart': [
    ['platform != SupportPlatform.Android', '!platform.coreInProcess'],
  ],
  'lib/views/dashboard/flow.dart': [
    ['widget.platform != SupportPlatform.Android', '!widget.platform.coreInProcess'],
  ],
};
const addProfile = 'lib/views/profiles/add.dart';
const profileExport = 'lib/models/profile.dart';
const documentSources = [profileExport, ...Object.keys(backupEdits).filter(file => file !== backupView)];
const generalView = 'lib/views/config/general.dart';
const ordinaryEdit = (before, after) => [before, ordinary => ordinary ? after : before];
const ordinaryUi = new Set([generalView, addProfile, backupView, 'lib/providers/app.dart']);
const recordFeed = 'lib/features/connection/record_feed.dart';
const rust = 'plugins/native/rust';
const nativeTests = 'test/ohos_native';
const bridgeVersion = '2.13.0';
const desktopLinux = count => ['target_os = "linux"', 'all(target_os = "linux", not(target_env = "ohos"))', count];
const noDesktopService = count => ['target_os = "android"', 'any(target_os = "android", target_env = "ohos")', count];
const nativeEdits = {
  [`${rust}/Cargo.toml`]: [desktopLinux(1), noDesktopService(2)],
  [`${rust}/src/app_icon/mod.rs`]: [desktopLinux(4)],
  [`${rust}/src/fonts/mod.rs`]: [
    desktopLinux(3),
    ['mod linux;', `mod linux;
#[cfg(target_env = "ohos")]
#[path = "../../ohos_fonts.rs"]
mod ohos;`],
    ['    #[cfg(not(any(', `    #[cfg(target_env = "ohos")]
    let families = ohos::families()?;
    #[cfg(not(any(
        target_env = "ohos",`],
  ],
  [`${rust}/src/hotkey/mod.rs`]: [noDesktopService(6)],
  [`${rust}/src/ipc/mod.rs`]: [noDesktopService(8)],
  [`${rust}/src/launch/mod.rs`]: [desktopLinux(4)],
  [`${rust}/src/network/mod.rs`]: [desktopLinux(9)],
  [`${rust}/src/proxy/mod.rs`]: [desktopLinux(15)],
  [`${rust}/src/tray/mod.rs`]: [desktopLinux(5)],
  [`${rust}/src/wifi/mod.rs`]: [desktopLinux(5)],
  [`${rust}/src/window/link.rs`]: [desktopLinux(4)],
  [`${rust}/src/window/mod.rs`]: [desktopLinux(8)],
};
const deviceEdits = new Set([
  'lib/core/controller.dart', 'lib/providers/actions/setup.dart', 'lib/providers/actions/common.dart',
]);
const checkUpdate = 'unawaited(_container.read(updateActionProvider.notifier).checkUpdate());';
const updateResources = 'unawaited(_container.read(resourcesActionProvider.notifier).autoUpdate());';
const platform = "const MethodChannel('org.flclash.harmony/platform')";
const windowImport = ["import 'package:fl_clash/common/common.dart';",
  "import 'package:fl_clash/common/common.dart';\nimport 'package:fl_clash/common/ohos_window.dart';"];
const inputImport = ["import 'package:flutter/widgets.dart';",
  "import 'package:flutter/widgets.dart';\nimport 'package:prism_ui/ohos_input.dart';"];
const editorMobile = ['final _isMobile = Platform.isAndroid || Platform.isIOS;',
  `bool get _isMobile => defaultTargetPlatform == TargetPlatform.ohos
      ? !harmonyDesktop.value
      : Platform.isAndroid || Platform.isIOS;`];
const editorEdits = {
  ...nativeEdits,
  'plugins/code_forge/pubspec.yaml': [
    ['  native:\n    path: ../native', '  native:\n    path: ../native\n  prism_ui:\n    path: ../prism_ui'],
  ],
  'plugins/code_forge/lib/code_forge/controller.dart': [
    inputImport, editorMobile,
    ["import 'package:flutter/services.dart';",
      "import 'package:flutter/foundation.dart';\nimport 'package:flutter/services.dart';"],
  ],
  'plugins/code_forge/lib/code_forge/code_area.dart': [inputImport],
  'plugins/code_forge/lib/code_forge/code_area/editor_state.dart': [
    editorMobile,
    ['    WidgetsBinding.instance.addObserver(this);', `    WidgetsBinding.instance.addObserver(this);
    if (defaultTargetPlatform == TargetPlatform.ohos) {
      harmonyDesktop.addListener(_changeInput);
    }`],
    ['  void _syncMagnifier() {', `  void _changeInput() {
    _renderer?._changeInput(_isMobile);
    setState(() {});
  }

  void _syncMagnifier() {`],
    ['    WidgetsBinding.instance.removeObserver(this);', `    harmonyDesktop.removeListener(_changeInput);
    WidgetsBinding.instance.removeObserver(this);`],
  ],
  'plugins/code_forge/lib/code_forge/code_area/renderer.dart': [
    ['  final bool isMobile;', '  bool isMobile;'],
    [`  final _dtap = DoubleTapGestureRecognizer();
  final _onetap = TapGestureRecognizer();`, `  final _inputPointers = <int>{};
  var _dtap = DoubleTapGestureRecognizer();
  var _onetap = TapGestureRecognizer();`],
    ['    _currentPosition = event.localPosition;', `    if (defaultTargetPlatform == TargetPlatform.ohos && !_acceptPointer(event)) {
      return;
    }
    _currentPosition = event.localPosition;`],
    [`    if (!isMobile) {
      _onetap.onTap = () => controller.suggestionsNotifier.value = null;
    }`, '    _configureTap();'],
    ['  bool get readOnly => _readOnly;', `  void _configureTap() {
    _onetap.onTap = isMobile ? null : () => controller.suggestionsNotifier.value = null;
  }

  bool _acceptPointer(PointerEvent event) => switch (event) {
    PointerDownEvent() => _inputPointers.add(event.pointer),
    PointerMoveEvent() => _inputPointers.contains(event.pointer),
    PointerUpEvent() || PointerCancelEvent() =>
      _inputPointers.remove(event.pointer),
    _ => true,
  };

  void _changeInput(bool mobile) {
    if (isMobile == mobile) return;
    _inputPointers.clear();
    _endGesture();
    _foldTapped = false;
    _gutterSelectionAnchor = null;
    _onetap.dispose();
    _dtap.dispose();
    _onetap = TapGestureRecognizer();
    _dtap = DoubleTapGestureRecognizer();
    _showBubble = false;
    magnifierNotifier.value = null;
    controller.suggestionsNotifier.value = null;
    isMobile = mobile;
    _configureTap();
    markNeedsPaint();
  }

  bool get readOnly => _readOnly;`],
  ],
};
const desktopCase = ['final desktop = switch (defaultTargetPlatform) {',
  'final desktop = switch (defaultTargetPlatform) {\n      TargetPlatform.ohos => harmonyDesktop.value,'];

const logCaller = `  Future<bool> exportLogs() async {
    final logString = await encodeLogsTask(value.list);
    final tempFilePath = await appPath.tempFilePath;
    final file = File(tempFilePath);
    await file.safeWriteAsString(logString);
    bool res = false;
    res = await picker.saveFileWithPath(logFileName, tempFilePath) != null;
    return res;
  }`;

// Each edit has an upstream anchor and a required match count. Never patch the checkout.
export const edits = {
  ...editorEdits,
  ...backupEdits,
  ...selectionEdits,
  'pubspec.yaml': [
    ['\ndependencies:\n', ordinary => ordinary
      ? '\ndependencies:\n  url_launcher_platform_interface: 2.3.2\n  zxing2: 0.2.4\n' : '\ndependencies:\n'],
    ['build_assets: true', 'build_assets: false', 2],
    ['  user_defines:', `  user_defines:
    sqlite3:
      source: system
      name: flclash_sqlite3`],
  ],
  'plugins/prism_ui/lib/app.dart': [
    inputImport,
    ['    return Theme(', '    app = HarmonyInputScope(child: app);\n    return Theme('],
  ],
  'plugins/prism_ui/lib/selectable_text.dart': [
    inputImport,
    ['    return SelectableRegion(', '    HarmonyInputScope.watch(context);\n    return SelectableRegion('],
  ],
  'plugins/prism_ui/lib/scroll_behavior.dart': [
    inputImport,
    ['    ScrollableDetails details,\n  ) {', '    ScrollableDetails details,\n  ) {\n    HarmonyInputScope.watch(context);', 2],
    ['switch (platform) {', 'switch (platform) {\n  TargetPlatform.ohos => !harmonyDesktop.value,'],
    ['TargetPlatform.android =>', `TargetPlatform.ohos when harmonyDesktop.value => child,
      TargetPlatform.ohos || TargetPlatform.android =>`],
  ],
  'plugins/prism_ui/lib/text_selection_controls.dart': [
    inputImport,
    ['switch (defaultTargetPlatform) {', 'switch (defaultTargetPlatform) {\n  TargetPlatform.ohos => harmonyDesktop.value,'],
    ['switch (platform) {', `switch (platform) {
      TargetPlatform.ohos => harmonyDesktop.value ? _pointerTextSelectionControls : _touchTextSelectionControls,`],
  ],
  'plugins/prism_ui/lib/theme_data.dart': [
    inputImport, desktopCase,
    ['TargetPlatform.android ||', 'TargetPlatform.ohos || TargetPlatform.android ||'],
  ],
  'plugins/prism_ui/lib/tooltip.dart': [inputImport, desktopCase],
  'plugins/prism_ui/lib/drag_back.dart': [
    inputImport,
    ['TargetPlatform.linux ||', `TargetPlatform.ohos when harmonyDesktop.value => computePanSlop(kind, settings),
      TargetPlatform.linux ||`],
  ],
  'plugins/prism_ui/lib/side_sheet.dart': [
    ['case TargetPlatform.android:', 'case TargetPlatform.ohos:\n      case TargetPlatform.android:'],
  ],
  'lib/main.dart': [
    ordinaryEdit("import 'package:flutter/widgets.dart';",
      "import 'package:flutter/services.dart' show PlatformException;\nimport 'package:flutter/widgets.dart';"),
    ["import 'common/preferences_store.dart';", ordinary =>
      "import 'common/preferences_store.dart';\nimport 'common/ohos_picker.dart';\nimport 'common/ohos_window.dart';" +
      (ordinary ? "\nimport 'common/ohos_public_links.dart';\nimport 'providers/providers.dart' show appSettingProvider, systemActionProvider;" : '')],
    ordinaryEdit('        runApp(guardedRoot(buildAppRoot(container)));',
      '        if (system.isOhos) await observeHarmonyClose(container);\n        runApp(guardedRoot(buildAppRoot(container)));'),
    ordinaryEdit('Future<void> _exitAfterInitFailure() async {', `Future<void> observeHarmonyClose(ProviderContainer container) {
  return harmonyWindow.observeClose(() async {
    final minimize = container.read(appSettingProvider).minimizeOnExit;
    try {
      await container.read(systemActionProvider.notifier).handleClose();
    } on PlatformException catch (error) {
      if (!minimize || error.code != 'background') rethrow;
      commonPrint.log('Window minimization failed', logLevel: LogLevel.warning);
    }
    return minimize;
  });
}

Future<void> _exitAfterInitFailure() async {`),
    ['      WidgetsFlutterBinding.ensureInitialized();', ordinary =>
      '      WidgetsFlutterBinding.ensureInitialized();\n      if (system.isOhos) {\n        registerHarmonyPicker();' +
      (ordinary ? '\n        registerHarmonyPublicLinks();' : '') + '\n      }'],
    ['if (Platform.isWindows || Platform.isLinux)', 'if (system.isOhos || Platform.isWindows || Platform.isLinux)'],
    ['await RustLib.init();', ordinary => 'if (system.isOhos) {\n          await harmonyWindow.initialize();\n        }' +
      (ordinary ? '\n        await RustLib.init();' : ' else {\n          await RustLib.init();\n        }')],
    ['defaultTargetPlatform == TargetPlatform.android ||',
      'defaultTargetPlatform == TargetPlatform.ohos ||\n      defaultTargetPlatform == TargetPlatform.android ||'],
  ],
  'lib/common/system.dart': [
    ['bool get isAndroid =>', "bool get isOhos => Platform.operatingSystem == 'ohos';\n\n  bool get isAndroid =>"],
    ['    return native.osMajorVersion();', `    if (isOhos) {
      final version = await ${platform}.invokeMethod<int>('sdkApiVersion');
      if (version == null) throw StateError('Missing HarmonyOS API version');
      return version;
    }
    return native.osMajorVersion();`],
    ['if (system.isAndroid) {', 'if (system.isAndroid || isOhos) {'],
  ],
  'lib/common/link.dart': [
    ['Platform.isAndroid ? androidLinks() : desktopLinks()',
      "(Platform.isAndroid || Platform.operatingSystem == 'ohos') ? androidLinks() : desktopLinks()"],
  ],
  'lib/common/recipe.dart': [
    ["(redir: os != 'windows', tproxy: os == 'linux' || os == 'android');",
      "(redir: os != 'windows' && os != 'ohos', tproxy: os == 'linux' || os == 'android');"],
    ["final outboundRows = os != 'android';", "final outboundRows = os != 'android' && os != 'ohos';"],
  ],
  [profileExport]: [
    ordinaryEdit("import 'package:fl_clash/common/common.dart';",
      "import 'package:fl_clash/common/common.dart';\nimport 'package:fl_clash/common/ohos_picker.dart' show harmonyProfileExportName;"),
    ordinaryEdit('  String get exportFileName {',
      '  String get exportFileName => harmonyProfileExportName(_exportSuggestion);\n\n  String get _exportSuggestion {'),
  ],
  [addProfile]: [
    ['    if (system.isDesktop) {', ordinary => ordinary
      ? '    if (system.isDesktop || system.isOhos) {' : '    if (system.isDesktop) {'],
  ],
  [generalView]: [
    ordinaryEdit(`      _appSettingToggle(
        title: (l) => l.autoRun,
        select: (state) => state.autoRun,
        update: (state, value) => state.copyWith(autoRun: value),
      ),`, `      ListItem.toggle(
        title: Text(appLocalizations.autoRun),
        value: false,
      ),`),
    ordinaryEdit('        widget: const OnDemandView(),',
      '        enabled: false,\n        widget: const OnDemandView(),'),
    ordinaryEdit('footer: appLocalizations.autoRunDesc,', `footer: appLocalizations.failedItem(
              '\${appLocalizations.autoRun} / \${appLocalizations.onDemand}',
              appLocalizations.serviceUnavailable,
            ),`),
  ],
  // Keep the scroller mounted: replace neither ancestor when a window changes input mode.
  [recordFeed]: [
    inputImport,
    ['  final _pointersDown = <int>{};', `  final _pointersDown = <int>{};

  void _changeInput() {
    if (_pointerIn) _tellHover();
    if (_pointersDown.isNotEmpty) {
      _pointersDown.clear();
      widget.onPress?.call(false);
    }
  }

  @override
  void dispose() {
    harmonyDesktop.removeListener(_changeInput);
    super.dispose();
  }`],
    ['    super.initState();\n    WidgetsBinding.instance.addPostFrameCallback', `    super.initState();
    if (defaultTargetPlatform == TargetPlatform.ohos) {
      harmonyDesktop.addListener(_changeInput);
    }
    WidgetsBinding.instance.addPostFrameCallback`],
    ['void _tellHover() => widget.onHover(_pointerIn && !widget.isEmpty);', `void _tellHover() =>
      widget.onHover(isDesktopPlatform && _pointerIn && !widget.isEmpty);`],
    ['final list = NullStatusSwitcher(', 'Widget list = NullStatusSwitcher('],
    [`    if (!isDesktopPlatform) {
      final onPress = widget.onPress;
      if (onPress == null) {
        return list;
      }`, '    if (widget.onPress case final onPress?) {'],
    ['      return Listener(\n        onPointerDown: (event) {', `      list = Listener(
        onPointerDown: (event) {
          if (isDesktopPlatform) return;`],
  ],
  'lib/providers/app.dart': [
    ["import 'dart:io';", ordinary => ordinary ? "import 'dart:convert';" : "import 'dart:io';"],
    [logCaller, ordinary => ordinary ? `  Future<bool> exportLogs() async {
    final bytes = utf8.encode(await encodeLogsTask(value.list));
    return await picker.saveFile(logFileName, bytes) != null;
  }` : logCaller],
  ],
  'lib/common/picker.dart': [
    ["import 'path.dart';", ordinary => ordinary ? "import 'ohos_profile_qr.dart';\nimport 'path.dart';" : "import 'path.dart';"],
    ['  Future<String?> pickerConfigQRCode() async {', ordinary => ordinary
      ? `  Future<String?> pickerConfigQRCode() async {
    if (system.isOhos) return pickHarmonyProfileQr();` : '  Future<String?> pickerConfigQRCode() async {'],
    ['if (!system.isAndroid && uri != null', 'if (!system.isAndroid && !system.isOhos && uri != null'],
  ],
  'lib/common/path.dart': [
    ['      getDownloadsDirectory;', '      system.isOhos ? () async => null : getDownloadsDirectory;'],
  ],
  'lib/enum/enum.dart': [
    ['  Android;', `  Android,
  HarmonyOS;

  bool get coreInProcess => this == Android || this == HarmonyOS;`],
    ['    } else if (system.isAndroid) {', `    } else if (system.isOhos) {
      return SupportPlatform.HarmonyOS;
    } else if (system.isAndroid) {`],
    ['vpnButton(platforms: [SupportPlatform.Android])',
      'vpnButton(platforms: [SupportPlatform.Android, SupportPlatform.HarmonyOS])'],
  ],
  'lib/models/config.dart': [
    ['final List<DashboardWidget> platformDefaultDashboardWidgets = system.isAndroid',
      'List<DashboardWidget> get platformDefaultDashboardWidgets => !isDesktopPlatform'],
  ],
  'lib/application.dart': [
    ["import 'package:fl_clash/common/window.dart';", ordinary => ordinary
      ? "import 'package:fl_clash/common/ohos_network.dart';\nimport 'package:fl_clash/common/window.dart';"
      : "import 'package:fl_clash/common/window.dart';"],
    ['  final platformApp = isDesktop', ordinary => `  if (system.isOhos) {
    return AppEnvManager(
      child: LocaleManager(
        child: ThemeManager(child: AppStateManager(child: CoreManager(child: ${ordinary ? `ConnectivityManager(
          connectivityStream: harmonyNetworkChanges(),
          readSsid: () async => null,
          onConnectivityChanged: onConnectivityChanged,
          child: child,
        )` : 'child'}))),
      ),
    );
  }
  final platformApp = isDesktop`],
    ['      _autoUpdateProfilesTask();\n      _initLink();', ordinary => ordinary
      ? `      if (mounted && ref.read(initProvider)) {
        _autoUpdateProfilesTask();
        _initLink();
      }`
      : `      if (!system.isOhos) {
        _autoUpdateProfilesTask();
        _initLink();
      }`],
    ['    if (system.isDesktop) {', ordinary => ordinary
      ? '    if (system.isDesktop || system.isOhos) {' : '    if (system.isDesktop) {'],
    ['    linkManager.destroy();', ordinary => ordinary
      ? '    if (system.isOhos) debouncer.cancel(FunctionTag.networkChange);\n    linkManager.destroy();'
      : '    linkManager.destroy();'],
  ],
  ...memoryEdits,
  'lib/manager/app_manager.dart': [
    windowImport,
    ['AnimatedVisibility.sidebar(', 'HarmonySidebar('],
  ],
  'lib/manager/theme_manager.dart': [
    windowImport,
    ['  final inputs = (', '  final inputs = (\n    desktop: ref.watch(harmonyDesktopProvider),'],
    ['if (!system.isAndroid)', 'if (!system.isAndroid && !system.isOhos)'],
  ],
  'lib/providers/action.dart': [windowImport],
  'lib/providers/actions/system.dart': [
    ordinaryEdit('    await system.exit();',
      '    if (system.isOhos && await harmonyWindow.finishClose()) return;\n    await system.exit();'),
    ['      if (system.isDesktop) {\n        await _savePreferencesSafely();',
      '      if (system.isDesktop || system.isOhos) {\n        await _savePreferencesSafely();'],
    ['      await app?.moveTaskToBack();', `      if (system.isOhos) {
        await harmonyWindow.background();
        return;
      }
      await app?.moveTaskToBack();`],
  ],
  'lib/bootstrap.dart': [
    ['    ' + checkUpdate + '\n', ''],
    ['    if (!_bootDecision.isDegraded) {\n      ' + updateResources, ordinary => ordinary
      ? '    if (!_bootDecision.isDegraded) {\n      ' + updateResources + '\n      ' + checkUpdate
      : '    if (!system.isOhos && !_bootDecision.isDegraded) {\n      ' + updateResources],
    ['    unawaited(_container.read(locationPermissionsProvider.notifier).refresh());',
      '    if (!system.isOhos) unawaited(_container.read(locationPermissionsProvider.notifier).refresh());'],
  ],
  'lib/providers/config.dart': [
    ["import 'package:fl_clash/models/models.dart';",
      "import 'package:fl_clash/models/models.dart';\nimport 'package:fl_clash/ui/ui.dart' show BannerLevel;"],
    ['    return const VpnProps();\n  }', `    return const VpnProps(enable: false);
  }

  @override
  set value(VpnProps next) {
    if (next.enable) {
      dialogs.showBanner(currentAppLocalizations.vpnServiceStartFailed, level: BannerLevel.error);
    }
    super.value = next.copyWith(enable: false);
  }`],
    ['config.vpnProps', 'config.vpnProps.copyWith(enable: false)', 2],
  ],
  'lib/providers/actions/setup.dart': [
    ['final autoRun = ref.read(appSettingProvider).autoRun;', 'final autoRun = !system.isOhos && ref.read(appSettingProvider).autoRun;'],
    ['  Future<bool> setRunning(bool running, {bool initialize = false}) {', `  Future<bool> setRunning(bool running, {bool initialize = false}) {
    if (system.isOhos && running) {
      dialogs.showBanner(currentAppLocalizations.vpnServiceStartFailed, level: BannerLevel.error);
      return Future.value(false);
    }`],
  ],
  'lib/core/controller.dart': [
    ["import 'dart:io';", ordinary => ordinary
      ? "import 'dart:io';\nimport 'ohos_backend.dart';\nimport 'ohos_resource_host.dart';"
      : "import 'dart:io';\nimport 'ohos_backend.dart';"],
    ['system.isAndroid ? coreLib! : coreService!', ordinary => ordinary
      ? 'system.isOhos ? HarmonyBackend(resourceHost: installResourceHost) : system.isAndroid ? coreLib! : coreService!'
      : 'system.isOhos ? HarmonyBackend() : system.isAndroid ? coreLib! : coreService!'],
  ],
};

export function adapt(path, source, { ordinary = false, mode = '' } = {}) {
  const owner = mode === 'owner-lab' || mode === 'vpn-owner';
  const replacements = owner && path === coreWatch ? ownerWatchEdits :
    owner && path === controller ? ownerControllerEdits : edits[path];
  for (const [before, after, count = 1] of replacements ?? []) {
    const matches = source.split(before);
    if (matches.length !== count + 1) {
      throw new Error(`${path}: expected ${count} occurrences of ${before}, found ${matches.length - 1}`);
    }
    source = matches.join(typeof after === 'function' ? after(ordinary) : after);
  }
  return path === 'lib/application.dart' ? projectHarmonyInput(source, { ordinary }) : source;
}

function read(path) {
  return readFileSync(join(root, path), 'utf8').replaceAll('\r\n', '\n');
}

export function checkDynamicColor(plugin) {
  const contract = ["'io.material.plugins/dynamic_color'", "invokeMethod<int>('getAccentColor')",
    "invokeMethod<List<dynamic>>('getCorePalette')"];
  if (contract.some(anchor => plugin.split(anchor).length !== 2)) {
    throw new Error('Review Harmony system color channel');
  }
}

export function checkInputs() {
  checkOwnership(projectionPaths);
  desktopWindowLimits(read('lib/common/window.dart'));
  checkDynamicColor(read('plugins/dynamic_color/lib/dynamic_color.dart'));
  checkOwnerClient(read('lib/core/api/core_client.dart'));
  adapt(coreWatch, read(coreWatch), { mode: 'owner-lab' });
  adapt(controller, read(controller), { mode: 'owner-lab' });
  checkBundleVersion(JSON.parse(read('ohos/AppScope/app.json5')).app, read('pubspec.yaml'));
  for (const file of Object.keys(edits)) {
    for (const ordinary of [false, true]) adapt(file, read(file), { ordinary });
  }
  const lock = read('pubspec.lock');
  const dart = read('plugins/native/lib/src/rust/frb_generated.dart');
  const bindings = read(`${rust}/src/frb_generated.rs`);
  const hash = dart.match(/int get rustContentHash => (-?\d+);/)?.[1];
  if (!dart.includes("stem: 'native',") || !dart.includes(`String get codegenVersion => '${bridgeVersion}';`) || !hash ||
      !bindings.includes(`FLUTTER_RUST_BRIDGE_CODEGEN_VERSION: &str = "${bridgeVersion}";`) ||
      !bindings.includes(`FLUTTER_RUST_BRIDGE_CODEGEN_CONTENT_HASH: i32 = ${hash};`)) {
    throw new Error('Review native library loader and generated Rust bindings');
  }
  if (/^  zxing2:/m.test(lock) || !/^sdks:$/m.test(lock)) throw new Error('Review CPF QR decoder lock placement');
  for (const [name, version] of [['sqlite3', '3.9.3'], ['material_ui', '1.12.0'], ['cupertino_ui', '1.1.7'],
    ['file_picker', '13.5.0'], ['file_picker_platform_interface', '4.4.0'],
    ['flutter_rust_bridge', bridgeVersion], ['url_launcher', '6.3.3'], ['url_launcher_platform_interface', '2.3.2']]) {
    const entry = lock.split(`\n  ${name}:\n`)[1]?.split(/\n  \w/)[0];
    if (!entry?.includes(`version: "${version}"`)) throw new Error(`Review ${name} compatibility for CPF`);
  }
}

export function checkBundleVersion(app, pubspec) {
  const version = pubspec.match(/^version:\s*(\S+)\s*$/m)?.[1];
  if (version !== app.versionName + '+' + app.versionCode) {
    throw new Error('Update AppScope/app.json5 to match pubspec.yaml before building.');
  }
}

export function checkResolution(resolved, mode = '') {
  const vpnOwner = mode === 'vpn-owner';
  const lock = read('pubspec.lock');
  const next = [...lock.matchAll(/^  (\w+):$/gm)].find(([, name]) => name > 'zxing2')?.[0] ?? 'sdks:';
  const expected = lock
    .replace(/^(  url_launcher_platform_interface:\n    dependency: )transitive$/m,
      mode ? '$&' : '$1"direct main"')
    .replace('\n' + next + '\n', mode ? '\n' + next + '\n' : `
  zxing2:
    dependency: "direct main"
    description:
      name: zxing2
      sha256: "2677c49a3b9ca9457cb1d294fd4bd5041cac6aab8cdb07b216ba4e98945c684f"
      url: "https://pub.dev"
    source: hosted
    version: "0.2.4"
${next}
`)
    .replace(/^  cupertino_ui:\n(?:    .*\n)+/m, '')
    .replace(/^  material_ui:\n(?:    .*\n)+/m, `  material_ui:
    dependency: "${vpnOwner ? 'direct main' : 'direct overridden'}"
    description:
      path: cpf_material
      relative: true
    source: path
    version: "1.12.0+cpf"
`);
  if (resolved.replaceAll('\r\n', '\n') !== expected) {
    throw new Error('Unexpected CPF dependency change. Compare the projected pubspec.lock with upstream.');
  }
}

function checkOwnership(paths) {
  for (const file of paths) {
    if (lstatSync(join(root, file), { throwIfNoEntry: false })) throw new Error('Upstream now owns ' + file);
  }
}

function loadSources(sources) {
  return Object.fromEntries(Object.entries(sources).map(([file, source]) =>
    [file, typeof source === 'function' ? source() : read(source)]));
}

function prepareSources(mode) {
  const additions = loadSources(projectionSources(mode));
  const overrides = {};
  if (mode === 'owner-lab' || mode === 'vpn-owner') {
    overrides[controller] = adapt(controller, read(controller), { mode });
    for (const name of ownerTests) {
      additions[nativeTests + '/observation_' + name + '.dart'] = read('ohos/test/owner/observation_' + name + '.dart.in');
    }
    if (mode === 'vpn-owner') {
      additions[nativeTests + '/vpn_owner_test.dart'] = read('ohos/test/owner/vpn_owner_test.dart.in');
    }
  }
  if (mode === 'vpn-check') {
    vpnCheck.prepareDevice(read, (file, content) => {
      if (Object.hasOwn(additions, file) || Object.hasOwn(overrides, file)) {
        throw new Error('Duplicate VPN check source: ' + file);
      }
      if (vpnCheckPaths.has(file)) additions[file] = content;
      else if (deviceEdits.has(file)) overrides[file] = content;
      else throw new Error('Unexpected VPN check source: ' + file);
    }, adapt);
    for (const file of [...vpnCheckPaths, ...deviceEdits]) {
      if (!Object.hasOwn(additions, file) && !Object.hasOwn(overrides, file)) {
        throw new Error('Missing VPN check source: ' + file);
      }
    }
  }
  return { additions, overrides };
}

function checkAddedSource(out, file, content) {
  const path = join(out, file);
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile() || !Buffer.from(content).equals(readFileSync(path))) {
    throw new Error('Frontend differs from adapter: ' + file);
  }
}

function projectsEdit(path, ordinary) {
  return Object.hasOwn(edits, path) && (ordinary ||
    !(ordinaryUi.has(path) || Object.hasOwn(editorEdits, path) || documentSources.includes(path)));
}

function sourceFiles(base, dir) {
  const path = join(base, dir);
  if (!lstatSync(path).isDirectory()) throw new Error('Unexpected source directory: ' + dir);
  return readdirSync(path, { withFileTypes: true }).flatMap(entry => {
    const file = dir + '/' + entry.name;
    if (entry.isDirectory()) return sourceFiles(base, file);
    if (!entry.isFile()) throw new Error('Unexpected source type: ' + file);
    return [file];
  });
}

function checkLocalizations(out) {
  const path = 'lib/l10n/l10n.dart';
  const actual = readFileSync(join(out, path));
  const upstream = readFileSync(join(root, path));
  if (upstream.equals(actual)) return;
  const generated = upstream.toString('utf8').replaceAll('\r\n', '\n')
    .replace('  /// GlobalMaterialLocalizations.delegates.',
      '  /// GlobalMaterialLocalizations.delegate, GlobalCupertinoLocalizations.delegate,\n' +
      '  /// and GlobalWidgetsLocalizations.delegate.')
    .replace('        ...GlobalMaterialLocalizations.delegates,',
      '        GlobalMaterialLocalizations.delegate,\n        GlobalCupertinoLocalizations.delegate,\n' +
      '        GlobalWidgetsLocalizations.delegate,');
  if (!Buffer.from(generated).equals(actual)) throw new Error('Unexpected CPF localization output: ' + path);
}

function checkSources(out, ordinary, paths, isEdited, additions = {}, mode = '') {
  const extra = Object.keys(additions);
  let total = 0;
  const adapted = [];
  checkOwnership(extra);
  for (const file of extra) checkAddedSource(out, file, additions[file]);
  function compare(path) {
    const file = path.replaceAll('\\', '/');
    const upstream = readFileSync(join(root, path));
    const expected = isEdited(file)
      ? Buffer.from(adapt(file, upstream.toString('utf8').replaceAll('\r\n', '\n'), { ordinary, mode }))
      : upstream;
    const actual = readFileSync(join(out, path));
    if (!expected.equals(actual)) {
      throw new Error(`Frontend differs from upstream: ${file}`);
    }
    total++;
    if (!upstream.equals(actual)) adapted.push(file);
  }
  for (const path of paths) {
    const source = join(root, path);
    if (lstatSync(source).isFile()) {
      compare(path);
      continue;
    }
    const target = join(out, path);
    const files = readdirSync(source, { recursive: true });
    const added = extra.filter(file => file.startsWith(path + '/')).length;
    if (files.length + added !== readdirSync(target, { recursive: true }).length) {
      throw new Error(`Unexpected file count in ${path}`);
    }
    for (const file of files) {
      if (lstatSync(join(source, file)).isFile()) compare(join(path, file));
    }
  }
  return { total, identical: total - adapted.length, adapted: adapted.sort() };
}

const frontendPaths = ['lib/common/layout.dart', 'lib/providers/app.dart', 'lib/providers/state/navigation.dart',
  'lib/views', 'lib/pages', 'lib/widgets', 'lib/ui', 'lib/features'];

export function checkFrontend(out, ordinary = false) {
  const report = checkSources(out, ordinary, frontendPaths, file =>
    Object.hasOwn(memoryEdits, file) || file === recordFeed ||
    (ordinary && ordinaryUi.has(file)));
  checkSources(out, ordinary, documentSources, () => ordinary);
  checkSources(out, ordinary, ['lib/common/recipe.dart'], () => true);
  const input = ['plugins/dynamic_color/lib', 'plugins/prism_ui/lib', 'plugins/prism_ui/shaders', 'plugins/prism_ui/pubspec.yaml',
    'lib/application.dart', 'lib/manager/app_manager.dart', 'lib/manager/theme_manager.dart'];
  checkSources(out, ordinary, input, file => Object.hasOwn(edits, file), loadSources(windowSources));
  return report;
}

export function checkEditor(out, ordinary) {
  if (existsSync(join(out, rust)) !== ordinary) throw new Error('Unexpected native editor projection');
  const paths = ['lib/main.dart', 'plugins/code_forge/lib', 'plugins/code_forge/pubspec.yaml', 'plugins/native/lib'];
  if (ordinary) paths.push(`${rust}/src`, `${rust}/Cargo.toml`, `${rust}/Cargo.lock`);
  checkSources(out, ordinary, paths, file => file === 'lib/main.dart' || (ordinary && Object.hasOwn(editorEdits, file)));
}

function write(path, content, flag = 'w') {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, { flag });
}

const scratch = ['.dart_tool', 'arb', 'assets', 'build', 'concord', 'cpf_material', 'lib', 'ohos', 'plugins',
  'shaders', 'l10n.yaml', 'lint.json', 'pubspec_overrides.yaml', 'pubspec.lock', 'pubspec.yaml', '.flutter-plugins-dependencies'];

function checkPath(path) {
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ||
      (existsSync(path) && realpathSync(path) !== path)) throw new Error(`Unexpected redirect: ${path}`);
  return path;
}

function clean(out) {
  const tests = checkPath(join(out, 'test'));
  const common = checkPath(join(tests, 'common'));
  rmSync(checkPath(join(out, nativeTests)), { recursive: true, force: true, maxRetries: 3 });
  rmSync(checkPath(join(common, 'link_test.dart')), { force: true });
  for (const name of scratch) {
    rmSync(checkPath(join(out, name)), { recursive: true, force: true, maxRetries: 3 });
  }
}

function project(out, mode) {
  checkInputs();
  const { additions, overrides } = prepareSources(mode);
  clean(out);
  function copy(path) {
    cpSync(join(root, path), join(out, path), { recursive: true });
  }
  for (const path of ['lib', 'assets', 'arb', 'shaders', 'pubspec.lock', 'l10n.yaml',
    'concord/assets/ca-certificates.crt']) copy(path);
  for (const plugin of ['native', 'prism_ui', 'setup', 'setup/setup_hooks', 'dynamic_color', 'code_forge']) {
    const dir = `plugins/${plugin}`;
    copy(`${dir}/pubspec.yaml`);
    for (const item of ['lib', 'hook', 'shaders', 'LICENSE', 'NOTICE']) {
      const path = `${dir}/${item}`;
      if (existsSync(join(root, path))) copy(path);
    }
  }
  const ordinary = !mode;
  if (ordinary) {
    copy(`${rust}/src`);
    copy(`${rust}/Cargo.lock`);
  }
  for (const path of Object.keys(edits)) {
    if (!projectsEdit(path, ordinary)) continue;
    if (Object.hasOwn(overrides, path)) continue;
    write(join(out, path), adapt(path, read(path), { ordinary }));
  }
  for (const [path, content] of Object.entries(overrides)) write(join(out, path), content);
  for (const [path, content] of Object.entries(additions)) write(join(out, path), content, 'wx');
  if (mode === 'owner-lab' || mode === 'vpn-owner') {
    write(join(out, nativeTests, 'helpers/test_app.dart'), read('test/helpers/test_app.dart'));
    write(join(out, coreWatch), adapt(coreWatch, read(coreWatch), { mode }));
    if (mode === 'vpn-owner') {
      const spec = adapt('pubspec.yaml', read('pubspec.yaml'));
      if (!/^dependencies:$/m.test(spec) || /^  material_ui:/m.test(spec)) throw new Error('Review VPN owner dependencies');
      write(join(out, 'pubspec.yaml'), spec.replace(/^dependencies:$/m, 'dependencies:\n  material_ui: 1.12.0'));
    }
  }
  write(join(out, 'build/desktop_test.dart'), read('ohos/test/desktop_test.dart.in'));
  write(join(out, 'build/input_controls_test.dart'), read('ohos/test/input_controls_test.dart.in'));
  write(join(out, 'build/selection_test.dart'), read('ohos/test/selection_test.dart.in'));
  if (ordinary) {
    copy('test/common/link_test.dart');
    for (const file of ['plugins/code_forge', 'helpers/host_scaffold.dart', 'helpers/glyph_finders.dart',
      'helpers/app_paths.dart', 'helpers/database.dart', 'helpers/preferences.dart', 'helpers/module_reads.dart',
      'helpers/core_mocks.dart', 'views/backup_and_restore_test.dart', 'providers/backup_action_test.dart',
      'providers/backup_restore_test.dart', 'database/backup_task_test.dart',
      'helpers/test_app.dart', 'helpers/test_profiles.dart', 'pages/editor_test.dart', 'pages/editor_load_test.dart',
      'pages/editor_keyboard_test.dart', 'common/system_fonts_test.dart', 'views/theme_test.dart',
      'common/filter_test.dart', 'features/record_feed_view_test.dart', 'features/http_request_feed_test.dart',
      'features/connection_rows_test.dart', 'features/connection_rows_presentation_test.dart']) {
      cpSync(join(root, 'test', file), join(out, nativeTests, file), { recursive: true });
    }
    write(join(out, nativeTests, 'editor_test.dart'), read('ohos/test/editor_test.dart.in'));
    write(join(out, nativeTests, 'backup_bytes_test.dart'), read('ohos/test/backup_bytes_test.dart.in'));
    write(join(out, nativeTests, 'input_test.dart'), read('ohos/test/input_test.dart.in'));
    write(join(out, nativeTests, 'log_export_test.dart'), read('ohos/test/log_export_test.dart.in'));
    write(join(out, nativeTests, 'profile_export_test.dart'), read('ohos/test/profile_export_test.dart.in'));
    write(join(out, nativeTests, 'startup_settings_test.dart'), read('ohos/test/startup_settings_test.dart.in'));
    write(join(out, nativeTests, 'window_close_test.dart'), read('ohos/test/window_close_test.dart.in'));
    write(join(out, 'build/qr_test.dart'), read('ohos/test/qr_test.dart.in'));
    write(join(out, 'build/public_links_test.dart'), read('ohos/test/public_links_test.dart.in'));
  }
  for (const name of ['test_app', 'test_profiles']) {
    write(join(out, `build/helpers/${name}.dart`), read(`test/helpers/${name}.dart`));
  }
  write(join(out, 'cpf_material/lib/material_ui.dart'), "export 'package:flutter/material.dart';\n");
  write(join(out, 'cpf_material/pubspec.yaml'), `name: material_ui
publish_to: none
version: 1.12.0+cpf
environment:
  sdk: ^3.14.0
dependencies:
  flutter:
    sdk: flutter
`);
  write(join(out, 'pubspec_overrides.yaml'), 'dependency_overrides:\n  material_ui:\n    path: cpf_material\n');
}

export function desktopWindowLimits(source) {
  const call = /^\s*await desktopWindow\.setMinimumSize\(const Size\(([1-9]\d*), ([1-9]\d*)\)\);$/m.exec(source);
  if (!call || source.split('desktopWindow.setMinimumSize(').length !== 2) {
    throw new Error('Review the upstream desktop window minimum in lib/common/window.dart');
  }
  return { minWindowWidth: Number(call[1]), minWindowHeight: Number(call[2]) };
}

export function profileLinkSkill() {
  return {
    actions: ['ohos.want.action.viewData'], entities: ['entity.system.browsable'],
    uris: ['clash', 'clashmeta', 'flclash'].map(scheme => ({ scheme, host: 'install-config' })),
  };
}

function checkAppSources(out, ordinary, additions, overrides) {
  const upstream = sourceFiles(root, 'lib');
  const expected = new Set([...upstream, ...Object.keys(additions).filter(file => file.startsWith('lib/'))]);
  for (const file of sourceFiles(out, 'lib')) {
    if (!expected.delete(file)) throw new Error('Unexpected app source: ' + file);
  }
  if (expected.size) throw new Error('Missing app source: ' + expected.values().next().value);
  const remaining = upstream.filter(file => !Object.hasOwn(overrides, file) && file !== 'lib/l10n/l10n.dart' &&
    !file.startsWith('lib/core/api/') && !frontendPaths.some(path => file === path || file.startsWith(path + '/')));
  checkSources(out, ordinary, [...remaining, 'arb', 'l10n.yaml'], file => projectsEdit(file, ordinary));
  checkLocalizations(out);
}

export function verifyProjection(out, mode = '') {
  checkOwnership(projectionPaths);
  const { additions, overrides } = prepareSources(mode);
  for (const file of projectionPaths) {
    if (!Object.hasOwn(additions, file) && lstatSync(join(out, file), { throwIfNoEntry: false })) {
      throw new Error('Unexpected projection source: ' + file);
    }
  }
  for (const [file, content] of Object.entries({ ...additions, ...overrides })) {
    if (!Object.hasOwn(windowSources, file)) checkAddedSource(out, file, content);
  }
  if (mode === 'vpn-owner') {
    checkAddedSource(out, nativeTests + '/vpn_owner_test.dart', read('ohos/test/owner/vpn_owner_test.dart.in').replaceAll('\r\n', '\n'));
  }
  checkResolution(readFileSync(join(out, 'pubspec.lock'), 'utf8'), mode);
  const owner = mode === 'owner-lab' || mode === 'vpn-owner';
  checkSources(out, false, ['lib/core/api'], file => file === coreWatch && owner, {}, mode);
  const report = checkFrontend(out, !mode);
  checkEditor(out, !mode);
  checkAppSources(out, !mode, additions, overrides);
  return report;
}

async function host(out, target, mode, device) {
  const lab = mode === 'tunnel-lab';
  const vpnOwner = mode === 'vpn-owner';
  const owner = mode === 'owner-lab' || vpnOwner;
  verifyProjection(out, mode);
  const dir = join(out, 'ohos');
  const assets = join(out, 'build/ohos/flutter_assets');
  const manifest = JSON.parse(readFileSync(join(assets, 'NativeAssetsManifest.json'), 'utf8'));
  const key = `ohos_${target}`;
  const sqlite = manifest['native-assets'][key]?.['package:sqlite3/src/ffi/libsqlite3.g.dart'];
  if (JSON.stringify(sqlite) !== '["system","libflclash_sqlite3.so"]') throw new Error(`Invalid ${key} SQLite mapping`);
  const main = 'entry/src/main';
  if (existsSync(dir)) throw new Error('Generate a fresh Flutter projection before staging the host');
  function copy(from, to = from) {
    cpSync(join(root, from), join(dir, to), { recursive: true });
  }
  for (const path of ['build-profile.json5', 'hvigorfile.ts', 'hvigor/hvigor-config.json5',
    'oh-package.json5', 'entry/build-profile.json5', 'AppScope/resources/base/profile/configuration.json',
    `${main}/resources/base/profile/main_pages.json`, `${main}/resources/base/element/color.json`,
    `${main}/resources/dark/element/color.json`]) copy(`ohos/${path}`, path);
  const dependencies = { '@ohos/flutter_ohos': 'file:../flutter.har' };
  if (device) {
    vpnCheck.deviceHost(copy, (name, content) => write(join(dir, name), content), dependencies);
  } else if (owner) {
    const { ownerHost } = await import('../test/owner/project.mjs');
    ownerHost(copy, (name, content) => write(join(dir, name), content), dependencies, vpnOwner);
  } else if (lab) {
    for (const name of ['EntryAbility', 'TunnelPeer']) {
      copy(`ohos/test/tunnel/${name}.ets`, `${main}/ets/entryability/${name}.ets`);
    }
    const peer = 'libflclash_peer.so';
    const types = join(dir, 'native', peer);
    write(join(types, 'oh-package.json5'), JSON.stringify({ name: peer, version: '1.0.0', types: './index.d.ts' }));
    write(join(types, 'index.d.ts'), 'export const serve: (params: string) => void;\n');
    dependencies[peer] = `file:../native/${peer}`;
  } else {
    copy('ohos/flutter/EntryAbility.ets', `${main}/ets/entryability/SharedEntry.ets`);
    copy('ohos/flutter/ProfileLinkEntry.ets', `${main}/ets/entryability/EntryAbility.ets`);
    for (const name of ['Documents', 'NetworkEvents', 'ProfileQr', 'PublicLinks']) {
      copy(`ohos/flutter/${name}.ets`, `${main}/ets/entryability/${name}.ets`);
    }
  }
  copy('ohos/flutter/Index.ets', `${main}/ets/pages/Index.ets`);
  copy('android/app/src/main/ic_launcher-playstore.png', 'AppScope/resources/base/media/app_icon.png');
  copy('assets/images/icon.png', `${main}/resources/base/media/glyph.png`);
  const bundle = JSON.parse(read('ohos/AppScope/app.json5'));
  checkBundleVersion(bundle.app, readFileSync(join(out, 'pubspec.yaml'), 'utf8'));
  const [id, label] = {
    'vpn-owner': ['vpncheck', 'VPN Owner'],
    'vpn-check': ['vpncheck', 'VPN Check'], 'owner-lab': ['ownerlab', 'Owner Lab'],
    'tunnel-lab': ['tunnellab', 'Tunnel Lab'], '': ['flutterlab', 'Flutter Dev'],
  }[mode];
  bundle.app.bundleName = 'org.flclash.harmony.' + id;
  const module = JSON.parse(read(`ohos/${main}/module.json5`));
  if (!device && !vpnOwner) delete module.module.extensionAbilities;
  if (!mode || vpnOwner) module.module.requestPermissions.push({ name: 'ohos.permission.GET_NETWORK_INFO' });
  if (lab || mode === 'owner-lab') module.module.deviceTypes = ['2in1'];
  if (!mode) {
    const ability = module.module.abilities[0];
    Object.assign(ability, desktopWindowLimits(read('lib/common/window.dart')));
    ability.skills.push(profileLinkSkill());
  }
  write(join(dir, 'AppScope/app.json5'), JSON.stringify(bundle));
  write(join(dir, `${main}/module.json5`), JSON.stringify(module));
  write(join(dir, 'AppScope/resources/base/element/string.json'),
    JSON.stringify({ string: [{ name: 'app_name', value: 'FlClash ' + label }] }));
  write(join(dir, 'entry/hvigorfile.ts'), `import { hapTasks } from '@ohos/hvigor-ohos-plugin';
export default { system: hapTasks, plugins: [] };
`);
  write(join(dir, 'entry/oh-package.json5'), JSON.stringify({ name: 'entry', version: '1.0.0',
    dependencies }));
  cpSync(assets, join(dir, main, 'resources/rawfile/flutter_assets'), { recursive: true });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , step, target, mode = ''] = process.argv;
  if (process.argv.length > 5) throw new Error('Select only one projection mode');
  if (mode === 'vpn-check' && target !== 'arm64') throw new Error('Expected arm64 for the VPN device check');
  const device = mode === 'vpn-check';
  if (mode === 'vpn-owner' && target !== 'arm64') throw new Error('Expected arm64 for the VPN owner');
  if (mode && !device && mode !== 'vpn-owner' && (!['owner-lab', 'tunnel-lab'].includes(mode) || target !== 'x64')) {
    throw new Error('Expected x64 for the isolated simulator labs');
  }
  if (!['x64', 'arm64'].includes(target)) throw new Error('Expected x64 or arm64');
  let out = realpathSync(root);
  for (const name of ['build', 'ohos-flutter', target]) {
    out = checkPath(join(out, name));
  }
  if (step === 'project') project(out, mode);
  else if (step === 'verify') {
    const report = verifyProjection(out, mode);
    console.log(JSON.stringify({ mode: mode || 'ordinary', frontend: report }));
  }
  else if (step === 'host') await host(out, target, mode, device);
  else if (step === 'clean') clean(out);
  else throw new Error('Expected project, verify, host or clean');
}
