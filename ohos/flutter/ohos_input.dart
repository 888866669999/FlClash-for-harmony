import 'package:flutter/widgets.dart';

final harmonyDesktop = ValueNotifier(false);

class HarmonyInputScope extends InheritedNotifier<ValueNotifier<bool>> {
  HarmonyInputScope({super.key, required super.child})
    : super(notifier: harmonyDesktop);

  static void watch(BuildContext context) {
    context.dependOnInheritedWidgetOfExactType<HarmonyInputScope>();
  }
}
