import 'dart:io';

import 'package:fl_clash/core/api/rpc_core_api.dart';
import 'package:fl_clash/core/core.dart';

import '../../flutter/ohos_backend.dart';
import '../../flutter/vpn/vpn_port.dart';

String _profile(int port) =>
    '''mixed-port: 0
allow-lan: false
mode: rule
geo-auto-update: false
profile:
  store-selected: false
dns:
  enable: false
geox-url:
  mmdb: ""
  asn: ""
  geosite: ""
unified-delay: false
proxies:
  - {name: LOCAL-CHECK, type: http, server: 127.0.0.1, port: $port}
rules:
  - IP-CIDR,192.0.2.2/32,LOCAL-CHECK,no-resolve
  - MATCH,REJECT
''';

void _require(bool ok) {
  if (!ok) throw StateError('Unexpected system VPN result');
}

Future<void> _validate(RpcCoreApi api, File profile) async {
  final validation = await api.client.call(
    'config.validate',
    params: {
      'profile': {'path': profile.path},
    },
    decode: (r) => r as JsonMap,
  );
  _require((validation['issues'] as List).isEmpty);
}

Future<void> _apply(RpcCoreApi api, File profile) async {
  final result = await api.client.call(
    'config.apply',
    params: {
      'source': {
        'whole': {'path': profile.path},
      },
    },
    decode: (r) => r as JsonMap,
  );
  _require(
    (result['warnings'] as List).isEmpty && !result.containsKey('compose'),
  );
  final general = await api.client.call(
    'config.general',
    decode: (r) => r as JsonMap,
  );
  for (final key in [
    'port',
    'mixedPort',
    'redirPort',
    'tproxyPort',
    'socksPort',
  ]) {
    _require(general[key] == 0);
  }
  _require(
    (!general.containsKey('fellBack') || general['fellBack'] == false) &&
        general['allowLan'] == false &&
        general['mode'] == 'rule' &&
        general['geoAutoUpdate'] == false &&
        (general['tun'] as JsonMap)['enable'] == false,
  );
  final rules = await api.client.call(
    'rule.list',
    decode: (r) => (r as JsonMap)['rules'] as List,
  );
  _require(rules.length == 2);
  final allowed = rules.first as JsonMap;
  final denied = rules.last as JsonMap;
  _require(
    allowed['type'] == 'IPCIDR' &&
        allowed['payload'] == '192.0.2.2/32' &&
        allowed['target'] == 'LOCAL-CHECK' &&
        denied['type'] == 'Match' &&
        denied['target'] == 'REJECT' &&
        (!denied.containsKey('payload') || denied['payload'] == '') &&
        rules.cast<JsonMap>().every(
          (r) => !r.containsKey('disabled') || r['disabled'] == false,
        ),
  );
}

Future<void> _verify(CoreApi api, Future<void> Function() exchange) async {
  var before = (await api.stats(view: StatsView.detail)).tun!;
  _require(
    before.tcpAccepted != null &&
        before.tcpAccepted! >= 0 &&
        before.rxPackets != null &&
        before.rxPackets! >= 0 &&
        before.rxDropped != null &&
        before.rxDropped! >= 0 &&
        before.txErrors == 0 &&
        before.tcpRefused == 0,
  );
  for (var i = 0; i < 3; i++) {
    await exchange();
    final after = (await api.stats(view: StatsView.detail)).tun!;
    _require(
      after.tcpAccepted == before.tcpAccepted! + 1 &&
          after.rxPackets! > before.rxPackets! &&
          after.rxDropped == before.rxDropped &&
          after.txErrors == 0 &&
          after.tcpRefused == 0,
    );
    before = after;
  }
}

Future<void> checkSystemVpn(
  HarmonyBackend backend,
  bool Function() valid,
  Future<bool> Function() restore, {
  Future<VpnPort> Function(TrafficCheck) prepare = VpnPort.prepare,
}) async {
  final intended = backend.captureTunnelIntent();
  bool current() => intended() && valid();
  _require(current());
  final port = await prepare((exchange) => _verify(backend.api, exchange));
  var applying = false;
  var restored = false;
  try {
    _require(current());
    final endpoint = await port.listen();
    _require(current());
    await port.authorize(current);
    _require(current());
    final api = backend.api as RpcCoreApi;
    final file = File('${port.cache}/vpn-check-${port.id}.yaml');
    try {
      await file.writeAsString(_profile(endpoint), flush: true);
      await _validate(api, file);
      await port.ensureCurrent();
      _require(current());
      applying = true;
      await _apply(api, file);
    } finally {
      if (await file.exists()) await file.delete();
    }
    _require(current());
    await backend.startTunnel(port);
    await backend.stopTunnel();
    _require(valid());
  } finally {
    await port.release();
    if (applying) restored = await restore();
  }
  _require(restored);
}
