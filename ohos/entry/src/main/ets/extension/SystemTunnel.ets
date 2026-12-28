import { vpnExtension } from '@kit.NetworkKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { Lease } from '../service/TunnelCoordinator';
import { CoreClient } from './CoreClient';
import { PlatformHost } from './PlatformHost';

interface StatsParams {
  view: string;
}

interface TunStats {
  rxPackets: number;
  tcpAccepted: number;
  txErrors: number;
  rxDropped: number;
  tcpRefused: number;
}

interface Stats {
  tun: TunStats;
}

export class SystemTunnel {
  private readonly context: vpnExtension.VpnExtensionContext;
  private readonly active: () => boolean;
  private connection?: vpnExtension.VpnConnection;
  private id: string = '';
  private closing?: Promise<void>;
  private host?: PlatformHost;

  constructor(context: vpnExtension.VpnExtensionContext, active: () => boolean) {
    this.context = context;
    this.active = active;
  }

  get owned(): boolean {
    return this.id.length > 0;
  }

  async create(client: CoreClient): Promise<number> {
    const bundle = this.context.applicationInfo.name;
    if (!bundle || !bundle.trim() || this.connection || !this.active() || client.route() !== 'original') {
      throw new Error('Missing application or initial route');
    }
    try {
      const vpn = vpnExtension.createVpnConnection(this.context);
      this.connection = vpn;
      const id = await vpn.generateVpnId();
      if (!id || !id.trim() || !this.active()) {
        throw new Error('No VPN ID');
      }
      const config: vpnExtension.VpnConfig = {
        vpnId: id, trustedApplications: [bundle], mtu: 1400, isBlocking: false,
        isIPv4Accepted: true, isIPv6Accepted: false, dnsAddresses: [],
        addresses: [{ address: { address: '192.0.2.1', family: 1 }, prefixLength: 30 }],
        routes: [{
          interface: '', destination: { address: { address: '192.0.2.2', family: 1 }, prefixLength: 32 },
          gateway: { address: '0.0.0.0', family: 1 }, hasGateway: false, isDefaultRoute: false
        }]
      };
      const fd = await vpn.create(config);
      this.id = id;
      hilog.info(0, 'CoreProbe', 'extension.vpn_created');
      if (!Number.isInteger(fd) || fd < 3 || fd > 2147483647 || !this.active()) {
        throw new Error('Invalid system TUN');
      }
      return fd;
    } catch {
      throw new Error('Could not create the test VPN');
    }
  }

  async waitForRoute(client: CoreClient, route: string): Promise<void> {
    for (let i = 0; i < 21 && (route === 'original' || this.active()); ++i) {
      if (client.route() === route) {
        return;
      }
      await new Promise<void>((resolve) => { setTimeout(resolve, 50); });
    }
    throw new Error('Unexpected route');
  }

  async verify(client: CoreClient, lease?: Lease): Promise<void> {
    await this.waitForRoute(client, 'tunnel');
    const vpn = this.connection;
    if (!vpn || !this.owned || !this.active()) {
      throw new Error('Tunnel not active');
    }
    hilog.info(0, 'CoreProbe', 'extension.vpn_routed');
    if (lease) {
      this.host = new PlatformHost(client.serviceProtection(), vpn, lease);
      await this.host.verify();
      if (!this.active() || client.route() !== 'tunnel') {
        throw new Error('Unexpected route after socket protection');
      }
      hilog.info(0, 'CoreProbe', 'extension.socket_batch_verified');
      return;
    }
    const fd = client.openSocket();
    if (!Number.isInteger(fd) || fd <= 0 || fd > 2147483647) {
      throw new Error('Invalid socket');
    }
    try {
      await vpn.protect(fd);
    } catch {
      throw new Error('Could not protect the probe socket');
    }
    if (!this.active() || client.checkProtection() !== true || client.route() !== 'tunnel') {
      throw new Error('Socket protection not confirmed');
    }
    hilog.info(0, 'CoreProbe', 'extension.vpn_protected');
  }

