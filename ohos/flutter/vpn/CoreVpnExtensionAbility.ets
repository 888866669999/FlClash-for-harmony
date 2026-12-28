import { Want } from '@kit.AbilityKit';
import { VpnExtensionAbility, vpnExtension } from '@kit.NetworkKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { SystemEndpoint } from './SystemEndpoint';

export default class CoreVpnExtensionAbility extends VpnExtensionAbility {
  private static owner?: CoreVpnExtensionAbility;
  private endpoint?: SystemEndpoint;
  private destroyed: boolean = false;

  onCreate(want: Want): void {
    if (CoreVpnExtensionAbility.owner) return;
    CoreVpnExtensionAbility.owner = this;
    const request = want.parameters?.['request'];
    this.endpoint = new SystemEndpoint(this.context, typeof request === 'string' ? request : '', () => {
      if (!this.destroyed && CoreVpnExtensionAbility.owner === this) {
        const self: Want = { bundleName: this.context.applicationInfo.name, abilityName: 'CoreVpnExtensionAbility' };
        vpnExtension.stopVpnExtensionAbility(self).catch(() => hilog.warn(0, 'FlClashVpn', 'extension.stop_failed'));
      }
    });
    try {
      this.endpoint.start();
    } catch {
      this.endpoint.close();
    }
  }

  onDestroy(): void {
    this.destroyed = true;
    if (CoreVpnExtensionAbility.owner === this) CoreVpnExtensionAbility.owner = undefined;
    this.endpoint?.close();
  }
}
