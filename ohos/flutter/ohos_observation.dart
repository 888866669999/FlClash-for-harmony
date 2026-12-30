import 'dart:async';
import 'dart:convert';

import 'package:fl_clash/core/api/errors.dart';
import 'package:fl_clash/core/api/frame_channel.dart';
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
  Future<bool>? _hostDisconnect;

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
      final disconnect = _hostDisconnect;
      if (disconnect != null) {
        if (!await disconnect || _revision != revision) {
          throw StateError('Observation cannot reopen');
        }
        _hostDisconnect = null;
      }
      final reply = await _host.invokeMethod<String>('observe');
      if (_revision != revision || reply != 'attached') {
        throw StateError('Observation not attached');
      }
      _largestFrameBytes = 0;
      _active = revision;
      _events.add(ChannelConnected(revision));
      unawaited(_read(revision));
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
      _lost(revision, 'Observation write queue full');
      _hostDisconnect = _disconnectHost();
      throw StateError('Unable to queue observation');
    }
    ++_pending;
    unawaited(_write(message, revision));
  }

  Future<bool> _disconnectHost() async {
    try {
      await _host
          .invokeMethod<void>('disconnect')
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

  void _disconnect(CoreMethodException? error) {
    ++_revision;
    final revision = _active;
    _active = null;
    _pending = 0;
    if (revision != null) {
      _events.add(ChannelDisconnected(revision, error: error));
    }
  }

  @override
  Future<void> close() async {
    if (_closed) return;
    _closed = true;
    disconnect();
    await _events.close();
    await _frames.close();
  }
}
