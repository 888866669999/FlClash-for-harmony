import { Want } from '@kit.AbilityKit';
import { VpnExtensionAbility, vpnExtension } from '@kit.NetworkKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import bridge from 'libflclash_bridge.so';
import { Lease } from '../service/TunnelCoordinator';
import { CoreObservation } from './CoreObservation';
import { EngineCheck } from './EngineCheck';
import { LocalService } from './LocalService';
import { SystemTunnel } from './SystemTunnel';

const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default class CoreVpnExtensionAbility extends VpnExtensionAbility {
  private static owner?: CoreVpnExtensionAbility;
  private service?: LocalService;
  private stopping: boolean = false;

  onCreate(want: Want): void {
    if (CoreVpnExtensionAbility.owner) {
      return;
    }
    CoreVpnExtensionAbility.owner = this;
    const context = this.context;
    const instance = want.parameters?.['instance'];
    const ticket = want.parameters?.['request'];
    if (context.applicationInfo.name !== 'org.flclash.harmony.vpncheck' || !bridge.serviceLab || bridge.emulatorBuild ||
      typeof instance !== 'string' || typeof ticket !== 'string' || instance === ticket ||
      !idPattern.test(instance) || !idPattern.test(ticket)) {
      this.stop();
      return;
    }
    try {
      this.service = new LocalService(context.filesDir, instance, ticket, () => this.stop(), (lease: Lease) => {
        const tunnel = new SystemTunnel(context, lease.active);
        return new EngineCheck(lease.active, lease).run(context.filesDir, tunnel);
      }, true, new CoreObservation());
      hilog.info(0, 'OwnerLab', 'vpn.ready');
    } catch {
      hilog.warn(0, 'OwnerLab', 'vpn.unavailable');
      this.stop();
    }
  }

  private async stop(): Promise<void> {
    if (this.stopping) {
      return;
    }
    this.stopping = true;
    if (this.service) {
      const confirmed = await this.service.close();
      hilog.info(0, 'OwnerLab', confirmed ? 'vpn.closed' : 'vpn.unconfirmed');
    }
    if (CoreVpnExtensionAbility.owner === this) {
      const self: Want = { bundleName: this.context.applicationInfo.name, abilityName: 'CoreVpnExtensionAbility' };
      try {
        await vpnExtension.stopVpnExtensionAbility(self);
      } catch {
        hilog.warn(0, 'OwnerLab', 'vpn.stop_failed');
      }
    }
  }

  onDestroy(): void {
    if (CoreVpnExtensionAbility.owner === this) {
      CoreVpnExtensionAbility.owner = undefined;
    }
    this.stopping = true;
    this.service?.close();
    hilog.info(0, 'OwnerLab', 'vpn.destroyed');
  }
}
