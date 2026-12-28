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
  bool running = false;
  String? failure;
  int sub = 0;
  int count = 0;
  String? yaml;

  _Run(this.cache);

  Future<Object?> platform(MethodCall call) async {
    steps.add(call.method);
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
          'tcpAccepted': failure == 'counter' ? 0 : count,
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
        if (action == 'traffic') count++;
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
          'traffic',
          'core.stats',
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
