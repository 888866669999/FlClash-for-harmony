import 'dart:async';
import 'dart:ffi';
import 'dart:isolate';

import 'package:ffi/ffi.dart';
import 'package:flutter/services.dart';

import '../ohos_tunnel.dart';

typedef TrafficCheck = Future<void> Function(Future<void> Function());

typedef _Installer = Pointer<NativeFunction<Int32 Function(Pointer<Void>)>>;
typedef _Adopter = Pointer<NativeFunction<Uint64 Function(Int32)>>;

const _platform = MethodChannel('org.flclash.harmony/platform');

Future<int> _request(String path, String id, String action) => Isolate.run(() {
  final call = DynamicLibrary.open('libflclash_vpn.so')
      .lookupFunction<
        Int32 Function(Pointer<Utf8>, Pointer<Utf8>, Pointer<Utf8>),
        int Function(Pointer<Utf8>, Pointer<Utf8>, Pointer<Utf8>)
      >('vpn_call');
  return using(
    (arena) => call(
      path.toNativeUtf8(allocator: arena),
      id.toNativeUtf8(allocator: arena),
      action.toNativeUtf8(allocator: arena),
    ),
  );
});

int _host(String id, bool attach) {
  final core = DynamicLibrary.open('libconcord.so');
  final host = DynamicLibrary.open('libflclash_vpn.so')
      .lookupFunction<
        Uint64 Function(Pointer<Utf8>, _Installer, _Adopter),
        int Function(Pointer<Utf8>, _Installer, _Adopter)
      >('vpn_host');
  return using(
    (arena) => host(
      id.toNativeUtf8(allocator: arena),
      core.lookup('concord_set_platform_host'),
      attach ? core.lookup('concord_adopt_fd') : nullptr,
    ),
  );
}

final class VpnPort implements TunnelPort {
  final String path;
  final String id;
  final String cache;
  final TrafficCheck checkTraffic;
  final Future<int> Function(String, String, String) _call;
  final int Function(String, bool) _install;
  Future<void>? _released;
  bool _prepared = false;
  bool _started = false;
  bool Function()? _valid;
  bool _ready = false;
  bool _attached = false;
  bool _opened = false;

  VpnPort(
    this.path,
    this.id,
    this.cache,
    this.checkTraffic, {
    Future<int> Function(String, String, String) call = _request,
    int Function(String, bool) install = _host,
  }) : _call = call,
       _install = install;

  static Future<VpnPort> prepare(TrafficCheck check) async {
    final params = await _platform.invokeListMethod<String>('vpn.prepare');
    if (params == null ||
        params.length != 3 ||
        params.any((v) => v.isEmpty) ||
        !RegExp(
          r'^[a-fA-F0-9]{8}-(?:[a-fA-F0-9]{4}-){3}[a-fA-F0-9]{12}$',
        ).hasMatch(params[1])) {
      throw StateError('Invalid VPN parameters');
    }
    return VpnPort(params.first, params[1], params.last, check);
  }

  Future<T?> _invoke<T>(String method) =>
      _platform.invokeMethod<T>('vpn.$method', {'id': id});

  Future<int> listen() async {
    if (_released != null || _prepared) throw StateError('VPN port busy');
    final port = await _call(path, id, 'prepare');
    if (port < 1 || port > 65535) throw StateError('No local responder');
    _prepared = true;
    return port;
  }

  Future<void> authorize(bool Function() valid) async {
    if (!_prepared || _started || _released != null || !valid()) {
      throw StateError('VPN unavailable');
    }
    _started = true;
    _valid = valid;
    try {
      await _launch().timeout(const Duration(seconds: 30));
    } catch (_) {
      _valid = null;
      rethrow;
    }
  }

  Future<void> _launch() async {
    await _invoke<void>('launch');
    await _wait('ready', const Duration(seconds: 30));
    await _checkAllowed();
    _ready = true;
  }

  bool get _current => _released == null && _valid?.call() == true;

  Future<void> _checkAllowed() async {
    if (!_current ||
        await _invoke<bool>('denied').timeout(const Duration(seconds: 2)) !=
            false ||
        !_current) {
      throw StateError('VPN not authorized');
    }
  }

  Future<void> _wait(String action, Duration limit) async {
    final elapsed = Stopwatch()..start();
    while (elapsed.elapsed < limit) {
      if (action != 'closed') await _checkAllowed();
      if (await _call(path, id, action) == 1) return;
      await Future<void>.delayed(const Duration(milliseconds: 60));
    }
    throw TimeoutException('VPN $action');
  }

  Future<void> _require(String action) async {
    await _checkAllowed();
    if (!_current || await _call(path, id, action) != 1 || !_current) {
      throw StateError('VPN $action failed');
    }
  }

  @override
  Future<void> ensureCurrent() async {
    if (!_ready) throw StateError('VPN not ready');
    await _require('alive');
    await _checkAllowed();
  }

  @override
  Future<InheritedTunnel> acquire() async {
    if (!_ready || _opened || _released != null) {
      throw StateError('VPN not ready');
    }
    _opened = true;
    await _require('open');
    await _wait('issued', const Duration(seconds: 2));
    await _require('take');
    await ensureCurrent();
    if (!_current) throw StateError('VPN cancelled');
    _attached = true;
    final handle = _install(id, true);
    if (handle <= 0) throw StateError('VPN adoption failed');
    return (
      handle: handle,
      mtu: 1400,
      address: const ['192.0.2.1/30'],
      dns: const <String>[],
    );
  }

  @override
  Future<void> verify() async {
    if (!_attached || _released != null) throw StateError('VPN not attached');
    await _wait('route', const Duration(milliseconds: 1200));
    await _require('protect');
    await checkTraffic(() async {
      await ensureCurrent();
      await _require('traffic');
    });
  }

  @override
  Future<void> release() => _released ??= _close();

  Future<void> _close() async {
    var clean = true;
    try {
      if (_attached) {
        try {
          clean = _install(id, false) == 1;
        } catch (_) {
          clean = false;
        }
      }
      if (_started) {
        final draining = await _call(path, id, 'drop');
        if (_ready || _opened || draining == 1) {
          await _wait('closed', const Duration(milliseconds: 2600));
        }
      }
    } finally {
      try {
        if (_prepared && await _call(path, id, 'reset') != 1) clean = false;
      } finally {
        await _invoke<void>('finish');
      }
    }
    if (!clean) throw StateError('VPN cleanup unconfirmed');
  }
}
