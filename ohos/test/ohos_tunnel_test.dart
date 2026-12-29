import 'dart:async';

import 'package:fl_clash/common/app_localizations.dart';
import 'package:fl_clash/core/desktop/model.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';

import '../flutter/ohos_backend.dart';
import '../flutter/ohos_tunnel.dart';
import 'session_channel.dart';

const _startSteps = [
  'initial',
  'guard before start',
  'engine.start',
  'running',
  'acquire',
  'tun.start',
  'verify',
  'confirmed',
  'final guard',
];
const _stopSteps = ['tun.stop', 'engine.stop', 'stopped', 'release'];

final class _Fixture implements TunnelPort {
  final channel = TestSessionChannel();
  late final HarmonyBackend backend;
  final steps = <String>[];
  final failures = <String>{};
  final entered = Completer<void>();
  final resume = Completer<void>();
  String? hold;
  String? badState;
  var handle = 71;
  var _state = 'initial';
  var _sub = 0;

  _Fixture({bool resourcesOnly = false}) {
    backend = HarmonyBackend(
      channel: channel,
      start: noopStart,
      resourceHost: resourcesOnly ? (_) => fail('unexpected FFI call') : null,
    );
  }

  Future<void> open() async {
    channel.inner.sentListener = _respond;
    await backend.start();
  }

  Future<void> _step(String name) async {
    steps.add(name);
    if (hold == name) {
      hold = null;
      entered.complete();
      await resume.future;
    }
    if (failures.contains(name)) throw StateError(name);
  }

  Future<void> _respond(Map<String, Object?> message) async {
    final method = message['method'] as String;
    if (method.startsWith(r'$/')) return;
    if (method == 'core.hello') {
      channel.answerHello(state: 'configured');
      return;
    }
    final id = message['id'];
    if (method == 'engine.start') _state = 'running';
    if (method == 'tun.start') _state = 'confirmed';
    if (method == 'engine.stop') _state = 'stopped';
    final step = method == 'engine.state' ? _state : method;
    try {
      await _step(step);
    } on StateError {
      channel.inner.fail(id, {'code': -32603, 'message': 'receipt lost'});
      return;
    }
    if (method == 'engine.state') {
      final running = _state == 'running' || _state == 'confirmed';
      channel.inner.answer(id, {
        'sub': ++_sub,
        'snapshot': {
          'state': running ? 'running' : 'configured',
          if (step == badState)
            'faults': [
              {'service': 'tun', 'reason': 'other', 'message': 'fault'},
            ],
        },
      });
      if (_state == 'stopped') _state = 'initial';
    } else {
      channel.inner.answer(id, <String, Object?>{});
    }
  }

  @override
  Future<void> ensureCurrent() =>
      _step(_state == 'confirmed' ? 'final guard' : 'guard before start');

  @override
  Future<InheritedTunnel> acquire() async {
    await _step('acquire');
    return (
      handle: handle,
      mtu: 1380,
      address: const ['192.0.2.1/30'],
      dns: const ['192.0.2.2'],
    );
  }

  @override
  Future<void> verify() => _step('verify');

  @override
  Future<void> release() => _step('release');
}

