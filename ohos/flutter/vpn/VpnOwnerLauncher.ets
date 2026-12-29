import { Want } from '@kit.AbilityKit';
import { vpnExtension } from '@kit.NetworkKit';
import { hilog } from '@kit.PerformanceAnalysisKit';

export class OwnerLauncher {
  private cancel?: () => void;

  launch(bundle: string, _directory: string, instance: string, ticket: string): Promise<void> {
    if (bundle !== 'org.flclash.harmony.vpncheck' || this.cancel ||
      !canIUse('SystemCapability.Communication.NetManager.Vpn')) {
      return Promise.reject(new Error('VPN unavailable'));
    }
    const observer = vpnExtension.createVpnObserver();
    const want: Want = { bundleName: bundle, abilityName: 'CoreVpnExtensionAbility', parameters: { instance, request: ticket } };
    return new Promise<void>((resolve, reject) => {
      const finish = (ok: boolean): void => {
        if (this.cancel !== cancel) {
          return;
        }
        this.cancel = undefined;
        clearTimeout(timer);
        try {
          observer.offAuthorizationResult(permission);
        } catch {
          hilog.warn(0, 'OwnerLab', 'observer.off_failed');
        }
        if (ok) {
          resolve();
        } else {
          reject(new Error('VPN launch cancelled'));
        }
      };
      const cancel = (): void => finish(false);
      const permission = (ok: boolean): void => {
        if (!ok) {
          cancel();
        }
      };
      const timer = setTimeout(cancel, 30000);
      this.cancel = cancel;
      try {
        observer.onAuthorizationResult(permission);
        if (this.cancel === cancel) {
          vpnExtension.startVpnExtensionAbility(want).then(() => finish(true), cancel);
        }
      } catch {
        cancel();
      }
    });
  }

  dispose(): void {
    this.cancel?.();
  }
}
