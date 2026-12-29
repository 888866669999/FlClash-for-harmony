import 'package:flutter/rendering.dart' show OverflowBoxFit;
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:prism_ui/animated_visibility.dart';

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

  int _revision = 0;

  bool get desktop => harmonyDesktop.value;

  Future<void> initialize() async {
    final revision = ++_revision;
    _channel.setMethodCallHandler((call) async {
      if (call.method != 'desktopLayoutChanged') throw MissingPluginException();
      final enabled = call.arguments as bool;
      _revision++;
      harmonyDesktop.value = enabled;
    });
    final initial = await _channel.invokeMethod<bool>('desktopLayout');
    if (revision == _revision) harmonyDesktop.value = initial ?? false;
  }
}

class HarmonySidebar extends StatelessWidget {
  const HarmonySidebar({super.key, required this.visible, required this.child});

  final bool visible;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    // The viewport can shrink a frame before the sidebar starts sliding out.
    const minContentWidth = 320.0;
    final available = (MediaQuery.sizeOf(context).width - minContentWidth)
        .clamp(0.0, double.infinity);
    return ConstrainedBox(
      constraints: BoxConstraints(maxWidth: available),
      child: OverflowBox(
        alignment: AlignmentDirectional.centerEnd,
        fit: OverflowBoxFit.deferToChild,
        maxWidth: double.infinity,
        child: AnimatedVisibility.sidebar(visible: visible, child: child),
      ),
    );
  }
}
