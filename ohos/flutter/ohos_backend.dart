import 'dart:async';
import 'dart:ffi';
import 'dart:isolate';
import 'dart:io';

import 'package:fl_clash/common/common.dart';
import 'package:fl_clash/core/api/channels/ffi_channel.dart';
import 'package:fl_clash/core/api/core_client.dart';
import 'package:fl_clash/core/api/frame_channel.dart';
import 'package:fl_clash/core/api/rpc_core_api.dart';
import 'package:fl_clash/core/core.dart';

import 'ohos_tunnel.dart';

Future<void> _startLocalCore(void Function(DynamicLibrary)? resourceHost) =>
    Isolate.run(() {
      if (!developerBuild || Platform.operatingSystem != 'ohos') {
        throw UnsupportedError('Not a HarmonyOS developer build');
      }
      final library = DynamicLibrary.open('libconcord.so');
      final start = library.lookupFunction<Int32 Function(), int Function()>(
        'concord_start',
      );
      if (start() != 0) throw StateError('Concord startup failed');
      resourceHost?.call(library);
    });

final class HarmonyBackend extends CoreBackend {
  final SessionFrameChannel _channel;
  final Future<void> Function() _start;
  final bool _resourcesOnly;
  final _crashes = StreamController<String>.broadcast();
  late final StreamSubscription<ChannelEvent> _events;
  late final _client = CoreClient(_channel);
  int? _active;
  int? _opening;
  int _tunnelRevision = 0;
  HarmonyTunnel? _tunnel;
  bool _uncertain = false;
  int _revision = 0;
  Future<void> _tail = Future.value();
  Future<CoreLifecycleResult>? _closing;

  HarmonyBackend({
    SessionFrameChannel? channel,
    Future<void> Function()? start,
    void Function(DynamicLibrary)? resourceHost,
  }) : _channel = channel ?? FfiFrameChannel(),
       _resourcesOnly = resourceHost != null,
       _start = start ?? (() => _startLocalCore(resourceHost)) {
    _events = _channel.events.listen((event) {
      if (event is ChannelDisconnected && event.generation == _active) {
        _active = null;
        if (_tunnel != null) {
          unawaited(stopTunnel().catchError((Object _) {}));
        }
        _crashes.add(currentAppLocalizations.coreUnavailableTip);
      }
    });
  }

  @override
  late final CoreApi api = RpcCoreApi(_client);

  @override
  int get lifecycleRevision => _revision;

  @override
  Stream<String> get crashes => _crashes.stream;

  @override
  Future<CoreLifecycleResult> start() => _connect(replace: false);

  @override
  Future<CoreLifecycleResult> restart() => _connect(replace: true);

  Future<T> _enqueue<T>(Future<T> Function() action) {
    final operation = _tail.then((_) => action());
    _tail = operation.then<void>((_) {}, onError: (Object _) {});
    return operation;
  }

  void _interrupt() {
    ++_tunnelRevision;
    _tunnel?.cancel();
    if (_opening != null && _opening == _channel.generation) _disconnect();
  }

  bool Function() captureTunnelIntent() {
    final revision = _tunnelRevision;
    final generation = _active;
    return () =>
        _closing == null &&
        !_uncertain &&
        revision == _tunnelRevision &&
        generation != null &&
        generation == _active &&
        generation == _channel.generation;
  }

  Future<void> startTunnel(TunnelPort port) {
    if (_resourcesOnly) {
      return Future.error(UnsupportedError('Resource host cannot start a VPN'));
    }
    if (_closing != null) return Future.error(StateError('Core closed'));
    final current = captureTunnelIntent();
    final generation = _active;
    return _enqueue(() async {
      bool connected() =>
          generation != null &&
          generation == _active &&
          generation == _channel.generation;
      if (generation == null || !current() || _tunnel != null) {
        throw StateError('No idle HarmonyOS session');
      }
      final tunnel = _tunnel = HarmonyTunnel(
        _client,
        generation,
        port,
        connected,
      );
      try {
        await tunnel.start();
      } catch (_) {
        await _release();
        rethrow;
      }
    });
  }

  Future<void> stopTunnel() {
    if (_closing != null) return _closing!.then((_) {});
    ++_tunnelRevision;
    _tunnel?.cancel();
    return _enqueue(_release);
  }

  Future<void> _release() async {
    final tunnel = _tunnel;
    _tunnel = null;
    if (tunnel != null) {
      _uncertain = !await tunnel.stop();
    }
    if (_uncertain) throw StateError('Tunnel cleanup unconfirmed');
  }

  void _disconnect() {
    _opening = null;
    _active = null;
    _channel.disconnect();
  }

  Future<CoreLifecycleResult> _connect({required bool replace}) {
    if (_closing != null) return Future.error(StateError('Core closed'));
    if (replace || _opening != null) _interrupt();
    final revision = ++_revision;
    return _enqueue(() async {
      CoreLifecycleResult result(CoreLifecycleOutcome outcome) =>
          CoreLifecycleResult(revision: revision, outcome: outcome);
      if (revision != _revision) return result(CoreLifecycleOutcome.superseded);
      if (_uncertain) throw StateError('Tunnel cleanup unconfirmed');
      if (!replace &&
          _tunnel?.cancelled != true &&
          _active != null &&
          _active == _channel.generation) {
        return result(CoreLifecycleOutcome.coalesced);
      }
      await _release();
      if (revision != _revision) return result(CoreLifecycleOutcome.superseded);
      _disconnect();
      try {
        await _start();
        if (revision != _revision) {
          return result(CoreLifecycleOutcome.superseded);
        }
        _channel.connect();
        final generation = _opening = _channel.generation;
        final hello = await _client.ready();
        _opening = null;
        if (hello.protocol != 1 ||
            hello.os != 'ohos' ||
            hello.privileged ||
            generation == null ||
            generation != _channel.generation) {
          throw StateError('Unexpected HarmonyOS core session');
        }
        if (revision != _revision) {
          _disconnect();
          return result(CoreLifecycleOutcome.superseded);
        }
        validateHarmonyCore(hello);
        _active = generation;
        return result(CoreLifecycleOutcome.applied);
      } catch (_) {
        _disconnect();
        if (revision != _revision) {
          return result(CoreLifecycleOutcome.superseded);
        }
        rethrow;
      }
    });
  }

  @override
  Future<CoreLifecycleResult> close() => _closing ??= _close(++_revision);

  Future<CoreLifecycleResult> _close(int revision) async {
    _interrupt();
    await _tail;
    try {
      await _release();
    } finally {
      _disconnect();
      await _events.cancel();
      await _client.close();
      await _channel.close();
      await _crashes.close();
    }
    return CoreLifecycleResult(
      revision: revision,
      outcome: CoreLifecycleOutcome.applied,
    );
  }
}
