import { childProcessManager } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { hilog } from '@kit.PerformanceAnalysisKit';
import {
  FlutterAbility, FlutterEngine, MethodCall, MethodCallHandler, MethodChannel, MethodResult
} from '@ohos/flutter_ohos';
import './TunnelPeer';

const resultStage = /^(PASS|cancel\.ok|round\.([1-9]|10)\.ok|FAIL\.(close|peerExit))$/;
const failedStage = /^FAIL\.(launch|handshake|peer|profile|cancel|(start|stop)\.([1-9]|10))\.(StateError|TimeoutException|PlatformException|Error)\.[0-9]{1,5}(\.[0-9]{1,5})?$/;

export default class EntryAbility extends FlutterAbility implements MethodCallHandler {
  private channel?: MethodChannel;
  private started: boolean = false;

  configureFlutterEngine(engine: FlutterEngine): void {
    super.configureFlutterEngine(engine);
    const messenger = engine.getDartExecutor().getBinaryMessenger();
    this.channel = new MethodChannel(messenger, 'org.flclash.harmony/tunnelLab');
    this.channel.setMethodCallHandler(this);
  }

  cleanUpFlutterEngine(engine: FlutterEngine): void {
    this.channel?.setMethodCallHandler(null);
    this.channel = undefined;
    super.cleanUpFlutterEngine(engine);
  }

  onMethodCall(call: MethodCall, result: MethodResult): void {
    if (call.method === 'report') {
      const stage = String(call.argument('stage'));
      if (resultStage.test(stage) || failedStage.test(stage)) {
        hilog.info(0, 'TunnelLab', '%{public}s', stage);
      }
      result.success(null);
      return;
    }
    if (call.method !== 'launch' || this.started) {
      result.notImplemented();
      return;
    }
    this.started = true;
    this.launch().then((params: string[]) => result.success(params), () => {
      result.error('launch', 'Tunnel peer unavailable', null);
    });
  }

  private async launch(): Promise<string[]> {
    if (!childProcessManager.isArkChildProcessSupported()) throw new Error('No child process');
    const root = this.context.filesDir + '/tunnel-peer';
    const run = util.generateRandomUUID(false);
    await childProcessManager.startArkChildProcess('entry/ets/entryability/TunnelPeer.ets', {
      entryParams: root + '|' + run
    });
    return [root, run, this.context.cacheDir];
  }
}
