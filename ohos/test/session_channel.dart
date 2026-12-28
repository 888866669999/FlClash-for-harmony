import 'dart:async';
import 'dart:typed_data';

import 'package:fl_clash/core/api/frame_channel.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../test/core/api/fake_channel.dart';
import '../flutter/ohos_tunnel.dart';

final class TestSessionChannel implements SessionFrameChannel {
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

  void answerHello({
    String os = 'ohos',
    bool privileged = false,
    Iterable<String> capabilities = harmonyCapabilities,
    Iterable<String> methods = harmonyMethods,
    String state = 'created',
    bool faulted = false,
  }) {
    inner.answerHello(
      extra: {
        'platform': {
          'os': os,
          'privileged': privileged,
          'capabilities': capabilities.toList(),
        },
        'methods': methods.toList(),
        'engine': {
          'state': state,
          if (faulted)
            'faults': [
              {'service': 'tun', 'reason': 'other', 'message': 'fault'},
            ],
        },
      },
    );
  }
}

Matcher throwsStateErrorWith(String message) => throwsA(
  isA<StateError>().having((error) => error.message, 'message', message),
);

Future<void> noopStart() async {}
