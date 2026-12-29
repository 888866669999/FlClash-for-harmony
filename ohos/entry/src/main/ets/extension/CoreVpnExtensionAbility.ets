import { Want } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { vpnExtension, VpnExtensionAbility } from '@kit.NetworkKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { EXTENSION, ProbeChannel, Signal } from '../diagnostic/ProbeChannel';
import { protectedProfileRoot } from '../profile/ProfileArea';
import bridge from 'libflclash_bridge.so';
import { ApplyTransaction } from './ApplyTransaction';
import { Lease } from '../service/TunnelCoordinator';
import { LocalService } from './LocalService';
import { EngineCheck } from './EngineCheck';
import { SystemTunnel } from './SystemTunnel';

export default class CoreVpnExtensionAbility extends VpnExtensionAbility {
  private static owner?: CoreVpnExtensionAbility;
  private channel?: ProbeChannel;
  private watchdog: number = -1;
  private closed: boolean = false;
  private consumed: boolean = false;
  private cancelled: boolean = false;
  private tunnel?: SystemTunnel;
  private service?: LocalService;

  onCreate(want: Want): void {
    if (CoreVpnExtensionAbility.owner) {
      hilog.warn(0, 'CoreProbe', 'extension.busy');
      return;
    }
    CoreVpnExtensionAbility.owner = this;
    const request = want.parameters?.['request'];
    if (typeof request !== 'string' || request.length !== 36) {
      hilog.warn(0, 'CoreProbe', 'extension.invalid_request');
      this.stop();
      return;
    }
    hilog.info(0, 'CoreProbe', 'extension.created');
    this.watchdog = setTimeout(() => {
      hilog.warn(0, 'CoreProbe', 'extension.watchdog');
      this.stop();
    }, 15000);
    this.prepare(request).catch(() => this.stop());
  }

  private async prepare(request: string): Promise<void> {
    const channel = new ProbeChannel(this.context.applicationInfo.name, request);
    this.channel = channel;
    const challenge = util.generateRandomUUID(false);
    await channel.listen((code, answer, revision) => {
      if (this.channel !== channel || answer !== challenge) {
        return;
      }
      if (this.service) {
        return;
      }
      if (!this.consumed && code === Signal.RunTrial) {
        this.consumed = true;
        this.trial(channel, challenge, request, revision).catch(() => this.stop());
        return;
      }
      if (!this.consumed && code === Signal.PrepareService) {
        this.consumed = true;
        this.prepareService(channel, challenge, request);
        return;
      }
      if (code === Signal.CancelTunnel) {
        this.cancelled = true;
        if (!this.consumed) {
          this.consumed = true;
          channel.send(Signal.TunnelFailed, challenge).catch(() => this.stop());
        }
        return;
      }
      if (this.consumed || (code !== Signal.Run && code !== Signal.RunTunnel)) {
        return;
      }
      this.consumed = true;
      this.check(channel, challenge, code === Signal.RunTunnel).catch(() => this.stop());
    });
    if (this.channel === channel) {
      await channel.send(Signal.Ready, challenge);
    }
  }

  private async trial(channel: ProbeChannel, challenge: string, request: string, revision: number): Promise<void> {
    const active = (): boolean => this.channel === channel && !this.cancelled;
    let result = Signal.TrialFailed;
    try {
      if (bridge.serviceLab) {
        const root = protectedProfileRoot(this.context);
        await new ApplyTransaction(active, request).run(root, revision);
        result = Signal.TrialPassed;
      }
    } catch {
      hilog.warn(0, 'CoreProbe', 'extension.trial_failed');
    }
    if (active()) {
      await channel.send(result, challenge, revision);
    }
  }

  private prepareService(channel: ProbeChannel, challenge: string, request: string): void {
    try {
      if (!bridge.serviceLab) {
        throw new Error('Service lab disabled');
      }
      const context = this.context;
      this.service = new LocalService(context.filesDir, challenge, request, () => this.stop(), (lease: Lease) => {
        const tunnel = new SystemTunnel(context, lease.active);
        return new EngineCheck(lease.active, lease).run(context.filesDir, tunnel);
      });
      clearTimeout(this.watchdog);
    } catch {
      channel.send(Signal.ServiceUnavailable, challenge).catch(() => this.stop());
      return;
    }
    channel.send(Signal.ServiceReady, challenge).catch(() => {
      hilog.warn(0, 'CoreProbe', 'service.ready_unconfirmed');
    });
  }

  private async check(channel: ProbeChannel, challenge: string, system: boolean): Promise<void> {
    const active = (): boolean => this.channel === channel && !this.cancelled;
    let result: Signal;
    try {
      if (system) {
        this.tunnel = new SystemTunnel(this.context, active);
      }
      await new EngineCheck(active).run(this.context.cacheDir, this.tunnel);
      result = system ? Signal.TunnelPassed : Signal.Passed;
    } catch {
      result = system ? Signal.TunnelFailed : Signal.Failed;
      if (this.tunnel?.owned) {
        result = Signal.TunnelStopFailed;
      }
    }
    if (this.channel === channel) {
      await channel.send(result, challenge);
    }
  }

  private async stop(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.release();
    if (this.service) {
      await this.service.close();
    }
    try {
      await this.tunnel?.destroy();
    } catch {
      hilog.warn(0, 'CoreProbe', 'extension.watchdog_cleanup_failed');
    }
    if (CoreVpnExtensionAbility.owner !== this) {
      return;
    }
    try {
      const want: Want = { bundleName: this.context.applicationInfo.name, abilityName: EXTENSION };
      await vpnExtension.stopVpnExtensionAbility(want);
    } catch {
      hilog.warn(0, 'CoreProbe', 'Could not stop the diagnostic extension');
    }
  }

  private release(): void {
    this.closed = true;
    clearTimeout(this.watchdog);
    this.channel?.close();
    this.channel = undefined;
  }

  onDestroy(): void {
    if (CoreVpnExtensionAbility.owner === this) {
      CoreVpnExtensionAbility.owner = undefined;
    }
    hilog.info(0, 'CoreProbe', 'extension.destroyed');
    this.release();
    this.service?.close();
    this.tunnel?.destroy().catch(() => hilog.warn(0, 'CoreProbe', 'extension.cleanup_failed'));
  }
}
