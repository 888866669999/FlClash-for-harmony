import { vpnExtension } from '@kit.NetworkKit';
import { ServiceProtection } from 'libflclash_bridge.so';
import { Lease } from '../service/TunnelCoordinator';

export class PlatformHost {
  private readonly session: ServiceProtection;
  private readonly vpn: vpnExtension.VpnConnection;
  private readonly active: () => boolean;
  private closed: boolean = false;
  private failed: boolean = false;

  constructor(session: ServiceProtection, vpn: vpnExtension.VpnConnection, lease: Lease) {
    this.session = session;
    this.vpn = vpn;
    this.active = lease.active;
    lease.onStop(() => this.close());
  }

  private live(): boolean {
    return !this.closed && this.active();
  }

  private async protect(fd: number): Promise<boolean> {
    if (!Number.isInteger(fd) || fd < 3 || fd > 2147483647 || !this.live()) {
      return false;
    }
    try {
      await this.vpn.protect(fd);
    } catch {
      return false;
    }
    return this.live();
  }

  async verify(): Promise<void> {
    if (!this.live()) {
      throw new Error('Inactive protection owner');
    }
    this.session.openSocketGuard((fd: number, done: (ok: boolean) => void) => {
      this.protect(fd).then(done, () => done(false));
    });
    const batch: Promise<void> = this.session.checkSocketBatch();
    await batch;
    if (!this.live()) {
      throw new Error('Socket batch cancelled');
    }
  }

  async checkProxy(alternate: boolean): Promise<number> {
    if (!this.live()) {
      throw new Error('Inactive protection owner');
    }
    const check: Promise<number> = this.session.checkServiceProxy(alternate);
    const port = await check;
    if (!this.live()) {
      throw new Error('Proxy check cancelled');
    }
    return port;
  }

  serveDelay(alternate: boolean): Promise<void> {
    if (!this.live()) {
      throw new Error('Inactive protection owner');
    }
    return this.session.checkServiceDelay(alternate).then(() => {
      if (!this.live()) {
        throw new Error('Delay check cancelled');
      }
    });
  }

  private close(): void {
    if (!this.closed) {
      this.closed = true;
      try {
        this.session.closeSocketGuard();
      } catch {
        this.failed = true;
      }
    }
  }

  async drain(): Promise<void> {
    this.close();
    for (let i = 0; i <= 100 && !this.failed; ++i) {
      if (this.session.socketGuardDrained()) {
        return;
      }
      if (i < 100) {
        await new Promise<void>((resolve) => { setTimeout(resolve, 20); });
      }
    }
    throw new Error('Socket protection cleanup unconfirmed');
  }
}
