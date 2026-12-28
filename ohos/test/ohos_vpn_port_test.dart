import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import '../flutter/vpn/vpn_port.dart';

const _channel = MethodChannel('org.flclash.harmony/platform');
const _id = 'c80bac38-4dc1-4ad5-8e56-bf4435e34a29';
const _path = '/test/files/vpn';

class _Device {
  final steps = <String>[];
  final failures = <String>{};
  final entered = Completer<void>();
  final resume = Completer<void>();
  String? hold;
  bool denied = false;
  bool valid = true;
  bool denyAfterReady = false;
  late final port = VpnPort(
    _path,
    _id,
    '/test/cache',
    (exchange) async {
      steps.add('before');
      await exchange();
      steps.add('after');
    },
    call: call,
    install: install,
  );

  Future<Object?> onCall(MethodCall call) async {
    if (call.method == 'vpn.prepare') return [_path, _id, '/test/cache'];
    expect(call.arguments, {'id': _id});
    steps.add(call.method);
    if (hold == call.method) {
      hold = null;
      entered.complete();
      await resume.future;
    }
    if (failures.contains(call.method)) throw PlatformException(code: 'fail');
    if (call.method == 'vpn.denied') return denied;
    expect(call.method, isIn(['vpn.launch', 'vpn.finish']));
    return null;
  }

  int install(String id, bool attach) {
    expect(id, _id);
    final stage = attach ? 'adopt' : 'detach';
    steps.add(stage);
    if (failures.contains('throw.$stage')) throw StateError(stage);
    if (failures.contains(stage)) return 0;
    return attach ? 23 : 1;
  }

  Future<int> call(String path, String id, String action) async {
    expect((path, id), (_path, _id));
    steps.add(action);
    if (hold == action) {
      hold = null;
      entered.complete();
      await resume.future;
    }
    if (failures.contains('throw.$action')) throw StateError(action);
    if (failures.contains(action)) return 0;
    if (denyAfterReady && action == 'ready') denied = true;
    if (action == 'prepare') return 17777;
    return 1;
  }

