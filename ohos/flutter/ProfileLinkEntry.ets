import { AbilityConstant, Want } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { BusinessError } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { EventChannel, FlutterEngine, MethodCall, MethodCallHandler, MethodChannel, MethodResult } from '@ohos/flutter_ohos';
import { NetworkEvents } from './NetworkEvents';
import { ProfileQr } from './ProfileQr';
import { PublicLinks } from './PublicLinks';
import SharedEntry from './SharedEntry';

class ProfileLinks implements MethodCallHandler {
  private pending: string[] = [];
  private engine?: FlutterEngine;
  private channel?: MethodChannel;
  private taken: boolean = false;

  attach(engine: FlutterEngine): void {
    this.detach();
    this.engine = engine;
    this.channel = new MethodChannel(engine.getDartExecutor().getBinaryMessenger(), 'com.follow.clash/link');
    this.channel.setMethodCallHandler(this);
  }

  detach(engine?: FlutterEngine): void {
    if (engine && this.engine !== engine) return;
    this.engine = undefined;
    this.channel?.setMethodCallHandler(null);
    this.channel = undefined;
    this.taken = false;
  }

  onMethodCall(call: MethodCall, result: MethodResult): void {
    if (call.method !== 'takeLinks') {
      result.notImplemented();
      return;
    }
    this.taken = true;
    result.success(this.pending.splice(0));
  }

  private hold(link: string): void {
    if (this.pending.length < 8) this.pending.push(link);
  }

  receive(want: Want, launch: AbilityConstant.LaunchParam): void {
    const link = want.uri;
    if (launch.launchReason !== AbilityConstant.LaunchReason.START_ABILITY ||
      want.action !== 'ohos.want.action.viewData' || !link || link.length > 65536 ||
      !/^(clash|clashmeta|flclash):\/\/install-config(?:[/?#]|$)/i.test(link)) return;
    try {
      decodeURIComponent(link);
    } catch {
      return;
    }
    const channel = this.channel;
    if (!channel || !this.taken) {
      this.hold(link);
      return;
    }
    const retry = (): void => {
      if (channel === this.channel) this.hold(link);
    };
    const ack: MethodResult = { success: () => {}, error: retry, notImplemented: retry };
    try {
      channel.invokeMethod('link', link, ack);
    } catch {
      retry();
    }
  }
}

interface WindowMemory {
  stage: window.WindowStage;
  attempts: number;
  pending: boolean;
}

export default class EntryAbility extends SharedEntry {
  private windowMemory?: WindowMemory;
  private engine?: FlutterEngine;
  private network?: NetworkEvents;
  private qr?: MethodChannel;
  private launcher?: MethodChannel;
  private colors?: MethodChannel;
  private readonly links: ProfileLinks = new ProfileLinks();

  onCreate(want: Want, launch: AbilityConstant.LaunchParam): void {
    this.links.receive(want, launch);
    super.onCreate(want, launch);
  }

  onNewWant(want: Want, launch: AbilityConstant.LaunchParam): void {
    super.onNewWant(want, launch);
    this.links.receive(want, launch);
  }

  onWindowStageCreate(stage: window.WindowStage): void {
    this.windowMemory = { stage, attempts: 0, pending: false };
    this.rememberWindow();
    super.onWindowStageCreate(stage);
  }

  onWindowStageWillDestroy(stage: window.WindowStage): void {
    if (this.windowMemory?.stage === stage) this.windowMemory = undefined;
    super.onWindowStageWillDestroy(stage);
  }

  private async rememberWindow(): Promise<void> {
    const memory = this.windowMemory;
    if (!memory || memory.pending) return;
    memory.pending = true;
    memory.attempts++;
    try {
      await memory.stage.setWindowRectAutoSave(true);
    } catch (error) {
      const code = (error as BusinessError)?.code;
      if (memory.attempts < 3 && (code === 1300002 || code === 1300003)) {
        memory.pending = false;
        return;
      }
      hilog.warn(0, 'FlClash', 'Window position cannot be saved');
    }
    if (this.windowMemory === memory) this.windowMemory = undefined;
  }

  private accentColor(): number | null {
    try {
      return this.context.resourceManager.getColorSync($r('sys.color.brand').id);
    } catch {
      return null;
    }
  }

  configureFlutterEngine(engine: FlutterEngine): void {
    this.unbind();
    super.configureFlutterEngine(engine);
    this.engine = engine;
    this.links.attach(engine);
    const messenger = engine.getDartExecutor().getBinaryMessenger();
    this.network = new NetworkEvents();
    new EventChannel(messenger, 'org.flclash.harmony/network').setStreamHandler(this.network);
    this.qr = new MethodChannel(messenger, 'org.flclash.harmony/profile-qr');
    this.qr.setMethodCallHandler(new ProfileQr(this.context));
    this.launcher = new MethodChannel(messenger, 'plugins.flutter.io/url_launcher');
    this.launcher.setMethodCallHandler(new PublicLinks(this.context));
    this.colors = new MethodChannel(messenger, 'io.material.plugins/dynamic_color');
    this.colors.setMethodCallHandler({
      onMethodCall: (call: MethodCall, result: MethodResult): void => {
        if (call.method === 'getAccentColor') result.success(this.accentColor());
        else if (call.method === 'getCorePalette') result.success(null);
        else result.notImplemented();
      }
    });
  }

  onForeground(): void {
    super.onForeground();
    this.rememberWindow();
    this.network?.foreground();
  }

  private unbind(): void {
    if (!this.engine) return;
    this.network?.detach();
    this.network = undefined;
    this.engine.getDartExecutor().getBinaryMessenger().setMessageHandler('org.flclash.harmony/network', null);
    this.qr?.setMethodCallHandler(null);
    this.qr = undefined;
    this.launcher?.setMethodCallHandler(null);
    this.launcher = undefined;
    this.colors?.setMethodCallHandler(null);
    this.colors = undefined;
    this.links.detach(this.engine);
    this.engine = undefined;
  }

  cleanUpFlutterEngine(engine: FlutterEngine): void {
    if (this.engine === engine) this.unbind();
    super.cleanUpFlutterEngine(engine);
  }
}
