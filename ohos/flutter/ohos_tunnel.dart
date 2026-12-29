import 'dart:async';

import 'package:fl_clash/core/api/core_client.dart';
import 'package:fl_clash/core/api/dto.dart';

const harmonyCapabilities = {'tun.inherited', 'host.protect'};
const harmonyMethods = {
  'core.init',
  'core.capabilities',
  'config.apply',
  'config.general',
  'core.stats',
  'network.update',
  'engine.state',
  'engine.start',
  'engine.stop',
  'tun.start',
  'tun.stop',
};

void validateHarmonyCore(HelloResult hello) {
  if (!harmonyCapabilities.every(hello.platformCapabilities.contains) ||
      !harmonyMethods.every(hello.methods.contains) ||
      !const {
        EngineState.created,
        EngineState.initialized,
        EngineState.configured,
      }.contains(hello.engine.state) ||
      hello.engine.faults.isNotEmpty) {
    throw StateError('Incompatible or busy HarmonyOS core');
  }
}

typedef InheritedTunnel = ({
  int handle,
  int mtu,
  List<String> address,
  List<String> dns,
});

abstract interface class TunnelPort {
  Future<void> ensureCurrent();
  Future<InheritedTunnel> acquire();
  Future<void> verify();
  Future<void> release();
}

final class HarmonyTunnel {
  static const _timeout = Duration(seconds: 5);
  final CoreClient _client;
  final int _generation;
  final TunnelPort _port;
  final bool Function() _connected;
  bool _cancelled = false;
  bool _engineRequested = false;
  bool _portRequested = false;
  bool _uncertain = false;

  HarmonyTunnel(this._client, this._generation, this._port, this._connected);

  bool get cancelled => _cancelled;

  void cancel() {
    _cancelled = true;
  }

  void _check() {
    if (_cancelled || !_connected()) throw StateError('Tunnel cancelled');
  }

  Future<void> _state(EngineState expected) async {
    if (!_connected()) throw StateError('Session lost');
    final status = await _client.snapshot(
      'engine.state',
      timeout: _timeout,
      decode: (r) => EngineStatus.fromJson(r as JsonMap),
    );
    if (!_connected() || status.state != expected || status.faults.isNotEmpty) {
      throw StateError('Unexpected engine state');
    }
  }

  Future<void> _command(String method, [JsonMap? params]) {
    if (!_connected()) throw StateError('Session lost');
    return _client.call<void>(
      method,
      params: params,
      generation: _generation,
      timeout: _timeout,
      decode: (_) {},
    );
  }

  Future<void> _cleanup(Future<void> Function() operation) async {
    try {
      await operation();
    } catch (_) {
      _uncertain = true;
    }
  }

  Future<void> start() async {
    _check();
    await _state(EngineState.configured);
    _check();
    await _port.ensureCurrent().timeout(_timeout);
    _check();
    _engineRequested = true;
    try {
      await _activate();
    } on TimeoutException {
      // A timed-out mutation can still complete after the rollback.
      _uncertain = true;
      rethrow;
    }
  }

  Future<void> _activate() async {
    await _command('engine.start');
    _check();
    await _state(EngineState.running);
    _check();
    _portRequested = true;
    final tunnel = await _port.acquire().timeout(_timeout);
    _check();
    if (tunnel.handle <= 0 || tunnel.mtu <= 0 || tunnel.address.isEmpty) {
      throw StateError('Invalid inherited tunnel');
    }
    await _command('tun.start', {
      'source': {'kind': 'inherited', 'handle': tunnel.handle},
      'mtu': tunnel.mtu,
      'address': tunnel.address,
      'dns': tunnel.dns,
    });
    _check();
    await _port.verify().timeout(_timeout);
    _check();
    await _state(EngineState.running);
    _check();
    await _port.ensureCurrent().timeout(_timeout);
    _check();
  }

  Future<bool> stop() async {
    if (!_engineRequested) return true;
    // A lost acquire receipt may still have left a handle in Concord.
    if (_portRequested) await _cleanup(() => _command('tun.stop'));
    await _cleanup(() => _command('engine.stop'));
    await _cleanup(() => _state(EngineState.configured));
    if (_portRequested) await _cleanup(() => _port.release().timeout(_timeout));
    return !_uncertain;
  }
}