  Future<void> open() async {
    expect(await port.listen(), 17777);
    await port.authorize(() => valid);
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  final messenger =
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
  late _Device d;
  setUp(() {
    d = _Device();
    messenger.setMockMethodCallHandler(_channel, d.onCall);
  });
  tearDown(() => messenger.setMockMethodCallHandler(_channel, null));

  test(
    'prepare returns only private paths and the request, without launching',
    () async {
      final port = await VpnPort.prepare((_) async {});
      expect((port.path, port.id, port.cache), (_path, _id, '/test/cache'));
      await expectLater(port.authorize(() => true), throwsStateError);
      await expectLater(port.acquire(), throwsStateError);
      await expectLater(port.verify(), throwsStateError);
      await port.release();
      expect(d.steps, ['vpn.finish']);
    },
  );

  test(
    'the device checks route, protection and traffic before confirmed cleanup',
    () async {
      await d.open();
      await expectLater(d.port.authorize(() => d.valid), throwsStateError);
      final tun = await d.port.acquire();
      expect(tun.handle, 23);
      expect(tun.address, ['192.0.2.1/30']);
      expect(tun.dns, isEmpty);
      expect(tun.mtu, 1400);
      await expectLater(d.port.acquire(), throwsStateError);
      await d.port.verify();
      await Future.wait([d.port.release(), d.port.release()]);
      await expectLater(d.port.verify(), throwsStateError);
      expect(d.steps.where((step) => step != 'vpn.denied'), [
        'prepare',
        'vpn.launch',
        'ready',
        'open',
        'issued',
        'take',
        'alive',
        'adopt',
        'route',
        'protect',
        'before',
        'alive',
        'traffic',
        'after',
        'detach',
        'drop',
        'closed',
        'reset',
        'vpn.finish',
      ]);
    },
  );

  for (final entry in const {
    'ready': 'open',
    'open': 'issued',
    'issued': 'take',
    'take': 'adopt',
    'alive': 'adopt',
    'route': 'protect',
    'protect': 'traffic',
  }.entries) {
    for (final deny in [true, false]) {
      test(
        'invalidation during ${entry.key} prevents ${entry.value} (denied: $deny)',
        () async {
          d.hold = entry.key;
          Future<void> activate() async {
            await d.open();
            await d.port.acquire();
            await d.port.verify();
          }

          final rejected = expectLater(activate(), throwsStateError);
          await d.entered.future;
          d.denied = deny;
          d.valid = deny;
          d.resume.complete();
          await rejected;
          await d.port.release();
          expect(d.steps, isNot(contains(entry.value)));
          expect(
            d.steps,
            containsAllInOrder(['drop', 'closed', 'reset', 'vpn.finish']),
          );
        },
      );
    }
  }

  for (final held in ['vpn.launch', 'vpn.denied', 'ready']) {
    test(
      'late $held after cancellation cannot reopen the private endpoint',
      () async {
        d.hold = held;
        await d.port.listen();
        final failure = expectLater(
          d.port.authorize(() => d.valid),
          throwsStateError,
        );
        await d.entered.future;
        await d.port.release();
        d.resume.complete();
        await failure;
        await expectLater(d.port.acquire(), throwsStateError);
        expect(d.steps.where((s) => s == 'vpn.finish'), hasLength(1));
        expect(d.steps.last, 'vpn.finish');
        expect(d.steps, isNot(contains('open')));
      },
    );
  }

  testWidgets(
    'timed out permission is terminal even if the system returns later',
    (tester) async {
      d.hold = 'vpn.launch';
      await d.port.listen();
      final failed = expectLater(
        d.port.authorize(() => d.valid),
        throwsA(isA<TimeoutException>()),
      );
      await tester.pump();
      expect(d.entered.isCompleted, isTrue);
      await tester.pump(const Duration(seconds: 31));
      await failed;
      d.resume.complete();
      await tester.pump();
      await expectLater(d.port.acquire(), throwsStateError);
      await d.port.release();
      expect(d.steps, isNot(contains('ready')));
      expect(d.steps.last, 'vpn.finish');
    },
  );

  for (final late in [false, true]) {
    test(
      'denial before or during readiness never opens a VPN (late: $late)',
      () async {
        d.denied = !late;
        d.denyAfterReady = late;
        d.failures.add('drop');
        await d.port.listen();
        await expectLater(d.port.authorize(() => d.valid), throwsStateError);
        await expectLater(d.port.acquire(), throwsStateError);
        await d.port.release();
        expect(d.steps, isNot(contains('open')));
        expect(d.steps.last, 'vpn.finish');
      },
    );
  }

  for (final stage in ['open', 'take', 'adopt', 'throw.adopt']) {
    test(
      '$stage failure still drains the extension and drops the staged descriptor',
      () async {
        await d.open();
        d.failures.add(stage);
        await expectLater(d.port.acquire(), throwsStateError);
        await d.port.release();
        expect(
          d.steps,
          containsAllInOrder(['drop', 'closed', 'reset', 'vpn.finish']),
        );
        expect(d.steps, isNot(contains('traffic')));
      },
    );
  }

  for (final stage in ['protect', 'traffic']) {
    test('$stage failure never yields a verified exchange', () async {
      await d.open();
      await d.port.acquire();
      d.failures.add(stage);
      await expectLater(d.port.verify(), throwsStateError);
      await d.port.release();
      if (stage == 'protect') expect(d.steps, isNot(contains('traffic')));
      expect(d.steps, isNot(contains('after')));
      expect(
        d.steps,
        containsAllInOrder(['detach', 'drop', 'closed', 'reset', 'vpn.finish']),
      );
    });
  }

  for (final stage in ['open', 'issued', 'take']) {
    test('late $stage cannot install a host after release', () async {
      await d.open();
      d.hold = stage;
      final rejected = expectLater(d.port.acquire(), throwsStateError);
      await d.entered.future;
      await d.port.release();
      d.resume.complete();
      await rejected;
      expect(d.steps, isNot(contains('adopt')));
      expect(d.steps.last, 'vpn.finish');
    });
  }

  for (final stage in ['detach', 'throw.detach', 'throw.closed', 'reset']) {
    test(
      '$stage fails closed while still clearing the host observer',
      () async {
        await d.open();
        await d.port.acquire();
        d.failures.add(stage);
        await expectLater(d.port.release(), throwsStateError);
        await expectLater(d.port.release(), throwsStateError);
        expect(d.steps.where((s) => s == 'vpn.finish'), hasLength(1));
        expect(
          d.steps,
          containsAllInOrder([
            'detach',
            'drop',
            'closed',
            'reset',
            'vpn.finish',
          ]),
        );
      },
    );
  }

  test(
    'lost drop response requires an independent destruction receipt',
    () async {
      await d.open();
      await d.port.acquire();
      d.failures.add('drop');
      await d.port.release();
      expect(d.steps, containsAllInOrder(['drop', 'closed', 'reset']));
    },
  );

  test(
    'missing destruction receipt times out and cannot be retried as success',
    () async {
      await d.open();
      await d.port.acquire();
      d.failures.add('closed');
      await expectLater(d.port.release(), throwsA(isA<TimeoutException>()));
      await expectLater(d.port.release(), throwsA(isA<TimeoutException>()));
      expect(d.steps.where((s) => s == 'drop'), hasLength(1));
      expect(d.steps.last, 'vpn.finish');
    },
  );
}
