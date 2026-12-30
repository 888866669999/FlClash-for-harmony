import { fileIo as fs } from '@kit.CoreFileKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { CoreClient } from './CoreClient';
import { applyChecked, claimEngine, healthy, initialize, Profile, releaseEngine, verifyState } from './Configuration';
import { labRoutes } from './LabSelector';
import { Lease } from '../service/TunnelCoordinator';
import { TrafficTotals } from '../service/TunnelSnapshot';
import { NetworkMonitor } from './ServiceNetwork';
import { ServiceClient } from './ServiceClient';
import { SystemTunnel } from './SystemTunnel';

const PROFILE = `mixed-port: 0
allow-lan: false
mode: rule
geo-auto-update: false
profile:
  store-selected: false
dns:
  enable: false
geox-url:
  mmdb: ""
  asn: ""
  geosite: ""
`;

const SNAPSHOT_PROXY_COUNT = 1400;

function diagnosticProfile(port?: number): string {
  const routes = port === undefined ? 'rules:\n' : `proxies:
  - {name: LOCAL-CHECK, type: http, server: 127.0.0.1, port: ${port}}
rules:
  - IP-CIDR,192.0.2.2/32,LOCAL-CHECK,no-resolve
`;
  return PROFILE + routes + '  - MATCH,REJECT\n';
}

function snapshotProfile(): string {
  const proxies: string[] = [];
  for (let index = 0; index < SNAPSHOT_PROXY_COUNT; index++) {
    proxies.push(`  - {name: snapshot-${index}, type: http, server: 127.0.0.1, port: 1}`);
  }
  return PROFILE + 'proxies:\n' + proxies.join('\n') + '\nrules:\n  - MATCH,REJECT\n';
}

interface InheritedSource {
  kind: string;
  handle: number;
}

interface TunParams {
  source: InheritedSource;
  mtu: number;
  address: string[];
  dns: string[];
}

async function prepare(home: string, yaml: string): Promise<Profile> {
  try {
    if (!await fs.access(home)) {
      await fs.mkdir(home);
    }
    const path = home + '/reject.yaml';
    const file = await fs.open(path, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC);
    try {
      if (await fs.write(file.fd, yaml) !== yaml.length) {
        throw new Error('Incomplete diagnostic profile');
      }
    } finally {
      await fs.close(file);
    }
    return { path };
  } catch {
    throw new Error('Could not prepare the isolated profile');
  }
}

type LoopbackCheck = (client: CoreClient, lease: Lease) => Promise<void>;

export class EngineCheck {
  private readonly active: () => boolean;
  private stage: string = 'open';

  private readonly lease?: Lease;
  private readonly loopback?: LoopbackCheck;

  constructor(active: () => boolean, lease?: Lease, loopback?: LoopbackCheck) {
    this.active = active;
    this.lease = lease;
    this.loopback = loopback;
  }

  private enter(stage: string): void {
    if (!this.active()) {
      throw new Error('Extension stopped');
    }
    this.stage = stage;
  }

  private async configure(client: CoreClient, home: string, system: boolean): Promise<void> {
    this.enter('profile');
    const service = this.lease && system;
    const yaml = service ? PROFILE + labRoutes(client.prepareProxy(), client.prepareProxy(true)) :
      this.loopback ? snapshotProfile() : diagnosticProfile(system ? client.prepareProxy() : undefined);
    const profile = await prepare(home, yaml);
    const target = service ? 'GLOBAL' : (system ? 'LOCAL-CHECK' : '');
    this.enter('init');
    await initialize(client, home);
    await applyChecked(client, profile, (stage: string) => this.enter(stage), target);
    hilog.info(0, 'CoreProbe', 'extension.configured');
  }

  private async shutdown(client: CoreClient, method: string): Promise<void> {
    const cleanup = client.disconnected ? new CoreClient() : client;
    try {
      if (cleanup !== client) {
        await cleanup.hello();
      }
      await cleanup.call(method);
      if (method === 'engine.stop') {
        await verifyState(cleanup, 'configured');
        hilog.info(0, 'CoreProbe', 'extension.stopped');
      } else {
        hilog.info(0, 'CoreProbe', 'extension.tun_stopped');
      }
    } finally {
      if (cleanup !== client) {
        cleanup.close();
      }
    }
  }

  private async stop(client: CoreClient, method: string): Promise<void> {
    const connected = !client.disconnected;
    try {
      await this.shutdown(client, method);
    } catch {
      this.lease?.uncertain();
      this.stage = method;
      if (!this.lease && connected && client.disconnected) {
        await this.shutdown(client, method);
      }
      throw new Error('Could not confirm shutdown');
    }
  }

  private async checkTun(client: CoreClient, system?: SystemTunnel): Promise<void> {
    this.lease?.attaching();
    this.enter('vpn.create');
    const fd = system ? await system.create(client) : undefined;
    this.enter('adopt');
    try {
      const handle = client.prepareTun(fd);
      const params: TunParams = {
        source: { kind: 'inherited', handle }, mtu: 1400, address: ['192.0.2.1/30'], dns: []
      };
      this.enter('tun.start');
      await client.call('tun.start', params);
      this.enter(system ? 'route' : 'echo');
      hilog.info(0, 'CoreProbe', 'extension.tun_started');
      if (system) {
        await system.verify(client, this.lease);
        if (this.lease) {
          await this.maintain(client, system, this.lease);
          return;
        }
        this.enter('proxy');
        await system.checkTraffic(client);
      } else if (this.loopback && this.lease) {
        const pending: Promise<void> = this.loopback(client, this.lease);
        await pending;
        return;
      } else {
        await client.checkLoopback();
      }
      await this.verified(client, system !== undefined);
    } finally {
      this.lease?.releasing();
      await this.stop(client, 'tun.stop');
    }
  }

