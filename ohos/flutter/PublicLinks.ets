import { common } from '@kit.AbilityKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { MethodCall, MethodCallHandler, MethodResult } from '@ohos/flutter_ohos';

const PROJECT = 'https://github.com/concord-net/FlClash';
const RELEASE = PROJECT + '/releases/tag/';

function isPublicLink(url: string): boolean {
  if (url === PROJECT || url === 'https://github.com/concord-net/concord' ||
    url === 'https://github.com/chen08209/prism_ui' || url === 'https://t.me/FlClash') return true;
  return url.startsWith(RELEASE) && url.length <= RELEASE.length + 64 &&
    /^v?\d+\.\d+\.\d+(?:-pre\.\d+(?:\+\d+)?)?$/.test(url.slice(RELEASE.length));
}

export class PublicLinks implements MethodCallHandler {
  private readonly context: common.UIAbilityContext;

  constructor(context: common.UIAbilityContext) {
    this.context = context;
  }

  onMethodCall(call: MethodCall, result: MethodResult): void {
    if (call.method !== 'launch') {
      result.notImplemented();
      return;
    }
    this.open(call).then((opened: boolean) => result.success(opened), (error: BusinessError) => {
      if (error?.code === 16000019) {
        result.error('no_handler', 'No application handles this link', null);
      } else {
        result.success(false);
      }
    });
  }

  private async open(call: MethodCall): Promise<boolean> {
    const url: Object | null = call.argument('url');
    if (typeof url !== 'string' || !isPublicLink(url)) return false;
    await this.context.openLink(url);
    return true;
  }
}
