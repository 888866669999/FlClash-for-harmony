export const coreWatch = 'lib/core/api/core_watch.dart';
export const controller = 'lib/core/controller.dart';
export const ownerControllerEdits = [
  ["import 'dart:io';", "import 'dart:io';\nimport 'ohos_observation.dart';"],
  [`  static CoreController? _instance;

  factory CoreController() {
    return _instance ??= CoreController._(
      system.isAndroid ? coreLib! : coreService!,
    );
  }`, `  factory CoreController() => throw StateError('Expected an attached owner');

  factory CoreController.owner(AttachedOwner owner) => CoreController._(owner);`],
  [`  Future<void> init(int version) async {
    await ensureHomeDir();
    await initGeo();
    await api.init(home: await appPath.homeDirPath, sdkInt: version);
  }`, `  Future<void> init(int version) async =>
      throw UnsupportedError('The owner is read-only');`],
];
export const ownerTests = ['test', 'fixture', 'channel', 'dashboard', 'manager', 'widgets'];

export function projectOwnerClient(copy, write, dependencies) {
  const dest = 'entry/src/main/ets';
  for (const name of ['OwnerLink', 'OwnerConnection']) {
    copy('ohos/flutter/vpn/' + name + '.ets', dest + '/entryability/' + name + '.ets');
  }
  for (const name of ['ControlProtocol', 'TunnelCoordinator', 'TunnelSnapshot']) {
    const file = dest + '/service/' + name + '.ets';
    copy('ohos/' + file, file);
  }
  const name = 'libflclash_client.so';
  const dir = 'native/' + name;
  copy('ohos/native/types/libflclash_client/index.d.ts', dir + '/index.d.ts');
  write(dir + '/oh-package.json5', JSON.stringify({ name, version: '1.0.0', types: './index.d.ts' }));
  dependencies[name] = 'file:../' + dir;
}

export function checkOwnerClient(source) {
  const abandon = source.match(/  void _abandon\(int id, Object error\) \{([^]*?)\n  \}/)?.[1];
  if (!source.includes('const _initialCredit = 4;') ||
      !source.includes('_abandon(id, TimeoutException(') ||
      !abandon?.includes('_pending.remove(id)') || !abandon.includes("_notify('\\$/cancel', {'id': id});") ||
      !abandon.includes('pending.completer.completeError(error);')) {
    throw new Error('Review owner watch credit and cancellation in lib/core/api/core_client.dart');
  }
}

const watchClass = 'final class _Watch<S, E> {';
const publish = '    _controller.add(WatchFrame(snapshot: opened.snapshot, resynced: resynced));';
const cancel = "_client._notify(r'$/cancel', {'id': id});";
export const ownerWatchEdits = [
  [watchClass, `extension OwnerObservation on CoreClient {
  // asyncMap pauses the proxy watch until its worker result is published.
  Future<void>? get ownerWatchProgress {
    for (final watch in _watches) {
      if (watch._sub == null || watch._paused) {
        return (watch._progress ??= Completer<void>()).future;
      }
    }
    return null;
  }
}

${watchClass}
  Completer<void>? _progress;

  void _signalProgress() {
    _progress?.complete();
    _progress = null;
  }
`],
  [`    if (!_active || _requestId != requestId) {
      _client._notify(r'$/cancel', {'id': requestId});
      return;
    }`, `    if (!_active || _requestId != requestId) return;
    if (opened.snapshot == null && const {
      'engine.state', 'connection.watch', 'traffic.watch', 'proxy.watch',
    }.contains(_method)) {
      throw const FormatException('Missing owner snapshot');
    }`],
  [publish, publish + '\n    _signalProgress();'],
  ['  void _resume() {\n    _paused = false;', '  void _resume() {\n    _paused = false;\n    _signalProgress();'],
  ['  void _detach() {', '  void _detach() {\n    _signalProgress();'],
  ['if (_requestId case final id?) {', 'if (_requestId case final id? when error is! TimeoutException) {'],
  [`    final id = _requestId;
    if (id != null) {
      ${cancel}
    }`, `    final id = _requestId;
    if (id != null) {
      if (_client._pending.containsKey(id)) {
        _client._abandon(id, CoreClient._cancelled(_method));
      } else {
        ${cancel}
      }
    }`],
];
