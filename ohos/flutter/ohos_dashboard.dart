import 'dart:async';

import 'package:fl_clash/core/api/core_api.dart';
import 'package:fl_clash/core/api/dto.dart';
import 'package:fl_clash/core/api/mapping.dart';
import 'package:fl_clash/enum/enum.dart';
import 'package:fl_clash/models/models.dart' show Group, Traffic;
import 'package:fl_clash/providers/providers.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

/// One read-only observation, never the application's live CoreManager scope.
final class HarmonyDashboard {
  final ProviderContainer container = ProviderContainer(
    overrides: [
      currentProfileProvider.overrideWithValue(null),
      coreHandlerProvider.overrideWith(
        (_) => throw StateError('No local Core in an observation'),
      ),
    ],
  );
  final _feeds = <StreamSubscription<Object?>>[];
  final _ended = Completer<void>();
  bool _stopped = false;
  bool _disposed = false;

  Future<void> get ended => _ended.future;

  final _snapshots = Completer<bool>();
  Future<bool> get snapshots => _snapshots.future;

  HarmonyDashboard(CoreApi api, {int? intervalMs}) {
    final generation = api.readySession;
    if (generation == null || (intervalMs != null && intervalMs != 250)) {
      container.dispose();
      throw StateError('Expected a ready observation and supported cadence');
    }
    container.read(coreStatusProvider.notifier).value = CoreStatus.connected;
    void bind<T>(Stream<T> stream, void Function(T) accept) {
      _feeds.add(
        stream.listen(
          (value) {
            if (_stopped) return;
            if (api.readySession != generation) {
              unawaited(stop());
              return;
            }
            try {
              accept(value);
            } catch (_) {
              unawaited(stop());
            }
          },
          onError: (Object _) => unawaited(stop()),
          onDone: () => unawaited(stop()),
        ),
      );
    }

    bind(api.watchEngineStatus(), (status) {
      _engine = status;
      container.read(serviceFaultsProvider.notifier).value = status.faults;
      _checkSnapshots();
    });
    bind(api.watchConnections(), _connections);
    bind(api.watchDns(), (batch) {
      container
          .read(dnsQueriesProvider.notifier)
          .addQueries(batch.entries.map(dnsQueryOf).toList());
      container
          .read(dnsQueryCountProvider.notifier)
          .update((count) => count + batch.entries.length + batch.dropped);
    });
    final worker = container.read(proxyWorkerProvider);
    worker.onFailed = (_) => unawaited(stop());
    bind(
      api.watchProxies().asyncMap((update) async {
        if (_stopped ||
            api.readySession != generation ||
            (!_groupsReady && update is! ProxiesReset)) {
          throw StateError('No current proxy snapshot');
        }
        worker.apply(update);
        final sort = container.read(proxiesStyleSettingProvider).sortType;
        return await worker.build(
              sortType: sort,
              delayMap: sort == ProxiesSortType.delay
                  ? container.read(delayDataSourceProvider)
                  : const {},
              selectedMap: const {},
              defaultTestUrl: container.read(patchClashConfigProvider).testUrl,
            ) ??
            const <Group>[];
      }),
      (groups) {
        _groupsReady = true;
        container.read(groupsProvider.notifier).value = groups;
        _checkSnapshots();
      },
    );
    bind(api.watchTraffic(intervalMs: intervalMs), (sample) {
      container.read(totalTrafficProvider.notifier).value = trafficOf(
        sample.totalUp,
        sample.totalDown,
      );
      container
          .read(trafficsProvider.notifier)
          .addTraffic(trafficOf(sample.up, sample.down));
    });
  }

  EngineStatus? _engine;
  bool _hasSnapshot = false;
  bool _groupsReady = false;

  EngineStatus? get engine => _engine;
  bool get hasSnapshot => _hasSnapshot;

  void _checkSnapshots() {
    if (!_stopped &&
        _engine != null &&
        _hasSnapshot &&
        _groupsReady &&
        !_snapshots.isCompleted) {
      _snapshots.complete(true);
    }
  }

  void _connections(ConnectionUpdate update) {
    if (update is ConnectionsReset) _hasSnapshot = true;
    if (!_hasSnapshot) {
      unawaited(stop());
      return;
    }
    final change = container.read(connectionBookProvider).apply(update);
    container.read(requestsProvider.notifier).update((log) {
      final next = log.open(change.opened).updateTraffic(change.counters);
      return change.closed.isEmpty
          ? next
          : next.close(change.closed, DateTime.now(), ends: change.ended);
    });
    if (change.opened.isNotEmpty) {
      container
          .read(requestCountProvider.notifier)
          .update((count) => count + change.opened.length);
    }
    _checkSnapshots();
  }

  Future<void> stop() {
    if (!_stopped) {
      _stopped = true;
      _ended.complete(_stop());
    }
    return ended;
  }

  Future<void> _stop() async {
    try {
      container.read(proxyWorkerProvider).close();
      await Future.wait([for (final feed in _feeds) feed.cancel()]);
    } finally {
      _feeds.clear();
      _engine = null;
      _hasSnapshot = false;
      _groupsReady = false;
      container.read(groupsProvider.notifier).value = const [];
      container.read(coreStatusProvider.notifier).value =
          CoreStatus.disconnected;
      container.read(connectionBookProvider).clear();
      container.read(requestsProvider.notifier).startOver();
      container.read(requestCountProvider.notifier).value = 0;
      container.read(dnsQueriesProvider.notifier).startOver();
      container.read(dnsQueryCountProvider.notifier).value = 0;
      container.read(trafficsProvider.notifier).clear();
      container.read(totalTrafficProvider.notifier).value = const Traffic();
      if (!_snapshots.isCompleted) _snapshots.complete(false);
    }
  }

  Future<void> dispose() async {
    try {
      await stop();
    } finally {
      if (!_disposed) {
        _disposed = true;
        container.dispose();
      }
    }
  }
}
