import { bundleManager } from '@kit.AbilityKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { window } from '@kit.ArkUI';
import { deviceInfo } from '@kit.BasicServicesKit';
import {
  FlutterAbility, FlutterEngine, MethodCall, MethodCallHandler, MethodChannel, MethodResult
} from '@ohos/flutter_ohos';

import { Documents } from './Documents';

interface WindowBinding {
  stage: window.WindowStage;
  target?: window.Window;
  changed?: (free: boolean) => void;
}

export default class EntryAbility extends FlutterAbility implements MethodCallHandler {
  private attachedEngine?: FlutterEngine;
  private channels: MethodChannel[] = [];
  private platform?: MethodChannel;
  private readonly computer: boolean = deviceInfo.deviceType === deviceInfo.DeviceTypes.TYPE_2IN1;
  private desktop: boolean = this.computer;
  private observing: boolean = false;
  private windowBinding?: WindowBinding;

  private updateLayout(free: boolean): void {
    const desktop = this.computer || free;
    hilog.info(0, 'FlClash', 'layout device=%{public}s free=%{public}s desktop=%{public}s',
      deviceInfo.deviceType, String(free), String(desktop));
    if (this.desktop === desktop) return;
    this.desktop = desktop;
    if (this.observing) this.platform?.invokeMethod('desktopLayoutChanged', desktop);
  }

  onWindowStageCreate(stage: window.WindowStage): void {
    if (this.windowBinding) this.unsubscribeWindow(this.windowBinding);
    this.windowBinding = { stage };
    this.refreshWindowMode();
    super.onWindowStageCreate(stage);
  }

  onForeground(): void {
    super.onForeground();
    this.refreshWindowMode();
  }

  private refreshWindowMode(): void {
    const binding = this.windowBinding;
    if (!binding) return;
    let target: window.Window;
    try {
      target = binding.stage.getMainWindowSync();
    } catch {
      hilog.warn(0, 'FlClash', 'Main window unavailable');
      if (!binding.target) this.updateLayout(false);
      return;
    }
    const replaced = binding.target !== target;
    if (replaced) {
      this.unsubscribeWindow(binding);
      binding.target = target;
    }
    if (!binding.changed) {
      const changed = (free: boolean): void => {
        if (this.windowBinding?.changed === changed) this.updateLayout(free);
      };
      try {
        target.on('freeWindowModeChange', changed);
        binding.changed = changed;
      } catch {
        hilog.warn(0, 'FlClash', 'Could not observe free window mode');
      }
    }
    let free: boolean;
    try {
      free = target.isInFreeWindowMode();
    } catch {
      hilog.warn(0, 'FlClash', 'Could not query free window mode');
      if (!replaced) return;
      free = false;
    }
    this.updateLayout(free);
  }

  private unsubscribeWindow(binding: WindowBinding): void {
    const changed = binding.changed;
    if (!changed) return;
    binding.changed = undefined;
    try {
      binding.target?.off('freeWindowModeChange', changed);
    } catch {
      hilog.warn(0, 'FlClash', 'Window already closed');
    }
  }

  onWindowStageWillDestroy(stage: window.WindowStage): void {
    if (this.windowBinding?.stage === stage) {
      this.unsubscribeWindow(this.windowBinding);
      this.windowBinding = undefined;
      this.updateLayout(false);
    }
    super.onWindowStageWillDestroy(stage);
  }

  configureFlutterEngine(engine: FlutterEngine): void {
    this.unbindChannels();
    super.configureFlutterEngine(engine);
    this.attachedEngine = engine;
    const messenger = engine.getDartExecutor().getBinaryMessenger();
    const documents = new MethodChannel(messenger, 'org.flclash.harmony/documents');
    documents.setMethodCallHandler(new Documents(this.context));
    this.channels.push(documents);
    this.platform = new MethodChannel(messenger, 'org.flclash.harmony/platform');
    this.platform.setMethodCallHandler(this);
    this.channels.push(this.platform);
    for (const name of ['plugins.flutter.io/path_provider', 'dev.fluttercommunity.plus/package_info']) {
      const channel = new MethodChannel(messenger, name);
      channel.setMethodCallHandler(this);
      this.channels.push(channel);
    }
  }

  cleanUpFlutterEngine(engine: FlutterEngine): void {
    if (engine === this.attachedEngine) this.unbindChannels();
    super.cleanUpFlutterEngine(engine);
  }

  private unbindChannels(): void {
    this.attachedEngine = undefined;
    for (const channel of this.channels) {
      channel.setMethodCallHandler(null);
    }
    this.channels = [];
    this.observing = false;
    this.platform = undefined;
  }

  popSystemNavigator(): boolean {
    try {
      this.context.terminateSelf().catch(() => hilog.error(0, 'FlClash', 'Cannot close ability'));
      return true;
    } catch {
      return false;
    }
  }

  onMethodCall(call: MethodCall, result: MethodResult): void {
    switch (call.method) {
      case 'getApplicationSupportDirectory':
      case 'getApplicationDocumentsDirectory':
        result.success(this.context.filesDir);
        return;
      case 'getTemporaryDirectory':
        result.success(this.context.tempDir);
        return;
      case 'getApplicationCacheDirectory':
        result.success(this.context.cacheDir);
        return;
      case 'getAll':
        this.packageInfo(result);
        return;
      case 'desktopLayout':
        this.observing = true;
        result.success(this.desktop);
        return;
      case 'sdkApiVersion':
        result.success(deviceInfo.sdkApiVersion);
        return;
      case 'background':
        this.minimize(result);
        return;
      default:
        result.notImplemented();
    }
  }

  private async minimize(result: MethodResult): Promise<void> {
    try {
      const stageWindow = await window.getLastWindow(this.context);
      await stageWindow.minimize();
      result.success(null);
    } catch {
      result.error('background', 'Could not background the ability', null);
    }
  }

  private packageInfo(result: MethodResult): void {
    try {
      const info = bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT);
      const data = new Map<string, string>();
      data.set('appName', this.context.resourceManager.getStringSync(this.context.applicationInfo.labelId));
      data.set('packageName', info.name);
      data.set('version', info.versionName);
      data.set('buildNumber', info.versionCode.toString());
      result.success(data);
    } catch {
      result.error('package_info', 'Could not read bundle information', null);
    }
  }
}
