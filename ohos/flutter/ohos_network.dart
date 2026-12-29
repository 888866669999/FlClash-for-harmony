import 'package:flutter/services.dart';
import 'package:native/native.dart' show NetworkState;

const _channel = EventChannel('org.flclash.harmony/network');

Stream<NetworkState> harmonyNetworkChanges() async* {
  await for (final event in _channel.receiveBroadcastStream()) {
    if (event case {'wifi': final bool wifi, 'vpn': final bool vpn}) {
      final uplink = event['uplink'];
      if (uplink == null || uplink is String && uplink.isNotEmpty) {
        yield NetworkState(wifi: wifi, vpn: vpn, uplink: uplink as String?);
      }
    }
  }
}
