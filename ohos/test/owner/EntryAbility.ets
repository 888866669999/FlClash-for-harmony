import { process } from '@kit.ArkTS';
import { hilog } from '@kit.PerformanceAnalysisKit';
import {
  FlutterAbility, FlutterEngine, MethodCall, MethodCallHandler, MethodChannel, MethodResult
} from '@ohos/flutter_ohos';
import { OwnerConnection } from './OwnerConnection';
import { Fault, Phase, TunnelSnapshot } from '../service/TunnelSnapshot';

const resultStage = /^(PASS|(start|recover|running|observe|disconnect|attach|resume|checks|manager|stop|cleanup)\.ok|FAIL\.close)$/;
const failedStage = /^FAIL\.(start|recover|running|observe|disconnect|attach|resume|checks|manager|stop|cleanup|close)\.(StateError|TimeoutException|PlatformException|Error)\.[0-9]{1,5}(\.[0-9]{1,5})?$/;

interface OwnerSummary {
  phase: Phase;
  generation: number;
  seq: number;
  checks: number;
  delayMs: number;
  sameInstance: boolean;
  endpointAbsent: boolean;
}

export default class EntryAbility extends FlutterAbility {
  private engine?: FlutterEngine;
  private channel?: MethodChannel;
  private session?: OwnerSession;

  configureFlutterEngine(engine: FlutterEngine): void {
    this.detach();
    super.configureFlutterEngine(engine);
    const messenger = engine.getDartExecutor().getBinaryMessenger();
    this.engine = engine;
    this.session = new OwnerSession(this.context.filesDir, this.context.applicationInfo.name);
    this.channel = new MethodChannel(messenger, 'org.flclash.harmony/ownerLab');
    this.channel.setMethodCallHandler(this.session);
  }

  cleanUpFlutterEngine(engine: FlutterEngine): void {
    if (engine === this.engine) {
      this.detach();
    }
    super.cleanUpFlutterEngine(engine);
  }

  private detach(): void {
    this.channel?.setMethodCallHandler(null);
    this.channel = undefined;
    this.engine = undefined;
    this.session?.dispose();
    this.session = undefined;
  }
}

class OwnerSession implements MethodCallHandler {
  private readonly bundle: string;
  private readonly connection: OwnerConnection;
  private closed: boolean = false;
  private allowExit: boolean = false;

  constructor(directory: string, bundle: string) {
    this.bundle = bundle;
    this.connection = new OwnerConnection(directory, bundle);
  }

  dispose(): void {
    this.closed = true;
    this.connection.dispose();
  }

  onMethodCall(call: MethodCall, result: MethodResult): void {
    if (this.closed) {
      result.error('session', 'Owner session unavailable', null);
      return;
    }
    if (call.method === 'report') {
      const stage = String(call.argument('stage'));
      if (resultStage.test(stage) || failedStage.test(stage) || /^snapshot\.bytes\.[1-9][0-9]{4,6}$/.test(stage)) {
        hilog.info(0, 'OwnerLab', '%{public}s', stage);
      }
      result.success(null);
      return;
    }
    if (call.method === 'inspect') {
      this.run(result, 'inspect', () => this.connection.inspect());
      return;
    }
    if (call.method === 'start') {
      this.status(result, 'start', () => this.connection.start());
      return;
    }
    if (call.method === 'recover' || call.method === 'attach') {
      this.allowExit = false;
      this.status(result, call.method, () => this.connection.attach(call.method === 'recover'));
      return;
    }
    if (call.method === 'exitClient') {
      if (!this.allowExit || this.bundle !== 'org.flclash.harmony.vpncheck') {
        result.error('exit', 'Owner client exit unavailable', null);
        return;
      }
      this.allowExit = false;
      hilog.info(0, 'OwnerLab', 'client.exiting');
      new process.ProcessManager().exit(0);
      return;
    }
    if (call.method === 'observe') {
      this.run(result, 'observe', async () => {
        await this.connection.observe();
        return 'attached';
      });
      return;
    }
    if (call.method === 'endObservation') {
      try {
        this.connection.endObservation();
        result.success(null);
      } catch {
        result.error('release', 'Owner observation release failed', null);
      }
      return;
    }
    if (call.method === 'readFrame') {
      this.run(result, 'read', async () => this.connection.receive());
      return;
    }
    if (call.method === 'writeFrame') {
      try {
        const frame: Object | null = call.argument('frame');
        if (typeof frame !== 'string') {
          throw new Error('Invalid frame');
        }
        this.connection.send(frame);
        result.success(null);
      } catch {
        result.error('write', 'Owner lab write failed', null);
      }
      return;
    }
    if (call.method === 'disconnect') {
      if (this.connection.disconnect()) this.allowExit = true;
      result.success(null);
      return;
    }
    if (call.method === 'snapshot') {
      this.status(result, 'snapshot', () => this.connection.snapshot());
      return;
    }
    if (call.method === 'stop') {
      this.status(result, 'stop', () => this.connection.stop());
      return;
    }
    if (call.method === 'cleanup') {
      this.status(result, 'cleanup', () => this.connection.cleanup());
      return;
    }
    result.notImplemented();
  }

  private run(result: MethodResult, code: string, action: () => Promise<Object>): void {
    action().then((value: Object) => {
      result.success(value);
    }, () => {
      result.error(code, 'Owner lab request failed', null);
    });
  }

  private status(result: MethodResult, method: string, action: () => Promise<TunnelSnapshot>): void {
    this.run(result, method, async () => this.summary(await action(), method === 'cleanup'));
  }

  private summary(state: TunnelSnapshot, endpointAbsent: boolean): string {
    if (this.closed || state.errorCode !== Fault.None) {
      throw new Error('Owner unavailable');
    }
    const view: OwnerSummary = {
      phase: state.phase,
      generation: state.generation,
      seq: state.seq,
      checks: state.checks,
      delayMs: state.delayMs,
      sameInstance: true,
      endpointAbsent: endpointAbsent
    };
    return JSON.stringify(view);
  }
}