  private async counters(client: CoreClient): Promise<TunStats> {
    const params: StatsParams = { view: 'detail' };
    let result: Stats;
    try {
      result = await client.call('core.stats', params) as Stats;
    } catch {
      hilog.error(0, 'CoreProbe', 'extension.stats_failed.request');
      throw new Error('Could not read TUN counters');
    }
    const tun = result.tun;
    if (!this.active() || !this.owned || !tun || !Number.isSafeInteger(tun.rxPackets) || tun.rxPackets < 0 ||
      !Number.isSafeInteger(tun.rxDropped) || tun.rxDropped < 0 ||
      !Number.isSafeInteger(tun.tcpAccepted) || tun.tcpAccepted < 0) {
      hilog.error(0, 'CoreProbe', 'extension.stats_failed.snapshot');
      throw new Error('Invalid TUN counters');
    }
    if (tun.txErrors !== 0 || tun.tcpRefused !== 0) {
      const reason = tun.txErrors !== 0 ? 'tx' : 'refused';
      hilog.error(0, 'CoreProbe', 'extension.stats_failed.%{public}s', reason);
      throw new Error('Unexpected TUN errors');
    }
    return tun;
  }

  private async protectCoreSocket(fd: number): Promise<boolean> {
    const vpn = this.connection;
    if (!vpn || !this.owned || !this.active() || !Number.isInteger(fd) || fd < 3 || fd > 2147483647) {
      return false;
    }
    try {
      await vpn.protect(fd);
    } catch {
      return false;
    }
    if (!this.active() || !this.owned || this.closing) {
      return false;
    }
    hilog.info(0, 'CoreProbe', 'extension.proxy_protected');
    return true;
  }

  async checkTraffic(client: CoreClient, alternate: boolean = false): Promise<number | undefined> {
    let port: number | undefined;
    const before = await this.counters(client);
    if (!this.active()) {
      throw new Error('Tunnel check cancelled');
    }
    try {
      if (this.host) {
        port = await this.host.checkProxy(alternate);
      } else if (alternate) {
        throw new Error('Alternate proxy unavailable');
      } else {
        await client.checkProxy((fd: number, done: (ok: boolean) => void) => {
          this.protectCoreSocket(fd).then(done, () => done(false));
        });
      }
    } catch (error) {
      const stage = (error as Error)?.message;
      if (['host', 'interface', 'addresses', 'missing', 'flags', 'ambiguous', 'device',
        'readback', 'bind', 'random', 'connect', 'source', 'send', 'accept', 'handshake', 'upload', 'download',
        'protect', 'detach'].includes(stage)) {
        hilog.error(0, 'CoreProbe', 'extension.proxy_failed.%{public}s', stage);
      } else {
        hilog.error(0, 'CoreProbe', 'extension.proxy_failed.bridge');
      }
      throw new Error('Local proxy check failed');
    }
    if (!this.active()) {
      throw new Error('Tunnel check cancelled');
    }
    const after = await this.counters(client);
    if (after.rxDropped !== before.rxDropped) {
      hilog.error(0, 'CoreProbe', 'extension.stats_failed.drop');
      throw new Error('TUN drop counter changed during the test');
    }
    if (after.tcpAccepted !== before.tcpAccepted + 1 || after.rxPackets <= before.rxPackets) {
      hilog.error(0, 'CoreProbe', 'extension.stats_failed.traffic');
      throw new Error('Traffic did not cross the system tunnel');
    }
    hilog.info(0, 'CoreProbe', 'extension.proxy_verified');
    return port;
  }

  serveDelay(alternate: boolean): Promise<void> {
    if (!this.host || !this.owned || !this.active() || this.closing) {
      throw new Error('Inactive delay responder');
    }
    return this.host.serveDelay(alternate);
  }

  destroy(): Promise<void> {
    if (!this.owned || !this.connection) {
      return Promise.resolve();
    }
    if (this.closing) {
      return this.closing;
    }
    this.closing = this.release(this.connection, this.id).finally(() => {
      this.closing = undefined;
    });
    return this.closing;
  }

  private async release(vpn: vpnExtension.VpnConnection, id: string): Promise<void> {
    let drained = true;
    if (this.host) {
      try {
        await this.host.drain();
        hilog.info(0, 'CoreProbe', 'extension.socket_guard_drained');
      } catch {
        drained = false;
        hilog.error(0, 'CoreProbe', 'extension.socket_guard_pending');
      }
    }
    try {
      await vpn.destroy(id);
      this.id = '';
      hilog.info(0, 'CoreProbe', 'extension.vpn_destroyed');
    } catch {
      hilog.error(0, 'CoreProbe', 'extension.vpn_destroy_failed');
      throw new Error('Cannot confirm VPN removal');
    }
    if (!drained) {
      throw new Error('Socket protection cleanup unconfirmed');
    }
  }
}
