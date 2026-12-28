import 'dart:io';

import 'package:fl_clash/common/app_localizations.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';

import '../flutter/ohos_backend.dart';
import '../flutter/vpn/vpn_port.dart';
import 'session_channel.dart';
import 'vpn/system_check.dart';

const _platform = MethodChannel('org.flclash.harmony/platform');
const _id = '2f147108-723a-430c-84ce-6d85fed719ef';

final class _Run {
  final channel = TestSessionChannel();
  late final backend = HarmonyBackend(channel: channel, start: noopStart);
  final steps = <String>[];
  final Directory cache;
  bool valid = true;
  int liveness = 0;
  int? loseAt;
  int? failAt;
  int? stallAt;
  int? changeAfter;
  String? stopAt;
  Future<void>? stopped;

  void interrupt(String step) {
    if (step != stopAt) return;
    stopAt = null;
    stopped = backend.stopTunnel();
  }

  String? expireAt;
  bool running = false;
  String? failure;
  int sub = 0;
  int count = 0;
  String? yaml;

  _Run(this.cache);

  Future<Object?> platform(MethodCall call) async {
    steps.add(call.method);
    interrupt(call.method);
    if (call.method == 'vpn.launch' && failure == 'changed') valid = false;
    if (call.method == 'vpn.denied') return failure == 'denied';
    return null;
  }

  Future<void> open() async {
    channel.inner.sentListener = respond;
    await backend.start();
  }

  void respond(Map<String, Object?> request) {
    final name = request['method'] as String;
    if (name.startsWith(r'$/')) return;
    steps.add(name);
    interrupt(name);
    if (expireAt == name || (name == 'core.stats' && changeAfter == count)) {
      valid = false;
    }
    if (name == 'core.hello') {
      channel.answerHello(state: 'configured');
      return;
    }
    final id = request['id'];
    if (name == 'config.validate') {
      final arg = request['params'] as Map;
      yaml = File((arg['profile'] as Map)['path'] as String).readAsStringSync();
      if (failure == 'replace') valid = false;
    }
    if (name == 'engine.start') running = true;
    if (name == 'engine.stop') running = false;
    if (failure == name) {
      channel.inner.fail(id, {'code': -32603, 'message': 'unconfirmed'});
      return;
    }
    final Map<String, Object?> result = switch (name) {
      'config.validate' => {
        'issues': [if (failure == 'issues') {}],
      },
      'config.apply' => {
        if (failure != 'receipt') 'warnings': [if (failure == 'warnings') {}],
      },
      'config.general' => {
        'mixedPort': failure == 'listener' ? 7890 : 0,
        'port': 0,
        'redirPort': 0,
        'socksPort': 0,
        'tproxyPort': 0,
        'allowLan': false,
        'mode': 'rule',
        'geoAutoUpdate': false,
        'tun': {'enable': failure == 'auto'},
      },
      'rule.list' => {
        'rules': [
          {
            'type': 'IPCIDR',
            'payload': '192.0.2.2/32',
            'target': 'LOCAL-CHECK',
          },
          {'type': 'Match', 'target': failure == 'rules' ? 'DIRECT' : 'REJECT'},
        ],
      },
      'engine.state' => {
        'sub': ++sub,
        'snapshot': {'state': running ? 'running' : 'configured'},
      },
      'core.stats' => {
        'rss': 1000,
        'tun': {
          'rxPackets': count * 3,
          'rxDropped': failure == 'drop' ? count : 0,
          'tcpAccepted': failure == 'counter'
              ? 0
              : count == stallAt
              ? count - 1
              : count,
          'txErrors': failure == 'tx' ? 1 : 0,
          'tcpRefused': 0,
        },
      },
      _ => {},
    };
    channel.inner.answer(id, result);
  }

  Future<void> run() => checkSystemVpn(
    backend,
    () => valid,
    () async {
      steps.add('restore');
      return failure != 'restore';
    },
    prepare: (check) async => VpnPort(
      '/private/files/vpn',
      _id,
      cache.path,
      check,
      call: (_, _, action) async {
        steps.add(action);
        if (action == 'alive' && ++liveness == loseAt) return 0;
        interrupt(action);
        if (action == 'traffic') {
          interrupt('connection.${++count}');
          if (count == failAt) return 0;
        }
        if (failure == 'missing' && action == 'closed') {
          throw StateError('unconfirmed');
        }
        return action == 'prepare' ? 16789 : 1;
      },
      install: (_, attach) {
        steps.add(attach ? 'adopt' : 'detach');
        return attach ? 37 : 1;
      },
    ),
  );
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  final messenger =
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
  late _Run r;
  setUp(() async {
    loadAppLocalizations(const Locale('en'));
    r = _Run(await Directory.systemTemp.createTemp('flclash-check-'));
    messenger.setMockMethodCallHandler(_platform, r.platform);
    await r.open();
  });
  tearDown(() async {
    messenger.setMockMethodCallHandler(_platform, null);
    try {
      expect(r.cache.listSync(), isEmpty);
      try {
        await r.backend.close();
      } on StateError {
        expect(r.failure, 'missing');
      }
    } finally {
      await r.cache.delete(recursive: true);
    }
  });

