import 'dart:async';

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
  static final _closeKey = Object();

  int _revision = 0;
  Future<bool> Function()? _onClose;
  ({int id, Future<bool> result})? _closeRequest;
  Future<bool>? _backgroundRequest;

  bool get desktop => harmonyDesktop.value;

  Future<void> observeClose(Future<bool> Function() onClose) async {
    _onClose = onClose;
    _closeRequest = null;
    _backgroundRequest = null;
    await _channel.invokeMethod<void>('observeWindowClose');
  }

  Future<void> background() async {
    final id = Zone.current[_closeKey];
    if (id != null) {
      if (await _backgroundRequest == true) return;
      return _channel.invokeMethod<void>('background', id);
    }
    final request = _backgroundRequest ??= _tryBackground();
    try {
      await request;
    } finally {
      if (identical(_backgroundRequest, request)) _backgroundRequest = null;
    }
  }

  Future<bool> _tryBackground() async {
    try {
      await _channel.invokeMethod<void>('background');
      return true;
    } on PlatformException catch (error) {
      if (error.code != 'background') rethrow;
      return false;
    }
  }

  Future<bool> _close(Object? id) async {
    final action = _onClose;
    if (id is! int || id <= 0 || action == null || !desktop) return false;
    final active = _closeRequest;
    if (active != null && active.id == id) return active.result;
    late final Future<bool> request;
    Future<bool> confirm() async {
      // A tablet can lose its title bar without leaving desktop input mode.
      final current = await _channel.invokeMethod<bool>(
        'confirmWindowClose',
        id,
      );
      if (current != true || !identical(_closeRequest?.result, request)) {
        return false;
      }
      return runZoned(action, zoneValues: {_closeKey: id});
    }

    request = confirm().catchError((Object _) => false);
    _closeRequest = (id: id, result: request);
    try {
      return await request;
    } finally {
      if (identical(_closeRequest?.result, request)) _closeRequest = null;
    }
  }

  Future<bool> finishClose() async {
    final id = Zone.current[_closeKey];
    if (id == null) return false;
    await _channel.invokeMethod<void>('finishWindowClose', id);
    return true;
  }

  Future<void> initialize() async {
    final revision = ++_revision;
    _onClose = null;
    _closeRequest = null;
    _backgroundRequest = null;
    _channel.setMethodCallHandler((call) async {
      if (call.method == 'windowCloseRequested') return _close(call.arguments);
      if (call.method != 'desktopLayoutChanged') throw MissingPluginException();
      final enabled = call.arguments as bool;
      if (!enabled) {
        _closeRequest = null;
        _backgroundRequest = null;
      }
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
