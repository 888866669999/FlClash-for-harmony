import 'dart:async';
import 'dart:convert';

import 'package:fl_clash/core/api/core_client.dart';
import 'package:fl_clash/core/api/dto.dart';
import 'package:fl_clash/core/api/errors.dart';
import 'package:fl_clash/core/api/frame_channel.dart';
import 'package:fl_clash/core/api/rpc_core_api.dart';
import 'package:fl_clash/core/backend.dart';
import 'package:fl_clash/core/desktop/model.dart';
import 'package:flutter/services.dart';

final class HarmonyObservationChannel implements TargetedFrameChannel {
  static const _maxFrameBytes = 4 * 1024 * 1024;

  final MethodChannel _host;
  final _frames = StreamController<Uint8List>.broadcast();
  final _events = StreamController<ChannelEvent>.broadcast();
  int _revision = 0;
  bool _opening = false;
  bool _closed = false;
  int? _active;
  int _pending = 0;
  int _largestFrameBytes = 0;
  Future<bool>? _hostRelease;

  HarmonyObservationChannel(this._host);

  int get largestFrameBytes => _largestFrameBytes;

  @override
  int? get generation => _active;

  @override
  Stream<Uint8List> get frames => _frames.stream;

  @override
  Stream<ChannelEvent> get events => _events.stream;

  Future<void> attach() async {
    if (_closed || _opening || _active != null) {
      throw StateError('Observation channel unavailable');
    }
    final revision = ++_revision;
    _opening = true;
    try {
      final release = _hostRelease;
      if (release != null) {
        if (!await release || _revision != revision) {
          throw StateError('Observation cannot reopen');
        }
        _hostRelease = null;
      }
      final reply = await _host.invokeMethod<String>('observe');
      if (_revision != revision || reply != 'attached') {
        throw StateError('Observation not attached');
      }
      _largestFrameBytes = 0;
      _active = revision;
      _events.add(ChannelConnected(revision));
      unawaited(_read(revision));
    } catch (_) {
      _hostRelease ??= _releaseHost('endObservation');
      rethrow;
    } finally {
      _opening = false;
    }
  }

  Future<void> _read(int revision) async {
    try {
      while (_active == revision) {
        final frame = await _host.invokeMethod<Uint8List>('readFrame');
        if (_active != revision) return;
        if (frame == null || frame.isEmpty || frame.length > _maxFrameBytes) {
          _lost(revision, 'Invalid observation frame');
          return;
        }
        if (frame.length > _largestFrameBytes) {
          _largestFrameBytes = frame.length;
        }
        _frames.add(frame);
      }
    } catch (_) {
      _lost(revision, 'Observation read failed');
    }
  }

  @override
  Future<int> waitUntilConnected(Duration timeout) async {
    final current = _active;
    if (current == null) throw StateError('Observation not connected');
    return current;
  }

  @override
  bool sendTo(List<int> frame, int generation) {
    if (_active != generation) return false;
    send(frame);
    return true;
  }

  @override
  void send(List<int> frame) {
    final revision = _active;
    if (revision == null || frame.isEmpty || frame.length > 1024) {
      throw StateError('Unable to queue observation');
    }
    final message = utf8.decode(frame);
    if (_pending >= 32) {
      // A dropped cancel or credit would leave the peer's watches alive.
      _hostRelease = _releaseHost('disconnect');
      _lost(revision, 'Observation write queue full');
      throw StateError('Unable to queue observation');
    }
    ++_pending;
    unawaited(_write(message, revision));
  }

  Future<bool> _releaseHost(String method) async {
    try {
      await _host
          .invokeMethod<void>(method)
          .timeout(const Duration(seconds: 6));
      return true;
    } catch (_) {
      return false;
    }
  }

  Future<void> _write(String message, int revision) async {
    try {
      await _host.invokeMethod<void>('writeFrame', {'frame': message});
    } catch (_) {
      _lost(revision, 'Observation write failed');
    } finally {
      if (_active == revision) --_pending;
    }
  }

  void _lost(int revision, String message) {
    if (_active != revision) return;
    _disconnect(
      CoreMethodException(code: 'transport_disconnected', message: message),
    );
  }

  void disconnect() => _disconnect(null);

  Future<void> detach() async {
    disconnect();
    if (await _hostRelease != true) {
      throw StateError('Owner observation release unconfirmed');
    }
  }

  void _disconnect(CoreMethodException? error) {
    ++_revision;
    final revision = _active;
    _active = null;
    _pending = 0;
    if (revision != null || _opening) {
      _hostRelease ??= _releaseHost('endObservation');
    }
    if (revision != null) {
      _events.add(ChannelDisconnected(revision, error: error));
    }
  }

  @override
  Future<void> close() async {
    if (_closed) return;
    _closed = true;
    disconnect();
    await _hostRelease;
    await _events.close();
    await _frames.close();
  }
}

Future<HelloResult> verifyOwner(CoreClient client) async {
  final hello = await client.ready();
  if (client.readyGeneration == null ||
      hello.os != 'ohos' ||
      hello.protocol != 1 ||
      hello.privileged ||
      hello.engine.state != EngineState.running ||
      hello.engine.faults.isNotEmpty ||
      !hello.platformCapabilities.contains('tun.inherited') ||
      !hello.platformCapabilities.contains('host.protect')) {
    throw StateError('Unexpected remote owner');
  }
  return hello;
}

// One controller owns one observation. Only the host owns the engine.
final class AttachedOwner extends CoreBackend {
  AttachedOwner(MethodChannel host)
    : _channel = HarmonyObservationChannel(host);

  final HarmonyObservationChannel _channel;
  late final _client = CoreClient(_channel);
  late final _api = RpcCoreApi(_client);
  Future<void>? _opening;
  bool _verified = false;
  Future<void>? _closing;
  int _revision = 0;

  @override
  int get lifecycleRevision => _revision;

  @override
  RpcCoreApi get api {
    if (!_verified || _closing != null || _client.readyGeneration == null) {
      throw StateError('Owner observation not active');
    }
    return _api;
  }

  int get largestFrameBytes => _channel.largestFrameBytes;

  Future<void> _open() async {
    await _channel.attach();
    try {
      await verifyOwner(_client);
      _verified = true;
    } catch (_) {
      _channel.disconnect();
      rethrow;
    }
  }

  @override
  Future<CoreLifecycleResult> start() async {
    if (_closing != null) throw StateError('Owner observation closed');
    final first = _opening == null;
    final revision = first ? ++_revision : _revision;
    try {
      await (_opening ??= _open());
      if (_closing == null && _client.readyGeneration == null) {
        throw StateError('Owner observation lost');
      }
    } catch (_) {
      if (_closing == null) rethrow;
    }
    return CoreLifecycleResult(
      revision: revision,
      outcome: _closing != null
          ? CoreLifecycleOutcome.superseded
          : first
          ? CoreLifecycleOutcome.applied
          : CoreLifecycleOutcome.coalesced,
    );
  }

  @override
  Future<CoreLifecycleResult> restart() async =>
      throw UnsupportedError('The owner is read-only');

  Future<void> _release() async {
    ++_revision;
    await _client.close();
    await _channel.close();
  }

  @override
  Future<CoreLifecycleResult> close() async {
    final first = _closing == null;
    await (_closing ??= _release());
    return CoreLifecycleResult(
      revision: _revision,
      outcome: first
          ? CoreLifecycleOutcome.applied
          : CoreLifecycleOutcome.coalesced,
    );
  }
}
