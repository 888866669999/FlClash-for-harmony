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

  Future<Object?> send(String method, [Object? arguments]) async {
    final response = await messenger.handlePlatformMessage(
      channel.name,
      channel.codec.encodeMethodCall(MethodCall(method, arguments)),
      null,
    );
    return channel.codec.decodeEnvelope(response!);
  }

  Future<Object?> change(bool enabled) => send('desktopLayoutChanged', enabled);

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

  test('background keeps the originating close id across awaits', () async {
    final ids = <Object?>[];
    messenger.setMockMethodCallHandler(channel, (call) async {
      if (call.method == 'background') ids.add(call.arguments);
      if (call.method == 'confirmWindowClose') return true;
      return call.method == 'desktopLayout' ? true : null;
    });
    final saved = [Completer<void>(), Completer<void>()];
    var calls = 0;
    await harmonyWindow.initialize();
    await harmonyWindow.observeClose(() async {
      await saved[calls++].future;
      await harmonyWindow.background();
      return true;
    });
    for (final invalid in [null, 0, -1, '5']) {
      expect(await send('windowCloseRequested', invalid), isFalse);
    }
    final first = send('windowCloseRequested', 5);
    await Future<void>.delayed(Duration.zero);
    final next = send('windowCloseRequested', 6);
    await harmonyWindow.background();
    saved.last.complete();
    expect(await next, isTrue);
    saved.first.complete();
    expect(await first, isTrue);
    expect(ids, [null, 6, 5]);
  });

  test('a late confirmation cannot accept a reused request id', () async {
    final approvals = <Completer<bool>>[];
    final exits = <Object?>[];
    messenger.setMockMethodCallHandler(channel, (call) async {
      if (call.method == 'confirmWindowClose') {
        final reply = Completer<bool>();
        approvals.add(reply);
        return reply.future;
      }
      if (call.method == 'finishWindowClose') exits.add(call.arguments);
      return call.method == 'desktopLayout' ? true : null;
    });
    Future<bool> exit() async {
      await Future<void>.delayed(Duration.zero);
      expect(await harmonyWindow.finishClose(), isTrue);
      return false;
    }

    await harmonyWindow.initialize();
    expect(await harmonyWindow.finishClose(), isFalse);
    await harmonyWindow.observeClose(exit);
    final stale = send('windowCloseRequested', 3);
    await harmonyWindow.initialize();
    await harmonyWindow.observeClose(exit);
    final current = send('windowCloseRequested', 3);
    await Future<void>.delayed(Duration.zero);
    expect(approvals, hasLength(2));
    approvals.first.complete(true);
    expect(await stale, isFalse);
    expect(exits, isEmpty);
    approvals.last.complete(true);
    expect(await current, isFalse);
    expect(exits, [3]);
  });

  for (final reset in ['window', 'mode', 'engine']) {
    test('late $reset cleanup cannot release a newer close request', () async {
      messenger.setMockMethodCallHandler(channel, (call) async {
        if (call.method == 'confirmWindowClose') return true;
        return call.method == 'desktopLayout' ? true : null;
      });
      final requests = <Completer<bool>>[];
      Future<bool> action() {
        final request = Completer<bool>();
        requests.add(request);
        return request.future;
      }

      await harmonyWindow.initialize();
      await harmonyWindow.observeClose(action);
      final first = send('windowCloseRequested', 1);
      await Future<void>.delayed(Duration.zero);
      if (reset == 'engine') {
        await harmonyWindow.initialize();
        expect(await send('windowCloseRequested', 2), isFalse);
        await harmonyWindow.observeClose(action);
      } else if (reset == 'mode') {
        await change(false);
        expect(await send('windowCloseRequested', 2), isFalse);
        await change(true);
      }
      final second = send('windowCloseRequested', 2);
      await Future<void>.delayed(Duration.zero);
      requests.first.completeError(PlatformException(code: 'detached'));
      expect(await first, isFalse);
      final repeated = send('windowCloseRequested', 2);
      expect(requests, hasLength(2));
      requests.last.complete(true);
      expect(await second, isTrue);
      expect(await repeated, isTrue);
    });
  }
}
