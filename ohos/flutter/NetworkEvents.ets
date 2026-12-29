import { connection } from '@kit.NetworkKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { Any, EventSink, StreamHandler } from '@ohos/flutter_ohos';

interface Snapshot {
  wifi: boolean;
  vpn: boolean;
  uplink: string;
}

async function snapshot(current: () => boolean): Promise<Snapshot | undefined> {
  try {
    const network = await connection.getDefaultNet();
    const id = network.netId;
    if (!current() || !Number.isSafeInteger(id) || (id !== 0 && id < 100)) return undefined;
    let wifi = false;
    let uplink = '';
    if (id !== 0) {
      const caps = await connection.getNetCapabilities(network);
      if (!current() || !caps.networkCap?.includes(connection.NetCap.NET_CAPABILITY_INTERNET) ||
        !caps.networkCap.includes(connection.NetCap.NET_CAPABILITY_NOT_VPN) || !caps.bearerTypes.length ||
        caps.bearerTypes.includes(connection.NetBearType.BEARER_VPN)) return undefined;
      wifi = caps.bearerTypes.includes(connection.NetBearType.BEARER_WIFI);
      const name = (await connection.getConnectionProperties(network)).interfaceName;
      if (!current() || !name || !name.trim()) return undefined;
      uplink = `${id}:${name}`;
    }
    let vpn = false;
    for (const other of await connection.getAllNets()) {
      if (!current()) return undefined;
      if (other.netId === id) continue;
      const caps = await connection.getNetCapabilities(other);
      if (caps.bearerTypes.includes(connection.NetBearType.BEARER_VPN)) {
        vpn = true;
        break;
      }
    }
    if (!current() || (await connection.getDefaultNet()).netId !== id) return undefined;
    return { wifi, vpn, uplink };
  } catch {
    return undefined;
  }
}

function release(listener: connection.NetConnection): void {
  try {
    listener.unregister((error) => {
      if (error) hilog.warn(0, 'FlClash', 'Network observer removal failed');
    });
  } catch {
    hilog.warn(0, 'FlClash', 'Network observer unavailable');
  }
}

class Watch {
  private listener?: connection.NetConnection;
  private registered: boolean = false;
  private closed: boolean = false;
  private timer: number = -1;
  private registrationTimer: number = -1;
  private revision: number = 0;
  private retries: number = 0;
  private readonly sink: EventSink;

  constructor(sink: EventSink) {
    this.sink = sink;
  }

  refresh(): void {
    if (this.closed) return;
    this.changed();
    if (this.registrationTimer >= 0) clearTimeout(this.registrationTimer);
    this.observe(0);
  }

  private observe(attempt: number): void {
    if (this.closed || this.listener) return;
    this.registrationTimer = -1;
    try {
      const observer = connection.createNetConnection();
      this.listener = observer;
      const changed = (): void => {
        if (this.listener === observer && !this.closed) this.changed();
      };
      observer.on('netAvailable', changed);
      observer.on('netLost', changed);
      observer.on('netUnavailable', changed);
      observer.on('netCapabilitiesChange', changed);
      observer.on('netConnectionPropertiesChange', changed);
      observer.on('netBlockStatusChange', changed);
      observer.register((error) => {
        if (this.closed || this.listener !== observer) {
          if (!error) release(observer);
          return;
        }
        if (error) {
          this.retryRegistration(attempt);
        } else {
          this.registered = true;
          this.changed();
        }
      });
    } catch {
      this.retryRegistration(attempt);
    }
  }

  private retryRegistration(attempt: number): void {
    this.listener = undefined;
    hilog.warn(0, 'FlClash', 'Network observer registration failed');
    if (attempt < 3) {
      this.registrationTimer = setTimeout(() => this.observe(attempt + 1), 250 * (attempt + 1));
    }
  }

  private changed(): void {
    ++this.revision;
    if (this.timer < 0 || this.retries > 0) this.schedule(60);
    this.retries = 0;
  }

  private schedule(delay: number): void {
    if (this.timer >= 0) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.read(), delay);
  }

  private async read(): Promise<void> {
    this.timer = -1;
    if (this.closed) return;
    const revision = this.revision;
    const current = (): boolean => !this.closed && revision === this.revision;
    const next = await snapshot(current);
    if (!current()) return;
    if (!next) {
      if (++this.retries <= 3) this.schedule(250 * this.retries);
      else hilog.warn(0, 'FlClash', 'Network snapshot unavailable');
    } else {
      const value = new Map<string, Object>();
      value.set('wifi', next.wifi);
      value.set('vpn', next.vpn);
      if (next.uplink) value.set('uplink', next.uplink);
      this.sink.success(value);
      hilog.info(0, 'FlClash', 'Network snapshot delivered, uplink=%{public}s', String(!!next.uplink));
    }
  }

  close(): void {
    this.closed = true;
    if (this.timer >= 0) clearTimeout(this.timer);
    if (this.registrationTimer >= 0) clearTimeout(this.registrationTimer);
    if (this.registered && this.listener) release(this.listener);
    this.listener = undefined;
  }
}

export class NetworkEvents implements StreamHandler {
  private watch?: Watch;
  private detached: boolean = false;

  onListen(_args: Any, sink: EventSink): void {
    if (this.detached) return;
    this.watch?.close();
    this.watch = new Watch(sink);
    this.watch.refresh();
  }

  onCancel(_args: Any): void {
    this.watch?.close();
    this.watch = undefined;
  }

  foreground(): void {
    this.watch?.refresh();
  }

  detach(): void {
    this.detached = true;
    this.onCancel(null);
  }
}
