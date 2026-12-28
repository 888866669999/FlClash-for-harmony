import 'dart:async';
import 'dart:typed_data';

import 'package:fl_clash/common/app_localizations.dart';
import 'package:fl_clash/core/api/frame_channel.dart';
import 'package:fl_clash/core/desktop/model.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../test/core/api/fake_channel.dart';
import '../flutter/ohos_backend.dart';

final class _SessionChannel implements SessionFrameChannel {
  final FakeFrameChannel inner = FakeFrameChannel();
  final List<int> disconnectedGenerations = [];
  final List<({int count, Completer<void> completer})> _helloWaiters = [];
  int connectCount = 0;
  bool isClosed = false;

  @override
  Stream<Uint8List> get frames => inner.frames;

  @override
  Stream<ChannelEvent> get events => inner.events;

  @override
  int? get generation => inner.generation;

  int get helloCount => inner.calls('core.hello').length;

  @override
  Future<int> waitUntilConnected(Duration timeout) =>
      inner.waitUntilConnected(timeout);

  @override
  void connect() {
    connectCount++;
    inner.connect();
  }

  @override
  void disconnect([Object? error]) {
    final generation = inner.generation;
    if (generation != null) {
      disconnectedGenerations.add(generation);
    }
    inner.disconnect(error: error);
  }

  @override
  void send(List<int> frame) {
    inner.send(frame);
    _completeHelloWaiters();
  }

  @override
  Future<void> close() async {
    isClosed = true;
    await inner.close();
  }

  Future<void> waitForHello(int count) {
    if (helloCount >= count) {
      return Future<void>.value();
    }
    final completer = Completer<void>();
    _helloWaiters.add((count: count, completer: completer));
    return completer.future;
  }

  void _completeHelloWaiters() {
    final count = helloCount;
    if (count == 0) {
      return;
    }
    final ready = _helloWaiters
        .where((waiter) => waiter.count <= count)
        .toList();
    for (final waiter in ready) {
      _helloWaiters.remove(waiter);
      if (!waiter.completer.isCompleted) {
        waiter.completer.complete();
      }
    }
  }

  void answerHello({String os = 'ohos', bool privileged = false}) {
    inner.answerHello(
      extra: {
        'platform': {
          'os': os,
          'privileged': privileged,
          'capabilities': const <String>[],
        },
      },
    );
  }
}

Matcher _throwsStateError(String message) => throwsA(
  isA<StateError>().having((error) => error.message, 'message', message),
);

Future<void> _noopStart() async {}

