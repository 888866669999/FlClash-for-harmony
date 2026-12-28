import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'ohos_input.dart';

final harmonyWindow = HarmonyWindow();

final harmonyDesktopProvider = Provider<bool>((ref) {
  void changed() => ref.invalidateSelf();
  harmonyDesktop.addListener(changed);
  ref.onDispose(() => harmonyDesktop.removeListener(changed));
  return harmonyDesktop.value;
});

class HarmonyWindow {
  static const _channel = MethodChannel('org.flclash.harmony/platform');

  bool get desktop => harmonyDesktop.value;

  Future<void> initialize() async {
    var receivedChange = false;
    _channel.setMethodCallHandler((call) async {
      if (call.method != 'desktopLayoutChanged') throw MissingPluginException();
      final enabled = call.arguments as bool;
      receivedChange = true;
      harmonyDesktop.value = enabled;
    });
    final initial = await _channel.invokeMethod<bool>('desktopLayout');
    if (!receivedChange) harmonyDesktop.value = initial ?? false;
  }
}