  test(
    'one session validates, runs, measures, drains and restores in order',
    () async {
      await r.run();
      expect(r.yaml, contains('server: 127.0.0.1, port: 16789'));
      expect(r.yaml, endsWith('  - MATCH,REJECT\n'));
      expect(r.channel.connectCount, 1);
      expect(r.count, 3);
      expect(r.steps.where((step) => step == 'core.stats'), hasLength(4));
      for (final step in [
        'open',
        'take',
        'adopt',
        'tun.start',
        'tun.stop',
        'detach',
        'restore',
      ]) {
        expect(
          r.steps.where((item) => item == step),
          hasLength(1),
          reason: step,
        );
      }
      expect(
        r.steps,
        containsAllInOrder([
          'vpn.launch',
          'ready',
          'config.validate',
          'config.apply',
          'rule.list',
          'engine.start',
          'open',
          'take',
          'adopt',
          'tun.start',
          'protect',
          'core.stats',
          for (var i = 0; i < 3; i++) ...['alive', 'traffic', 'core.stats'],
          'tun.stop',
          'engine.stop',
          'detach',
          'drop',
          'closed',
          'reset',
          'vpn.finish',
          'restore',
        ]),
      );
      expect(r.running, isFalse);
    },
  );
  for (final (step, prohibited, connections) in const [
    ('prepare', 'vpn.launch', 0),
    ('vpn.launch', 'ready', 0),
    ('ready', 'config.validate', 0),
    ('config.validate', 'config.apply', 0),
    ('config.apply', 'engine.start', 0),
    ('engine.start', 'open', 0),
    ('take', 'adopt', 0),
    ('protect', 'traffic', 0),
    ('connection.1', null, 1),
    ('connection.2', null, 2),
    ('connection.3', null, 3),
  ]) {
    test(
      'stop at $step cancels the entire transaction, not the next one',
      () async {
        r.stopAt = step;
        await expectLater(r.run(), throwsStateError);
        expect(r.stopped, isNotNull);
        await r.stopped;
        if (prohibited != null) expect(r.steps, isNot(contains(prohibited)));
        expect(r.count, connections);
        expect(r.running, isFalse);
        expect(r.steps.where((s) => s == 'vpn.finish'), hasLength(1));
        expect(r.steps.contains('restore'), r.steps.contains('config.apply'));
        r.steps.clear();
        r.count = 0;
        await r.run();
        expect(r.count, 3);
        expect(r.steps.last, 'restore');
      },
    );
  }

  for (final connection in [1, 2, 3]) {
    for (final failure in ['traffic', 'counter', 'profile']) {
      test(
        '$failure invalidates connection $connection and closes the same tunnel',
        () async {
          if (failure == 'traffic') r.failAt = connection;
          if (failure == 'counter') r.stallAt = connection;
          if (failure == 'profile') r.changeAfter = connection;
          await expectLater(r.run(), throwsStateError);
          expect(r.count, connection);
          expect(r.steps.where((s) => s == 'adopt'), hasLength(1));
          expect(r.steps.where((s) => s == 'restore'), hasLength(1));
          expect(
            r.steps,
            containsAllInOrder([
              'tun.start',
              'traffic',
              'tun.stop',
              'engine.stop',
              'detach',
              'drop',
              'closed',
              'reset',
              'vpn.finish',
              'restore',
            ]),
          );
          expect(r.running, isFalse);
        },
      );
    }
  }
  for (final (index, prohibited) in const [
    (1, 'config.apply'),
    (2, 'engine.start'),
    (3, 'adopt'),
    (4, 'traffic'),
    (5, null),
    (6, null),
    (7, null),
  ]) {
    test('extension loss at checkpoint $index cannot report success', () async {
      r.loseAt = index;
      await expectLater(r.run(), throwsStateError);
      expect(r.liveness, index);
      expect(r.count, (index - 4).clamp(0, 3));
      if (prohibited != null) expect(r.steps, isNot(contains(prohibited)));
      expect(r.steps.contains('restore'), index > 1);
      expect(r.steps.contains('engine.stop'), index > 2);
      expect(r.steps.contains('detach'), index > 3);
      expect(
        r.steps,
        containsAllInOrder(['drop', 'closed', 'reset', 'vpn.finish']),
      );
      expect(r.running, isFalse);
    });
  }
  for (final (stage, prohibited) in const [
    ('engine.state', 'engine.start'),
    ('engine.start', 'open'),
    ('tun.start', 'protect'),
    ('core.stats', 'traffic'),
  ]) {
    test('a profile change during $stage prevents $prohibited', () async {
      r.expireAt = stage;
      await expectLater(r.run(), throwsStateError);
      expect(r.steps, contains(stage));
      expect(r.steps, isNot(contains(prohibited)));
      expect(r.steps, containsAllInOrder(['closed', 'vpn.finish', 'restore']));
      expect(r.running, isFalse);
    });
  }
  for (final name in ['denied', 'changed', 'replace', 'issues']) {
    test('$name prevents writes and does not reapply a profile', () async {
      r.failure = name;
      await expectLater(r.run(), throwsStateError);
      expect(r.steps, isNot(contains('config.apply')));
      expect(r.steps, isNot(contains('engine.start')));
      expect(r.steps, isNot(contains('restore')));
      expect(r.steps.last, 'vpn.finish');
    });
  }
  for (final name in [
    'config.apply',
    'receipt',
    'warnings',
    'listener',
    'auto',
    'rules',
  ]) {
    test('$name never starts and restores only after release', () async {
      r.failure = name;
      await expectLater(r.run(), throwsA(anything));
      expect(r.steps, isNot(contains('engine.start')));
      expect(
        r.steps,
        containsAllInOrder(['config.apply', 'closed', 'vpn.finish', 'restore']),
      );
    });
  }
  for (final name in ['counter', 'tx', 'drop', 'restore', 'missing']) {
    test('$name cannot count as successful verification', () async {
      r.failure = name;
      await expectLater(r.run(), throwsStateError);
      expect(
        r.steps,
        containsAllInOrder([
          'tun.start',
          'tun.stop',
          'engine.stop',
          'closed',
          'vpn.finish',
        ]),
      );
      expect(r.steps.contains('restore'), name != 'missing');
      expect(r.running, isFalse);
    });
  }
}
