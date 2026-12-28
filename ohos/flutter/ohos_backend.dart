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

// The isolated Developer bundle has no VPN extension or socket protector.
Future<void> _startLocalCore() => Isolate.run(() {
  if (!developerBuild || Platform.operatingSystem != 'ohos') {
    throw UnsupportedError('Not an offline HarmonyOS developer build');
  }
  final library = DynamicLibrary.open('libconcord.so');
  final start = library.lookupFunction<Int32 Function(), int Function()>(
    'concord_start',
  );
  if (start() != 0) throw StateError('Concord startup failed');
});

final class HarmonyBackend extends CoreBackend {
  final SessionFrameChannel _channel;
  final Future<void> Function() _start;
  final _crashes = StreamController<String>.broadcast();
  late final StreamSubscription<ChannelEvent> _events;
  late final _client = CoreClient(_channel);
  int? _active;
  int _revision = 0;
  Future<void> _tail = Future.value();
  Future<CoreLifecycleResult>? _closing;

  HarmonyBackend({SessionFrameChannel? channel, Future<void> Function()? start})
    : _channel = channel ?? FfiFrameChannel(),
      _start = start ?? _startLocalCore {
    _events = _channel.events.listen((event) {
      if (event is ChannelDisconnected && event.generation == _active) {
        _active = null;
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

  void _disconnect() {
    _active = null;
    _channel.disconnect();
  }

  Future<CoreLifecycleResult> _connect({required bool replace}) {
    if (_closing != null) return Future.error(StateError('Core closed'));
    final revision = ++_revision;
    final operation = _tail.then((_) async {
      CoreLifecycleResult result(CoreLifecycleOutcome outcome) =>
          CoreLifecycleResult(revision: revision, outcome: outcome);
      if (revision != _revision) return result(CoreLifecycleOutcome.superseded);
      if (!replace && _active != null && _active == _channel.generation) {
        return result(CoreLifecycleOutcome.coalesced);
      }
      _disconnect();
      try {
        await _start();
        if (revision != _revision) {
          return result(CoreLifecycleOutcome.superseded);
        }
        _channel.connect();
        final generation = _channel.generation;
        final hello = await _client.ready();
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
    _tail = operation.then<void>((_) {}, onError: (Object _) {});
    return operation;
  }

  @override
  Future<CoreLifecycleResult> close() => _closing ??= _close(++_revision);

  Future<CoreLifecycleResult> _close(int revision) async {
    await _tail;
    _disconnect();
    await _events.cancel();
    await _client.close();
    await _channel.close();
    await _crashes.close();
    return CoreLifecycleResult(
      revision: revision,
      outcome: CoreLifecycleOutcome.applied,
    );
  }
}
