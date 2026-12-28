import 'dart:async';

import 'package:fl_clash/common/app_localizations.dart';
import 'package:fl_clash/core/desktop/model.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../test/core/api/fake_channel.dart';
import '../flutter/ohos_backend.dart';
import '../flutter/ohos_tunnel.dart';
import 'session_channel.dart';

HarmonyBackend _createBackend(
  TestSessionChannel channel, {
  Future<void> Function()? start,
}) {
  final backend = HarmonyBackend(channel: channel, start: start ?? noopStart);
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
    final channel = TestSessionChannel();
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
    final channel = TestSessionChannel();
    final backend = _createBackend(channel);

    final rejected = backend.start();
    final rejection = expectLater(
      rejected,
      throwsStateErrorWith('Unexpected HarmonyOS core session'),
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
    final channel = TestSessionChannel();
    final backend = _createBackend(channel);

    final rejected = backend.start();
    final rejection = expectLater(
      rejected,
      throwsStateErrorWith('Unexpected HarmonyOS core session'),
    );
    await channel.waitForHello(1);
    channel.answerHello(privileged: true);
    await rejection;

    expect(channel.generation, isNull);
    expect(channel.disconnectedGenerations, [1]);
    expect(backend.lifecycleRevision, 1);
  });

  test('recovers after a launch failure', () async {
    final channel = TestSessionChannel();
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
    final failure = expectLater(failed, throwsStateErrorWith('launch failed'));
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
    final channel = TestSessionChannel();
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
    final channel = TestSessionChannel();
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
    final channel = TestSessionChannel();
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
    final channel = TestSessionChannel();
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
    final channel = TestSessionChannel();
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

    await expectLater(backend.start(), throwsStateErrorWith('Core closed'));
    await expectLater(backend.restart(), throwsStateErrorWith('Core closed'));
    expect(backend.lifecycleRevision, 2);
  });

  test(
    'close supersedes an in-flight start and rejects later starts',
    () async {
      final channel = TestSessionChannel();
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
      await expectLater(backend.restart(), throwsStateErrorWith('Core closed'));
    },
  );

  for (final missing in [...harmonyMethods, ...harmonyCapabilities]) {
    test('refuses a session without $missing', () async {
      final channel = TestSessionChannel();
      final backend = _createBackend(channel);
      final rejected = expectLater(backend.start(), throwsStateError);
      await channel.waitForHello(1);
      channel.answerHello(
        methods: harmonyMethods.difference({missing}),
        capabilities: harmonyCapabilities.difference({missing}),
      );
      await rejected;
      expect(channel.generation, isNull);
    });
  }

  for (final state in ['running', 'failed', 'unknown']) {
    test('never adopts an engine already $state', () async {
      final channel = TestSessionChannel();
      final backend = _createBackend(channel);
      final rejected = expectLater(backend.start(), throwsStateError);
      await channel.waitForHello(1);
      channel.answerHello(state: state);
      await rejected;
      expect(channel.inner.calls('engine.stop'), isEmpty);
    });
  }

  test('refuses a configured engine with an existing fault', () async {
    final channel = TestSessionChannel();
    final backend = _createBackend(channel);
    final rejected = expectLater(backend.start(), throwsStateError);
    await channel.waitForHello(1);
    channel.answerHello(state: 'configured', faulted: true);
    await rejected;
    expect(channel.generation, isNull);
    expect(channel.inner.calls('engine.stop'), isEmpty);
  });

  for (final close in [false, true]) {
    test(
      'an unanswered hello cannot hold up ${close ? 'close' : 'restart'}',
      () async {
        final channel = TestSessionChannel();
        final backend = _createBackend(channel);
        final first = backend.start();
        await channel.waitForHello(1);
        final lateId = channel.inner.lastCall('core.hello')['id'];
        final last = close ? backend.close() : backend.restart();
        expect(
          (await first.timeout(const Duration(seconds: 1))).outcome,
          CoreLifecycleOutcome.superseded,
        );
        if (!close) {
          await channel.waitForHello(2);
          channel.inner.answer(lateId, helloBody);
          channel.answerHello();
        }
        expect((await last).outcome, CoreLifecycleOutcome.applied);
        expect(channel.disconnectedGenerations, [1]);
      },
    );
  }
}
