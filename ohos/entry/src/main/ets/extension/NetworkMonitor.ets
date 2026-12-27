import { connection } from '@kit.NetworkKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { Lease } from '../service/TunnelCoordinator';
import { NetworkSnapshot, readNetwork } from './NetworkSnapshot';
import { ServiceClient } from './ServiceClient';

function register(listener: connection.NetConnection, changed: () => void): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    listener.on('netAvailable', changed);
    listener.on('netLost', changed);
    listener.on('netUnavailable', changed);
    listener.on('netCapabilitiesChange', changed);
    listener.on('netConnectionPropertiesChange', changed);
    listener.register((error) => {
      if (error) {
        reject(new Error('Cannot observe default network'));
      } else {
        resolve();
      }
    });
  });
}

function unregister(listener: connection.NetConnection): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    listener.unregister((error) => {
      if (error) {
        reject(new Error('Cannot remove network observer'));
      } else {
        hilog.info(0, 'CoreProbe', 'extension.network_unregistered');
        resolve();
      }
    });
  });
}

export class NetworkMonitor {
  private readonly client: ServiceClient;
  private readonly lease: Lease;
  private readonly listener: connection.NetConnection = connection.createNetConnection();
  private registration?: Promise<void>;
  private removal?: Promise<void>;
  private ready?: () => void;
  private abort?: () => void;
  private registered: boolean = false;
  private stopped: boolean = false;
  private busy: boolean = false;
  private timer: number = -1;
  private watchdog: number = -1;
  private sequence: number = 0;
  private last?: NetworkSnapshot;

  constructor(client: ServiceClient, lease: Lease) {
    this.client = client;
    this.lease = lease;
  }

  start(): Promise<void> {
    if (this.registration || !this.live()) {
      return Promise.reject(new Error('Network observer unavailable'));
    }
    return new Promise<void>((resolve, reject) => {
      this.ready = resolve;
      this.abort = () => reject(new Error('Network observer stopped'));
      this.lease.onStop(() => this.cancel());
      if (this.stopped) {
        return;
      }
      this.arm();
      this.registration = register(this.listener, () => this.changed());
      this.registration.then(() => {
        if (this.live()) {
          this.registered = true;
          hilog.info(0, 'CoreProbe', 'extension.network_registered');
          this.refresh();
        }
      }, () => this.fail());
    });
  }

  private live(): boolean {
    return !this.stopped && this.lease.active();
  }

  private arm(): void {
    if (this.watchdog < 0) {
      this.watchdog = setTimeout(() => this.fail(), 4500);
    }
  }

  private changed(): void {
    if (!this.registered || !this.live()) {
      return;
    }
    ++this.sequence;
    this.arm();
    if (!this.busy && this.timer < 0) {
      this.timer = setTimeout(() => this.refresh(), 150);
    }
  }

  private async report(next: NetworkSnapshot): Promise<void> {
    const last = this.last;
    const different = !last || next.netId !== last.netId || next.name !== last.name;
    if (last && !different && last.servers.join(',') === next.servers.join(',')) {
      return;
    }
    const switched = different && !!last && last.netId !== 0 && next.netId !== 0;
    await this.client.updateNetwork(next.servers, switched);
    if (this.live()) {
      this.last = next;
      hilog.info(0, 'CoreProbe', 'extension.network_reported');
    }
  }

  private async refresh(): Promise<void> {
    this.timer = -1;
    if (!this.live()) {
      return;
    }
    this.busy = true;
    const sequence = this.sequence;
    const next = await readNetwork(() => this.live() && sequence === this.sequence);
    if (next && this.live() && sequence === this.sequence) {
      try {
        await this.report(next);
      } catch {
        this.fail();
        return;
      }
    }
    this.busy = false;
    if (!this.live()) {
      return;
    }
    if (!next || sequence !== this.sequence) {
      this.timer = setTimeout(() => this.refresh(), sequence === this.sequence ? 500 : 150);
      return;
    }
    clearTimeout(this.watchdog);
    this.watchdog = -1;
    this.ready?.();
    this.ready = undefined;
    this.abort = undefined;
  }

  private fail(): void {
    if (this.live()) {
      this.cancel();
      this.lease.failed();
    }
  }

  private cancel(): void {
    if (this.stopped) {
      return;
    }
    this.stopped = true;
    clearTimeout(this.timer);
    clearTimeout(this.watchdog);
    this.abort?.();
    this.ready = undefined;
    this.abort = undefined;
    this.last = undefined;
  }

  close(): Promise<void> {
    this.cancel();
    if (!this.registration) {
      return Promise.resolve();
    }
    if (!this.removal) {
      const cleanup = this.registration.then(() => unregister(this.listener), () => {});
      this.removal = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Network cleanup unconfirmed')), 1500);
        cleanup.then(resolve, reject).finally(() => clearTimeout(timer));
      });
    }
    return this.removal;
  }
}