List<String> _rollbackAfter(String step) {
  final count = _startSteps.indexOf(step) + 1;
  return [
    ..._startSteps.take(count),
    if (count > _startSteps.indexOf('acquire'))
      ..._stopSteps
    else if (count > _startSteps.indexOf('engine.start')) ...[
      'engine.stop',
      'stopped',
    ],
  ];
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() {
    loadAppLocalizations(const Locale('en'));
  });

  test(
    'a resource-only session cannot start a tunnel, even after restart',
    () async {
      final f = _Fixture(resourcesOnly: true);
      addTearDown(f.backend.close);
      await f.open();
      await expectLater(f.backend.startTunnel(f), throwsUnsupportedError);
      await f.backend.restart();
      await expectLater(f.backend.startTunnel(f), throwsUnsupportedError);
      expect(f.channel.helloCount, 2);
      expect(f.channel.inner.calls('engine.start'), isEmpty);
      expect(f.steps, isEmpty);
    },
  );

  test(
    'uses the returned parameters and rejects two concurrent owners',
    () async {
      final f = _Fixture();
      await expectLater(f.backend.startTunnel(f), throwsStateError);
      await f.open();
      final start = f.backend.startTunnel(f);
      final duplicate = expectLater(f.backend.startTunnel(f), throwsStateError);
      await start;
      await duplicate;
      expect((await f.backend.start()).outcome, CoreLifecycleOutcome.coalesced);
      expect(f.channel.inner.lastCall('tun.start')['params'], {
        'source': {'kind': 'inherited', 'handle': 71},
        'mtu': 1380,
        'address': ['192.0.2.1/30'],
        'dns': ['192.0.2.2'],
      });
      await Future.wait([f.backend.stopTunnel(), f.backend.stopTunnel()]);
      await f.backend.close();
      await expectLater(f.backend.startTunnel(f), throwsStateError);
      expect(f.steps, [..._startSteps, ..._stopSteps]);
    },
  );

  for (final step in _startSteps) {
    test('stop during $step waits for ownership and rolls back once', () async {
      final f = _Fixture()..hold = step;
      await f.open();
      final start = expectLater(f.backend.startTunnel(f), throwsStateError);
      await f.entered.future;
      final stop = f.backend.stopTunnel();
      f.resume.complete();
      await start;
      await stop;
      await f.backend.close();
      expect(f.steps, _rollbackAfter(step));
    });

    test('failed $step cleans up before the next start', () async {
      final f = _Fixture();
      f.failures.add(step);
      await f.open();
      await expectLater(f.backend.startTunnel(f), throwsA(anything));
      expect(f.steps, _rollbackAfter(step));
      f.failures.clear();
      f.steps.clear();
      await f.backend.startTunnel(f);
      await f.backend.close();
      expect(f.steps, [..._startSteps, ..._stopSteps]);
    });
  }

  for (final step in ['initial', 'running', 'confirmed']) {
    test('engine faults at $step prevent a connected result', () async {
      final f = _Fixture()..badState = step;
      await f.open();
      await expectLater(f.backend.startTunnel(f), throwsStateError);
      await f.backend.close();
      expect(f.steps, _rollbackAfter(step));
    });
  }

  test(
    'late operations leave the backend quarantined after rollback',
    () async {
      Future<void> check(String step) async {
        final f = _Fixture()..hold = step;
        await f.open();
        if (step == 'release') await f.backend.startTunnel(f);
        final pending = expectLater(
          step == 'release' ? f.backend.stopTunnel() : f.backend.startTunnel(f),
          throwsStateErrorWith('Tunnel cleanup unconfirmed'),
        );
        await pending;
        expect(f.entered.isCompleted, isTrue, reason: step);
        await expectLater(f.backend.startTunnel(f), throwsStateError);
        f.resume.complete();
        await Future<void>.delayed(Duration.zero);
        await expectLater(f.backend.restart(), throwsStateError);
        await expectLater(f.backend.close(), throwsStateError);
        expect(f.channel.isClosed, isTrue);
        expect(
          f.steps,
          step == 'release'
              ? [..._startSteps, ..._stopSteps]
              : _rollbackAfter(step),
          reason: step,
        );
      }

      await Future.wait(
        [
          'engine.start',
          'acquire',
          'tun.start',
          'verify',
          'release',
        ].map(check),
      );
    },
  );

  test('start superseding restart cannot reuse a cancelled owner', () async {
    final f = _Fixture();
    await f.open();
    await f.backend.startTunnel(f);
    final restart = f.backend.restart();
    final start = f.backend.start();
    expect((await restart).outcome, CoreLifecycleOutcome.superseded);
    expect((await start).outcome, CoreLifecycleOutcome.applied);
    expect(f.channel.generation, 2);
    expect(f.steps, [..._startSteps, ..._stopSteps]);
    await f.backend.startTunnel(f);
    await f.backend.close();
    expect(f.steps, [
      ..._startSteps,
      ..._stopSteps,
      ..._startSteps,
      ..._stopSteps,
    ]);
  });

  test(
    'invalid handle is never sent but a lost adoption still drains',
    () async {
      final f = _Fixture()..handle = 0;
      await f.open();
      await expectLater(f.backend.startTunnel(f), throwsStateError);
      await f.backend.close();
      expect(f.steps, _rollbackAfter('acquire'));
    },
  );

  test('A stop B allows only B to remain active', () async {
    final f = _Fixture()..hold = 'acquire';
    await f.open();
    final a = expectLater(f.backend.startTunnel(f), throwsStateError);
    await f.entered.future;
    final stop = f.backend.stopTunnel();
    final b = f.backend.startTunnel(f);
    f.resume.complete();
    await a;
    await stop;
    await b;
    expect(f.steps, [..._rollbackAfter('acquire'), ..._startSteps]);
    await f.backend.restart();
    expect(f.steps, [
      ..._rollbackAfter('acquire'),
      ..._startSteps,
      ..._stopSteps,
    ]);
    expect(f.channel.generation, 2);
    await f.backend.close();
  });

  test(
    'restart and close cannot transfer an old port to the next session',
    () async {
      final f = _Fixture()..hold = 'verify';
      await f.open();
      final start = expectLater(f.backend.startTunnel(f), throwsStateError);
      await f.entered.future;
      final queued = expectLater(f.backend.startTunnel(f), throwsStateError);
      final restart = f.backend.restart();
      final close = f.backend.close();
      f.resume.complete();
      await start;
      await queued;
      expect((await restart).outcome, CoreLifecycleOutcome.superseded);
      await close;
      expect(f.steps, _rollbackAfter('verify'));
      expect(f.channel.connectCount, 1);
    },
  );

  for (final failure in [..._stopSteps, 'all', 'lost', 'replaced']) {
    test('unconfirmed $failure drains the port and prevents reuse', () async {
      final f = _Fixture();
      await f.open();
      await f.backend.startTunnel(f);
      if (failure == 'lost') {
        final crash = f.backend.crashes.first;
        f.channel.inner.disconnect();
        await crash;
      } else if (failure == 'replaced') {
        f.channel.inner.replaceSilently();
      } else {
        f.failures.addAll(failure == 'all' ? _stopSteps : [failure]);
      }
      await expectLater(
        f.backend.stopTunnel(),
        throwsStateErrorWith('Tunnel cleanup unconfirmed'),
      );
      await expectLater(f.backend.startTunnel(f), throwsStateError);
      await expectLater(f.backend.restart(), throwsStateError);
      await expectLater(f.backend.close(), throwsStateError);
      expect(f.channel.isClosed, isTrue);
      expect(f.channel.connectCount, 1);
      final disconnected = failure == 'lost' || failure == 'replaced';
      expect(f.steps, [
        ..._startSteps,
        if (disconnected) 'release' else ..._stopSteps,
      ]);
    });
  }
}
