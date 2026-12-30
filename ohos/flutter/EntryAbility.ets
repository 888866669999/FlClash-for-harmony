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
  closing?: () => Promise<boolean>;
  closeRequest?: Promise<boolean>;
  closeId?: number;
  finishClose?: (preventClose: boolean) => void;
}

export default class EntryAbility extends FlutterAbility implements MethodCallHandler {
  private static readonly closeTimeout = 10000;
  private static nextCloseId: number = 0;
  private attachedEngine?: FlutterEngine;
  private channels: MethodChannel[] = [];
  private platform?: MethodChannel;
  private readonly computer: boolean = deviceInfo.deviceType === deviceInfo.DeviceTypes.TYPE_2IN1;
  private desktop: boolean = this.computer;
  private observing: boolean = false;
  private handlingClose: boolean = false;
  private windowBinding?: WindowBinding;

  private updateLayout(free: boolean): void {
    const desktop = this.computer || free;
    if (this.desktop !== desktop) {
      this.desktop = desktop;
      if (this.observing) this.platform?.invokeMethod('desktopLayoutChanged', desktop);
    }
    this.syncWindowClose();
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
    binding.changed = undefined;
    if (changed) {
      try {
        binding.target?.off('freeWindowModeChange', changed);
      } catch {
        hilog.warn(0, 'FlClash', 'Window already closed');
      }
    }
    this.unsubscribeClose(binding);
  }

  private unsubscribeClose(binding: WindowBinding, keepWindow: boolean = false): void {
    const closing = binding.closing;
    if (!closing) return;
    binding.finishClose?.(keepWindow);
    binding.closing = undefined;
    binding.closeRequest = undefined;
    try {
      binding.target?.off('windowWillClose', closing);
    } catch {
      hilog.warn(0, 'FlClash', 'Window already closed');
    }
  }

  private syncWindowClose(): void {
    const binding = this.windowBinding;
    if (!binding?.target) return;
    if (!this.handlingClose || !this.desktop || deviceInfo.sdkApiVersion < 15) {
      this.unsubscribeClose(binding, this.handlingClose && !this.desktop);
      return;
    }
    if (binding.closing) return;
    const closing = (): Promise<boolean> => this.requestWindowClose(binding, closing);
    try {
      binding.target.on('windowWillClose', closing);
      binding.closing = closing;
    } catch {
      hilog.warn(0, 'FlClash', 'Could not observe window close');
    }
  }

  private requestWindowClose(binding: WindowBinding, closing: () => Promise<boolean>): Promise<boolean> {
    const platform = this.platform;
    if (!platform || this.windowBinding !== binding || binding.closing !== closing) return Promise.resolve(false);
    if (binding.closeRequest) return binding.closeRequest;
    const id = ++EntryAbility.nextCloseId;
    binding.closeId = id;
    let request: Promise<boolean>;
    request = new Promise<boolean>(resolve => {
      let settled = false;
      const finish = (preventClose: boolean): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        binding.closeId = undefined;
        binding.finishClose = undefined;
        resolve(this.windowBinding === binding && binding.closing === closing && preventClose);
      };
      binding.finishClose = finish;
      const timeout = setTimeout(() => finish(false), EntryAbility.closeTimeout);
      const result: MethodResult = {
        success: (value: Object | null | undefined) => finish(value === true),
        error: () => finish(false),
        notImplemented: () => finish(false),
      };
      try {
        platform.invokeMethod('windowCloseRequested', id, result);
      } catch {
        finish(false);
      }
    }).finally(() => {
      if (binding.closeRequest === request) binding.closeRequest = undefined;
    });
    binding.closeRequest = request;
    return request;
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
    this.handlingClose = false;
    this.platform = undefined;
    this.syncWindowClose();
  }

  popSystemNavigator(): boolean {
    // SystemNavigator.pop ends the pending title-bar close without a second termination.
    const finish = this.windowBinding?.finishClose;
    if (finish) {
      finish(false);
      return true;
    }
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
      case 'observeWindowClose':
        this.handlingClose = true;
        this.syncWindowClose();
        result.success(null);
        return;
      case 'sdkApiVersion':
        result.success(deviceInfo.sdkApiVersion);
        return;
      case 'background':
        this.minimize(call.args, result);
        return;
      default:
        result.notImplemented();
    }
  }

  private async minimize(id: Object | null | undefined, result: MethodResult): Promise<void> {
    try {
      const binding = this.windowBinding;
      if (!binding) throw new Error('Window stage unavailable');
      if (id !== undefined && id !== null && id !== binding.closeId) {
        throw new Error('Close request expired');
      }
      const target = binding.stage.getMainWindowSync();
      if (this.windowBinding !== binding || binding.target !== target) {
        throw new Error('Main window changed');
      }
      await target.minimize();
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
