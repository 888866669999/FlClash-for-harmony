import 'dart:async';

import 'package:fl_clash/core/core.dart';
import 'package:fl_clash/enum/enum.dart';
import 'package:fl_clash/providers/action.dart';
import 'package:fl_clash/providers/app.dart';
import 'package:fl_clash/providers/core.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:native/native.dart' show NetworkState;
import 'package:riverpod/riverpod.dart';

import '../flutter/ohos_backend.dart';
import '../flutter/ohos_network.dart';
import 'session_channel.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  final messenger =
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
  const network = MethodChannel('org.flclash.harmony/network');

  tearDown(() {
    messenger.setMockMethodCallHandler(network, null);
  });

  test(
    'network events reject malformed payloads and cancel the native observer',
    () async {
      final calls = <String>[];
      final started = Completer<void>();
      messenger.setMockMethodCallHandler(network, (call) async {
        calls.add(call.method);
        if (call.method == 'listen') started.complete();
        return null;
      });
      final states = harmonyNetworkChanges().take(2).toList();
      await started.future;
      for (final event in [
        null,
        'invalid',
        {'wifi': true},
        {'wifi': true, 'vpn': 0},
        {'wifi': true, 'vpn': false, 'uplink': 0},
        {'wifi': true, 'vpn': false, 'uplink': ''},
        {'wifi': true, 'vpn': false, 'uplink': '101:wlan0'},
        {'wifi': false, 'vpn': false},
      ]) {
        await messenger.handlePlatformMessage(
          network.name,
          network.codec.encodeSuccessEnvelope(event),
          null,
        );
      }
      expect(await states, const [
        NetworkState(wifi: true, vpn: false, uplink: '101:wlan0'),
        NetworkState(wifi: false, vpn: false),
      ]);
      expect(calls, ['listen', 'cancel']);
    },
  );

  test('an idle observer is shared and cancels on the last listener', () async {
    final calls = <String>[];
    messenger.setMockMethodCallHandler(network, (call) async {
      calls.add(call.method);
      return null;
    });
    final first = harmonyNetworkChanges().listen((_) {});
    final second = harmonyNetworkChanges().listen((_) {});
    await pumpEventQueue();
    await first.cancel();
    expect(calls, ['listen']);
    await second.cancel();
    await pumpEventQueue();
    expect(calls, ['listen', 'cancel']);
    final resumed = harmonyNetworkChanges().listen((_) {});
    await pumpEventQueue();
    await resumed.cancel();
    await pumpEventQueue();
    expect(calls, ['listen', 'cancel', 'listen', 'cancel']);
  });

  test(
    'upstream network action sends real RPC frames only for a connected Harmony session',
    () async {
      final channel = TestSessionChannel();
      final backend = HarmonyBackend(channel: channel, start: noopStart);
      addTearDown(backend.close);
      final container = ProviderContainer(
        overrides: [
          // The analyzer only recognizes tests under the package root's test/.
          // ignore: invalid_use_of_visible_for_testing_member
          coreHandlerProvider.overrideWithValue(CoreController.scoped(backend)),
        ],
      );
      addTearDown(container.dispose);
      final action = container.read(coreActionProvider.notifier);
      final status = container.read(coreStatusProvider.notifier);
      channel.inner.sentListener = (frame) {
        if (frame['method'] == 'network.update') {
          channel.inner.answer(frame['id'], null);
        }
      };
      for (var generation = 1; generation <= 2; generation++) {
        final start = generation == 1 ? backend.start() : backend.restart();
        await channel.waitForHello(generation);
        channel.answerHello();
        await start;
        status.value = CoreStatus.connected;
        for (final id in [
          '101:wlan0',
          '101:wlan0',
          null,
          '102:eth0',
          '102:eth0',
        ]) {
          await action.reportNetworkChange(id);
        }
        status.value = CoreStatus.disconnected;
        await action.reportNetworkChange('101:wlan0');
      }
      expect(channel.inner.calls('network.update').map((f) => f['params']), [
        for (var i = 0; i < 2; i++)
          for (final change in [false, false, false, true, false])
            {'interfaceChanged': change},
      ]);
      expect(channel.inner.sent.map((f) => f['method']).toSet(), {
        'core.hello',
        'network.update',
      });
    },
  );
}
