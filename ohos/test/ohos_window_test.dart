import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../flutter/ohos_window.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  final messenger =
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
  const channel = MethodChannel('org.flclash.harmony/platform');

  Future<void> change(bool enabled) async {
    final response = await messenger.handlePlatformMessage(
      channel.name,
      channel.codec.encodeMethodCall(
        MethodCall('desktopLayoutChanged', enabled),
      ),
      null,
    );
    channel.codec.decodeEnvelope(response!);
  }

  tearDown(() {
    messenger.setMockMethodCallHandler(channel, null);
    channel.setMethodCallHandler(null);
  });

  for (final initial in [false, true]) {
    test('initial desktop layout $initial before bootstrap', () async {
      messenger.setMockMethodCallHandler(channel, (call) async {
        expect(call.method, 'desktopLayout');
        return initial;
      });
      await harmonyWindow.initialize();
      expect(harmonyWindow.desktop, initial);
      final container = ProviderContainer();
      addTearDown(container.dispose);
      expect(container.read(harmonyDesktopProvider), initial);
    });
  }

  test('same-width mode changes notify once and are reversible', () async {
    messenger.setMockMethodCallHandler(channel, (_) async => false);
    await harmonyWindow.initialize();
    final container = ProviderContainer();
    addTearDown(container.dispose);
    final observed = <bool>[];
    container.listen(
      harmonyDesktopProvider,
      (_, mode) => observed.add(mode),
      fireImmediately: true,
    );
    for (final enabled in [true, true, false, false, true]) {
      await change(enabled);
      expect(harmonyWindow.desktop, enabled);
      expect(container.read(harmonyDesktopProvider), enabled);
    }
    expect(observed, [false, true, false, true]);
  });

  test('reinitialization supersedes the previous desktop query', () async {
    final old = Completer<bool>();
    messenger.setMockMethodCallHandler(channel, (_) => old.future);
    final stale = harmonyWindow.initialize();
    messenger.setMockMethodCallHandler(channel, (_) async => true);
    await harmonyWindow.initialize();
    old.complete(false);
    await stale;
    expect(harmonyWindow.desktop, isTrue);
    await change(false);
    expect(harmonyWindow.desktop, isFalse);
  });

  test('a stage event wins over a late initial response', () async {
    final query = Completer<bool>();
    messenger.setMockMethodCallHandler(channel, (_) => query.future);
    final init = harmonyWindow.initialize();
    await change(true);
    await change(false);
    query.complete(true);
    await init;
    expect(harmonyWindow.desktop, isFalse);
  });
}