  private async verified(client: CoreClient, system: boolean): Promise<void> {
    this.enter('tun.state');
    await verifyState(client, 'running');
    this.enter('verified');
    hilog.info(0, 'CoreProbe', system ? 'extension.vpn_verified' : 'extension.loopback');
  }

  private checkRoute(client: CoreClient): void {
    if (client.route() !== 'tunnel') {
      throw new Error('Lost test route');
    }
  }

  private async verifyProxy(client: CoreClient, system: SystemTunnel, monitor: ServiceClient,
    target: boolean = false): Promise<number> {
    this.enter('selection');
    this.checkRoute(client);
    const alternate = await monitor.verifyProxy((selected: boolean) => {
      this.enter('proxy');
      this.checkRoute(client);
      return system.checkTraffic(client, selected);
    }, target);
    if (alternate !== target) {
      throw new Error('Incorrect proxy selection');
    }
    this.enter('delay');
    this.checkRoute(client);
    const delay = await monitor.measureDelay((selected: boolean) => system.serveDelay(selected), alternate);
    this.enter('rule');
    this.checkRoute(client);
    hilog.info(0, 'CoreProbe', 'extension.delay_verified');
    hilog.info(0, 'CoreProbe', alternate ? 'extension.selector_alternate' : 'extension.selector_primary');
    hilog.info(0, 'CoreProbe', 'extension.rule_verified');
    return delay;
  }

  private async maintain(client: CoreClient, system: SystemTunnel, lease: Lease): Promise<void> {
    const monitor = new ServiceClient(() => lease.failed());
    let network: NetworkMonitor | undefined;
    lease.onStop(() => monitor.close());
    try {
      this.enter('monitor');
      await monitor.watch();
      this.enter('connections');
      await monitor.watchConnections();
      this.enter('proxies');
      await monitor.watchProxies();
      this.enter('traffic');
      const initial = await monitor.sampleTraffic();
      const firstDelay = await this.verifyProxy(client, system, monitor);
      await this.verified(client, true);
      this.enter('network');
      network = new NetworkMonitor(monitor, lease);
      await network.start();
      this.enter('hold');
      this.checkRoute(client);
      await lease.hold(firstDelay, (alternate: boolean) => this.verifyProxy(client, system, monitor, alternate),
        async (): Promise<TrafficTotals> => {
          const current = await monitor.sampleTraffic();
          return { upload: current.upload - initial.upload, download: current.download - initial.download };
        });
    } finally {
      lease.releasing();
      try {
        await network?.close();
      } catch {
        lease.uncertain();
      }
    }
  }

  private async remove(client: CoreClient, system: SystemTunnel): Promise<void> {
    const owned = system.owned;
    let confirmed = true;
    try {
      await system.destroy();
    } catch {
      confirmed = false;
    }
    if (owned) {
      try {
        await system.waitForRoute(client, 'original');
        hilog.info(0, 'CoreProbe', 'extension.vpn_restored');
      } catch {
        confirmed = false;
      }
    }
    if (!confirmed) {
      this.lease?.uncertain();
      throw new Error('VPN removal unconfirmed');
    }
  }

  private async exercise(client: CoreClient, system?: SystemTunnel): Promise<void> {
    this.enter('start');
    try {
      await client.call('engine.start');
      this.enter('running');
      await verifyState(client, 'running');
      hilog.info(0, 'CoreProbe', 'extension.running');
      await this.checkTun(client, system);
    } finally {
      this.lease?.releasing();
      try {
        await this.stop(client, 'engine.stop');
      } finally {
        if (system) {
          await this.remove(client, system);
        }
      }
    }
  }

  async run(cacheDir: string, system?: SystemTunnel): Promise<void> {
    if (!cacheDir || !this.active() || (this.lease && !system && !this.loopback) ||
      (this.loopback && (!this.lease || system))) {
      throw new Error('Diagnostic unavailable');
    }
    claimEngine();
    let client: CoreClient | undefined;
    try {
      client = new CoreClient();
      this.enter('hello');
      hilog.info(0, 'CoreProbe', 'hello.start');
      const initial = await client.hello();
      if (!healthy(initial, ['created', 'initialized', 'configured'])) {
        throw new Error('Engine is not idle');
      }
      hilog.info(0, 'CoreProbe', 'hello.verified');
      const home = cacheDir + (this.lease ? '/local-service' : '/core-probe');
      await this.configure(client, home, system !== undefined);
      await this.exercise(client, system);
      if (!this.lease) {
        this.enter('done');
      }
    } catch {
      if (this.lease?.cancelled()) {
        hilog.info(0, 'CoreProbe', 'extension.cancelled.%{public}s', this.stage);
        return;
      }
      hilog.error(0, 'CoreProbe', 'extension.failed.%{public}s', this.stage);
      throw new Error('Core check failed');
    } finally {
      client?.close();
      releaseEngine();
    }
  }
}
