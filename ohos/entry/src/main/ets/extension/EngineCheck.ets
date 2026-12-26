import { fileIo as fs } from '@kit.CoreFileKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { CoreClient, EngineStatus } from './CoreClient';
import { Lease } from '../service/TunnelCoordinator';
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

function diagnosticProfile(port?: number): string {
  const routes = port === undefined ? 'rules:\n' : `proxies:
  - {name: LOCAL-CHECK, type: http, server: 127.0.0.1, port: ${port}}
rules:
  - IP-CIDR,192.0.2.2/32,LOCAL-CHECK,no-resolve
`;
  return PROFILE + routes + '  - MATCH,REJECT\n';
}

interface Profile {
  path: string;
}

interface ValidateParams {
  profile: Profile;
}

interface InitParams {
  home: string;
}

interface StateParams {
  credit: number;
}

interface WholeSource {
  whole: Profile;
}

interface ApplyParams {
  source: WholeSource;
}

interface Validation {
  issues: Object[];
}

interface Applied {
  warnings: Object[];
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

interface Tun {
  enable: boolean;
}

interface General {
  fellBack?: boolean;
  port: number;
  socksPort: number;
  redirPort: number;
  tproxyPort: number;
  mixedPort: number;
  allowLan: boolean;
  mode: string;
  geoAutoUpdate: boolean;
  tun: Tun;
}

interface Rule {
  type: string;
  payload?: string;
  disabled?: boolean;
  target: string;
}

interface RuleList {
  rules: Rule[];
}

interface StateReply {
  snapshot: EngineStatus;
}

function healthy(engine: EngineStatus, states: string[]): boolean {
  return !!engine && states.includes(engine.state) && (engine.faults === undefined ||
    (Array.isArray(engine.faults) && engine.faults.length === 0));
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

function verifyGeneral(value: General): void {
  if ((value.fellBack !== undefined && value.fellBack !== false) || value.port !== 0 || value.socksPort !== 0 ||
    value.redirPort !== 0 || value.tproxyPort !== 0 || value.mixedPort !== 0 || value.allowLan !== false ||
    value.mode !== 'rule' || value.geoAutoUpdate !== false || value.tun?.enable !== false) {
    throw new Error('Unexpected active profile');
  }
}

let checking = false;

export class EngineCheck {
  private readonly active: () => boolean;
  private stage: string = 'open';

  private readonly lease?: Lease;

  constructor(active: () => boolean, lease?: Lease) {
    this.active = active;
    this.lease = lease;
  }

  private enter(stage: string): void {
    if (!this.active()) {
      throw new Error('Extension stopped');
    }
    this.stage = stage;
  }

  private async configure(client: CoreClient, home: string, system: boolean): Promise<void> {
    this.enter('profile');
    const profile = await prepare(home, diagnosticProfile(system ? client.prepareProxy() : undefined));
    this.enter('init');
    const init: InitParams = { home };
    await client.call('core.init', init);
    this.enter('validate');
    const validate: ValidateParams = { profile };
    const validation = await client.call('config.validate', validate) as Validation;
    if (!Array.isArray(validation.issues) || validation.issues.length !== 0) {
      throw new Error('Invalid diagnostic profile');
    }
    this.enter('apply');
    const apply: ApplyParams = { source: { whole: profile } };
    const result = await client.call('config.apply', apply) as Applied;
    if (!Array.isArray(result.warnings) || result.warnings.length !== 0) {
      throw new Error('Profile was not applied cleanly');
    }
    this.enter('general');
    verifyGeneral(await client.call('config.general') as General);
    this.enter('rules');
    const list = await client.call('rule.list') as RuleList;
    const last = system ? 1 : 0;
    if (!Array.isArray(list.rules) || list.rules.length !== last + 1 || list.rules[last]?.type !== 'Match' ||
      list.rules[last].target !== 'REJECT' || list.rules[last].disabled ||
      (system && (list.rules[0]?.type !== 'IPCIDR' || list.rules[0].payload !== '192.0.2.2/32' ||
      list.rules[0].target !== 'LOCAL-CHECK' || list.rules[0].disabled))) {
      throw new Error('Unexpected routing rule');
    }
    this.enter('configured');
    await this.verifyState(client, 'configured');
    hilog.info(0, 'CoreProbe', 'extension.configured');
  }

  private async verifyState(client: CoreClient, state: string): Promise<void> {
    // A zero-credit watch returns the snapshot but emits no events before this short session closes.
    const params: StateParams = { credit: 0 };
    const result = await client.call('engine.state', params) as StateReply;
    if (!healthy(result.snapshot, [state])) {
      throw new Error('Unexpected engine state or service faults');
    }
  }

  private async shutdown(client: CoreClient, method: string): Promise<void> {
    const cleanup = client.disconnected ? new CoreClient() : client;
    try {
      if (cleanup !== client) {
        await cleanup.hello();
      }
      await cleanup.call(method);
      if (method === 'engine.stop') {
        await this.verifyState(cleanup, 'configured');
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
        await system.verify(client);
        this.enter('proxy');
        await system.checkTraffic(client);
      } else {
        await client.checkLoopback();
      }
      this.enter('tun.state');
      await this.verifyState(client, 'running');
      this.enter('verified');
      hilog.info(0, 'CoreProbe', system ? 'extension.vpn_verified' : 'extension.loopback');
      if (this.lease && system) {
        await this.maintain(client, system, this.lease);
      }
    } finally {
      this.lease?.releasing();
      await this.stop(client, 'tun.stop');
    }
  }

  private async maintain(client: CoreClient, system: SystemTunnel, lease: Lease): Promise<void> {
    const monitor = new ServiceClient(() => lease.failed());
    try {
      await monitor.watch();
      this.enter('hold');
      if (client.route() !== 'tunnel') {
        throw new Error('Lost test route');
      }
      await lease.hold(async () => {
        this.enter('repeat');
        if (client.route() !== 'tunnel') {
          throw new Error('Lost test route');
        }
        await system.checkTraffic(client);
      });
    } finally {
      monitor.close();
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
    if (this.lease && owned) {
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
      await this.verifyState(client, 'running');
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
    if (system && !this.lease) {
      this.enter('restore');
      await system.waitForRoute(client, 'original');
      hilog.info(0, 'CoreProbe', 'extension.vpn_restored');
    }
  }

  async run(cacheDir: string, system?: SystemTunnel): Promise<void> {
    if (checking || !cacheDir || !this.active() || (this.lease && !system)) {
      throw new Error('Diagnostic unavailable');
    }
    checking = true;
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
      hilog.error(0, 'CoreProbe', 'extension.failed.%{public}s', this.stage);
      throw new Error('Core check failed');
    } finally {
      client?.close();
      checking = false;
    }
  }
}
