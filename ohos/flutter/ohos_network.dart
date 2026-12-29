import 'package:flutter/services.dart';
import 'package:native/native.dart' show NetworkState;

const _channel = EventChannel('org.flclash.harmony/network');
final _changes = _channel.receiveBroadcastStream().expand(_decode);

Stream<NetworkState> harmonyNetworkChanges() => _changes;

Iterable<NetworkState> _decode(Object? event) sync* {
  if (event is! Map<Object?, Object?>) return;
  if (event case {'wifi': final bool wifi, 'vpn': final bool vpn}) {
    final uplink = event['uplink'];
    if (uplink == null || uplink is String && uplink.isNotEmpty) {
      yield NetworkState(wifi: wifi, vpn: vpn, uplink: uplink as String?);
    }
  }
}
