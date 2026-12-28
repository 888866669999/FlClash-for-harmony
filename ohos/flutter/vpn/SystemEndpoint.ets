import { vpnExtension } from '@kit.NetworkKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import * as endpoint from 'libflclash_vpn.so';
import { probeConfig } from './ProbeConfig';

export class SystemEndpoint {
  private readonly context: vpnExtension.VpnExtensionContext;
  private readonly request: string;
  private readonly stopped: () => void;
  private vpn?: vpnExtension.VpnConnection;
  private id: string = '';
  private descriptor: number = -1;
  private delivered: boolean = false;
  private listening: boolean = false;
  private closing: boolean = false;
  private busy: boolean = false;
  private protecting: boolean = false;
  private removal?: Promise<boolean>;
  private draining?: Promise<void>;
  private watchdog: number = -1;
  private timer: number = -1;

  constructor(context: vpnExtension.VpnExtensionContext, request: string, stopped: () => void) {
    this.context = context;
    this.request = request;
    this.stopped = stopped;
  }

  start(): void {
    if (this.listening || this.closing) return;
    if (!this.context.applicationInfo.name || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(this.request)) {
      hilog.warn(0, 'FlClashVpn', 'extension.invalid_request');
      this.close();
      return;
    }
    if (!endpoint.listen(this.context.filesDir)) {
      hilog.warn(0, 'FlClashVpn', 'endpoint.listen_failed');
      this.close();
      return;
    }
    this.listening = true;
    hilog.info(0, 'FlClashVpn', 'endpoint.listening');
    this.watchdog = setTimeout(() => this.close(), 30000);
    this.schedule();
  }

  private schedule(): void {
    this.timer = setTimeout(() => {
      this.poll().catch(() => {
        hilog.warn(0, 'FlClashVpn', 'endpoint.poll_failed');
        this.close();
      });
    }, 10);
  }

  private async poll(): Promise<void> {
    if (this.closing) return;
    const req = endpoint.nextRequest();
    if (req) {
      this.busy = true;
      try {
        await this.dispatch(req);
      } catch {
        hilog.warn(0, 'FlClashVpn', 'endpoint.dispatch_failed');
        this.close();
      } finally {
        this.busy = false;
        if (this.closing) this.close();
      }
    }
    if (!this.closing) this.schedule();
  }

  private async dispatch(req: endpoint.Request): Promise<void> {
    const prefix = this.request + ':';
    if (req.socket >= 0) {
      const vpn = this.vpn;
      if (!vpn || !this.delivered || req.text !== prefix + 'protect' || req.socket < 3) {
        endpoint.reply('refused', -1);
        return;
      }
      this.protecting = true;
      try {
        await vpn.protect(req.socket);
        hilog.info(0, 'FlClashVpn', 'endpoint.protected');
      } finally {
        this.protecting = false;
      }
      if (!this.closing && !endpoint.reply(prefix + 'protected', -1)) this.close();
      return;
    }
    if (req.text === prefix + 'ready' && !this.vpn) {
      if (endpoint.reply(prefix + 'ready', -1)) hilog.info(0, 'FlClashVpn', 'endpoint.ready');
    } else if (req.text === prefix + 'alive' && (!this.vpn || this.delivered)) {
      endpoint.reply(prefix + 'alive', -1);
    } else if (req.text === prefix + 'open' && !this.vpn) {
      if (!endpoint.pending() || !endpoint.reply(prefix + 'opening', -1)) {
        this.close();
        return;
      }
      hilog.info(0, 'FlClashVpn', 'endpoint.opening');
      const vpn = vpnExtension.createVpnConnection(this.context);
      this.vpn = vpn;
      const id = await vpn.generateVpnId();
      if (this.closing || !id || !id.trim()) {
        this.close();
        return;
      }
      this.id = id;
      const fd = await vpn.create(probeConfig(this.context.applicationInfo.name, id));
      if (this.closing || !Number.isInteger(fd) || fd < 3 || fd > 2147483647) {
        this.close();
        return;
      }
      this.descriptor = fd;
      hilog.info(0, 'FlClashVpn', 'vpn.created');
    } else if (req.text === prefix + 'issued' && this.descriptor >= 3 && !this.delivered) {
      endpoint.reply(prefix + 'issued', -1);
    } else if (req.text === prefix + 'take' && this.descriptor >= 3 && !this.delivered) {
      this.delivered = endpoint.reply(prefix + 'tun', this.descriptor);
      if (!this.delivered) this.close();
      else hilog.info(0, 'FlClashVpn', 'endpoint.delivered');
    } else if (req.text === prefix + 'drop') {
      endpoint.reply(prefix + 'draining', -1);
      this.close();
    } else {
      endpoint.reply('refused', -1);
    }
  }

  close(): void {
    this.closing = true;
    clearTimeout(this.timer);
    clearTimeout(this.watchdog);
    if (this.protecting) this.removeVpn();
    if (this.busy || this.draining) return;
    this.draining = this.release().catch(() => hilog.error(0, 'FlClashVpn', 'vpn.cleanup_failed'));
  }

  private removeVpn(): Promise<boolean> {
    if (!this.removal) this.removal = this.destroyVpn();
    return this.removal;
  }

  private async destroyVpn(): Promise<boolean> {
    try {
      if (this.id && this.vpn) await this.vpn.destroy(this.id);
      return true;
    } catch {
      return false;
    }
  }

  private async release(): Promise<void> {
    try {
      const clean = await this.removeVpn();
      if (this.listening && !endpoint.finish(clean ? this.request + ':closed' : '')) {
        hilog.error(0, 'FlClashVpn', 'vpn.unconfirmed');
      }
    } finally {
      this.stopped();
    }
  }
}
