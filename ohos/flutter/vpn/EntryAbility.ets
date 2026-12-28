import { Want } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { vpnExtension } from '@kit.NetworkKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { MethodCall, MethodResult } from '@ohos/flutter_ohos';
import SharedEntry from './SharedEntry';

export default class EntryAbility extends SharedEntry {
  private request: string = '';
  private launched: boolean = false;
  private denied: boolean = false;
  private observer?: vpnExtension.VpnObserver;
  private permission?: (ok: boolean) => void;

  private clear(): void {
    try {
      if (this.permission) this.observer?.offAuthorizationResult(this.permission);
    } catch {
      hilog.warn(0, 'FlClashVpn', 'observer.off_failed');
    }
    this.request = '';
    this.permission = undefined;
    this.observer = undefined;
    this.launched = false;
    this.denied = false;
  }

  private async launch(id: string): Promise<void> {
    if (!canIUse('SystemCapability.Communication.NetManager.Vpn')) throw new Error('VPN unavailable');
    this.launched = true;
    this.observer = vpnExtension.createVpnObserver();
    this.permission = (ok: boolean): void => {
      if (this.request === id && !ok) this.denied = true;
    };
    this.observer.onAuthorizationResult(this.permission);
    const want: Want = { bundleName: this.context.applicationInfo.name, abilityName: 'CoreVpnExtensionAbility',
      parameters: { request: id } };
    hilog.info(0, 'FlClashVpn', 'launch.requested');
    await vpnExtension.startVpnExtensionAbility(want);
    hilog.info(0, 'FlClashVpn', 'launch.returned');
    if (this.request !== id || this.denied) throw new Error('Request unavailable');
  }

  onMethodCall(call: MethodCall, result: MethodResult): void {
    if (!call.method.startsWith('vpn.')) {
      super.onMethodCall(call, result);
      return;
    }
    if (call.method === 'vpn.prepare' && !this.request) {
      this.request = util.generateRandomUUID(false);
      result.success([this.context.filesDir + '/vpn', this.request, this.context.cacheDir]);
      return;
    }
    if (!this.request || call.argument('id') !== this.request) {
      result.error('request', 'Invalid VPN request', null);
      return;
    }
    if (call.method === 'vpn.launch' && !this.launched) {
      this.launch(this.request).then(() => result.success(null), () => result.error('launch', 'VPN unavailable', null));
    } else if (call.method === 'vpn.denied') {
      result.success(this.denied);
    } else if (call.method === 'vpn.finish') {
      hilog.info(0, 'FlClashVpn', this.denied ? 'launch.denied' : 'launch.finished');
      this.clear();
      result.success(null);
    } else {
      result.notImplemented();
    }
  }

  onDestroy(): void {
    this.clear();
    super.onDestroy();
  }
}