HarmonyBackend _createBackend(
  _SessionChannel channel, {
  Future<void> Function()? start,
}) {
  final backend = HarmonyBackend(channel: channel, start: start ?? _noopStart);
  addTearDown(() async {
    await backend.close();
  });
  return backend;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() {
    loadAppLocalizations(const Locale('en'));
  });

  test('accepts a real ohos hello and coalesces a later start', () async {
    final channel = _SessionChannel();
    var starts = 0;
    final backend = _createBackend(
      channel,
      start: () async {
        starts++;
      },
    );

    expect(backend.lifecycleRevision, 0);
    final first = backend.start();
    await channel.waitForHello(1);
    expect(channel.inner.calls('core.hello'), hasLength(1));
    expect(
      channel.inner.lastCall('core.hello')['params'],
      containsPair('protocol', {'min': 1, 'max': 1}),
    );
    channel.answerHello();
    final applied = await first;

    expect(applied.revision, 1);
    expect(applied.outcome, CoreLifecycleOutcome.applied);
    expect(backend.lifecycleRevision, 1);
    expect(channel.connectCount, 1);
    expect(channel.generation, 1);

    final coalesced = await backend.start();

    expect(coalesced.revision, 2);
    expect(coalesced.outcome, CoreLifecycleOutcome.coalesced);
    expect(backend.lifecycleRevision, 2);
    expect(starts, 1);
    expect(channel.connectCount, 1);
    expect(channel.disconnectedGenerations, isEmpty);
    expect(channel.generation, 1);
    expect(channel.inner.calls('core.hello'), hasLength(1));
  });

  test('rejects a hello for another os and recovers on retry', () async {
    final channel = _SessionChannel();
    final backend = _createBackend(channel);

    final rejected = backend.start();
    final rejection = expectLater(
      rejected,
      _throwsStateError('Unexpected HarmonyOS core session'),
    );
    await channel.waitForHello(1);
    channel.answerHello(os: 'macos');
    await rejection;

    expect(channel.generation, isNull);
    expect(channel.disconnectedGenerations, [1]);
    expect(backend.lifecycleRevision, 1);

    final retry = backend.start();
    await channel.waitForHello(2);
    channel.answerHello();
    final applied = await retry;

    expect(applied.revision, 2);
    expect(applied.outcome, CoreLifecycleOutcome.applied);
    expect(channel.connectCount, 2);
    expect(channel.generation, 2);
  });

  test('rejects a privileged hello', () async {
    final channel = _SessionChannel();
    final backend = _createBackend(channel);

    final rejected = backend.start();
    final rejection = expectLater(
      rejected,
      _throwsStateError('Unexpected HarmonyOS core session'),
    );
    await channel.waitForHello(1);
    channel.answerHello(privileged: true);
    await rejection;

    expect(channel.generation, isNull);
    expect(channel.disconnectedGenerations, [1]);
    expect(backend.lifecycleRevision, 1);
  });

  test('recovers after a launch failure', () async {
    final channel = _SessionChannel();
    var attempts = 0;
    final backend = _createBackend(
      channel,
      start: () async {
        attempts++;
        if (attempts == 1) {
          throw StateError('launch failed');
        }
      },
    );

    final failed = backend.start();
    final failure = expectLater(failed, _throwsStateError('launch failed'));
    await failure;

    expect(channel.connectCount, 0);
    expect(channel.generation, isNull);

    final retry = backend.start();
    await channel.waitForHello(1);
    channel.answerHello();
    final applied = await retry;

    expect(applied.revision, 2);
    expect(applied.outcome, CoreLifecycleOutcome.applied);
    expect(attempts, 2);
    expect(channel.generation, 1);
  });

  test('a later start supersedes an in-flight start', () async {
    final channel = _SessionChannel();
    final firstEntered = Completer<void>();
    final releaseFirst = Completer<void>();
    var starts = 0;
    final backend = _createBackend(
      channel,
      start: () async {
        starts++;
        if (starts == 1) {
          firstEntered.complete();
          await releaseFirst.future;
        }
      },
    );

    final first = backend.start();
    await firstEntered.future;
    expect(backend.lifecycleRevision, 1);

    final second = backend.start();
    expect(backend.lifecycleRevision, 2);
    releaseFirst.complete();

    final firstResult = await first;
    expect(firstResult.revision, 1);
    expect(firstResult.outcome, CoreLifecycleOutcome.superseded);

    await channel.waitForHello(1);
    channel.answerHello();
    final secondResult = await second;

    expect(secondResult.revision, 2);
    expect(secondResult.outcome, CoreLifecycleOutcome.applied);
    expect(starts, 2);
    expect(channel.connectCount, 1);
    expect(channel.disconnectedGenerations, isEmpty);
    expect(channel.generation, 1);
  });

  test('reports unexpected loss once and allows a new handshake', () async {
    final channel = _SessionChannel();
    final backend = _createBackend(channel);
    final ready = backend.start();
    await channel.waitForHello(1);
    channel.answerHello();
    await ready;
    final lost = backend.crashes.first;
    channel.inner.disconnect(error: StateError('gone'));
    expect(await lost, currentAppLocalizations.coreUnavailableTip);
    final recovered = backend.start();
    await channel.waitForHello(2);
    channel.answerHello();
    expect((await recovered).outcome, CoreLifecycleOutcome.applied);
    expect(channel.connectCount, 2);
  });

  test('restart replaces the active session with a new generation', () async {
    final channel = _SessionChannel();
    var starts = 0;
    final backend = _createBackend(
      channel,
      start: () async {
        starts++;
      },
    );

    final started = backend.start();
    await channel.waitForHello(1);
    channel.answerHello();
    expect((await started).outcome, CoreLifecycleOutcome.applied);
    expect(channel.generation, 1);

    final restarted = backend.restart();
    await channel.waitForHello(2);
    expect(channel.disconnectedGenerations, [1]);
    channel.answerHello();
    final result = await restarted;

    expect(result.revision, 2);
    expect(result.outcome, CoreLifecycleOutcome.applied);
    expect(backend.lifecycleRevision, 2);
    expect(starts, 2);
    expect(channel.connectCount, 2);
    expect(channel.generation, 2);
  });

  test('the latest concurrent restart wins', () async {
    final channel = _SessionChannel();
    final restartEntered = Completer<void>();
    final releaseRestart = Completer<void>();
    var starts = 0;
    final backend = _createBackend(
      channel,
      start: () async {
        starts++;
        if (starts == 2) {
          restartEntered.complete();
          await releaseRestart.future;
        }
      },
    );

    final started = backend.start();
    await channel.waitForHello(1);
    channel.answerHello();
    await started;

    final firstRestart = backend.restart();
    await restartEntered.future;
    final secondRestart = backend.restart();
    expect(backend.lifecycleRevision, 3);
    releaseRestart.complete();

    final firstResult = await firstRestart;
    expect(firstResult.revision, 2);
    expect(firstResult.outcome, CoreLifecycleOutcome.superseded);

    await channel.waitForHello(2);
    channel.answerHello();
    final secondResult = await secondRestart;

    expect(secondResult.revision, 3);
    expect(secondResult.outcome, CoreLifecycleOutcome.applied);
    expect(starts, 3);
    expect(channel.connectCount, 2);
    expect(channel.disconnectedGenerations, [1]);
    expect(channel.generation, 2);
  });

  test('close disconnects the active session and is terminal', () async {
    final channel = _SessionChannel();
    final backend = _createBackend(channel);

    final started = backend.start();
    await channel.waitForHello(1);
    channel.answerHello();
    await started;

    final firstClose = backend.close();
    final secondClose = backend.close();
    expect(identical(firstClose, secondClose), isTrue);
    final result = await firstClose;

    expect(result.revision, 2);
    expect(result.outcome, CoreLifecycleOutcome.applied);
    expect(backend.lifecycleRevision, 2);
    expect(channel.generation, isNull);
    expect(channel.disconnectedGenerations, [1]);
    expect(channel.isClosed, isTrue);
    await expectLater(backend.crashes, emitsDone);

    await expectLater(backend.start(), _throwsStateError('Core closed'));
    await expectLater(backend.restart(), _throwsStateError('Core closed'));
    expect(backend.lifecycleRevision, 2);
  });

  test(
    'close supersedes an in-flight start and rejects later starts',
    () async {
      final channel = _SessionChannel();
      final entered = Completer<void>();
      final release = Completer<void>();
      var starts = 0;
      final backend = _createBackend(
        channel,
        start: () async {
          starts++;
          entered.complete();
          await release.future;
        },
      );

      final start = backend.start();
      await entered.future;
      final firstClose = backend.close();
      final secondClose = backend.close();
      expect(identical(firstClose, secondClose), isTrue);
      expect(backend.lifecycleRevision, 2);
      release.complete();

      final startResult = await start;
      expect(startResult.revision, 1);
      expect(startResult.outcome, CoreLifecycleOutcome.superseded);
      final closeResult = await firstClose;
      expect(closeResult.revision, 2);
      expect(closeResult.outcome, CoreLifecycleOutcome.applied);
      expect(starts, 1);
      expect(channel.connectCount, 0);
      expect(channel.generation, isNull);
      expect(channel.isClosed, isTrue);
      await expectLater(backend.crashes, emitsDone);
      await expectLater(backend.restart(), _throwsStateError('Core closed'));
    },
  );
}
