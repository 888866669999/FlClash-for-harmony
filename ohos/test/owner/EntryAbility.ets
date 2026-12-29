import { childProcessManager } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { hilog } from '@kit.PerformanceAnalysisKit';
import {
  FlutterAbility, FlutterEngine, MethodCall, MethodCallHandler, MethodChannel, MethodResult
} from '@ohos/flutter_ohos';
import './CoreOwner';
import { Fault, Phase, TunnelSnapshot } from '../service/TunnelSnapshot';
import { OwnerLink } from './OwnerLink';

const resultStage = /^(PASS|(start|running|disconnect|attach|checks|stop|cleanup)\.ok|FAIL\.close)$/;
const failedStage = /^FAIL\.(start|running|disconnect|attach|checks|stop|cleanup|close)\.(StateError|TimeoutException|PlatformException|Error)\.[0-9]{1,5}(\.[0-9]{1,5})?$/;
const CHILD = 'entry/ets/entryability/CoreOwner.ets';
const START_TIMEOUT_MS = 10000;
const RETRY_MS = 100;

interface OwnerSummary {
  phase: Phase;
  generation: number;
  seq: number;
  checks: number;
  delayMs: number;
  sameInstance: boolean;
  endpointAbsent: boolean;
}

function pause(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(() => resolve(), ms);
  });
}

export default class EntryAbility extends FlutterAbility implements MethodCallHandler {
  private channel?: MethodChannel;
  private started: boolean = false;
  private expected: string = '';
  private link?: OwnerLink;

  configureFlutterEngine(engine: FlutterEngine): void {
    super.configureFlutterEngine(engine);
    const messenger = engine.getDartExecutor().getBinaryMessenger();
    this.channel = new MethodChannel(messenger, 'org.flclash.harmony/ownerLab');
    this.channel.setMethodCallHandler(this);
  }

  cleanUpFlutterEngine(engine: FlutterEngine): void {
    this.channel?.setMethodCallHandler(null);
    this.channel = undefined;
    this.disconnect();
    this.expected = '';
    super.cleanUpFlutterEngine(engine);
  }

  onMethodCall(call: MethodCall, result: MethodResult): void {
    if (call.method === 'report') {
      const stage = String(call.argument('stage'));
      if (resultStage.test(stage) || failedStage.test(stage)) {
        hilog.info(0, 'OwnerLab', '%{public}s', stage);
      }
      result.success(null);
      return;
    }
    if (call.method === 'start') {
      if (this.started) {
        result.error('start', 'Owner already started', null);
        return;
      }
      this.started = true;
      this.run(result, 'start', () => this.start());
      return;
    }
    if (call.method === 'disconnect') {
      this.disconnect();
      result.success(null);
      return;
    }
    if (call.method === 'attach') {
      this.run(result, 'attach', () => this.attach());
      return;
    }
    if (call.method === 'snapshot') {
      this.run(result, 'snapshot', () => this.snapshot());
      return;
    }
    if (call.method === 'stop') {
      this.run(result, 'stop', () => this.stop());
      return;
    }
    if (call.method === 'cleanup') {
      this.run(result, 'cleanup', () => this.cleanup());
      return;
    }
    result.notImplemented();
  }

  private run(result: MethodResult, code: string, action: () => Promise<string>): void {
    action().then((value: string) => {
      result.success(value);
    }, () => {
      result.error(code, 'Owner lab request failed', null);
    });
  }

  private async start(): Promise<string> {
    if (!childProcessManager.isArkChildProcessSupported()) {
      throw new Error('Owner child unsupported');
    }
    await OwnerLink.requireAbsent(this.context.filesDir);
    if (!this.channel) {
      throw new Error('Child launch cancelled');
    }
    const instance = util.generateRandomUUID(false);
    const ticket = util.generateRandomUUID(false);
    if (!instance || !ticket) {
      throw new Error('Owner start unavailable');
    }
    try {
      await childProcessManager.startArkChildProcess(CHILD, {
        entryParams: this.context.filesDir + '|' + instance + '|' + ticket
      });
    } catch {
      throw new Error('Child launch failed');
    }
    if (!this.channel) {
      throw new Error('Owner detached');
    }
    this.expected = instance;
    const deadline = Date.now() + START_TIMEOUT_MS;
    let link: OwnerLink | undefined;
    while (!link && this.channel && Date.now() < deadline) {
      const candidate = new OwnerLink(this.context.filesDir, instance, ticket);
      let attached: TunnelSnapshot | undefined;
      try {
        attached = await candidate.attach();
      } catch {
        candidate.dispose();
        throw new Error('Owner attach failed');
      }
      if (!this.channel) {
        candidate.dispose();
        throw new Error('Owner detached');
      }
      if (attached) {
        if (attached.generation !== 0 || attached.phase !== Phase.Idle) {
          candidate.dispose();
          throw new Error('Unexpected owner state');
        }
        link = candidate;
      } else {
        candidate.dispose();
        await pause(RETRY_MS);
      }
    }
    if (!link) {
      throw new Error('Owner start timeout');
    }
    const owner: OwnerLink = link;
    try {
      const started = await owner.start();
      if (started.generation !== 1 || !this.channel) {
        throw new Error('Owner start unconfirmed');
      }
      const result = this.summary(owner, false);
      this.link = owner;
      return result;
    } catch {
      owner.dispose();
      throw new Error('Owner start failed');
    }
  }

  private async attach(): Promise<string> {
    if (!this.expected || this.link) {
      throw new Error('Owner attach unavailable');
    }
    const link = new OwnerLink(this.context.filesDir, this.expected);
    let attached: TunnelSnapshot | undefined;
    try {
      attached = await link.attach();
    } catch {
      link.dispose();
      throw new Error('Owner attach failed');
    }
    if (!attached || attached.generation !== 1 || attached.phase !== Phase.Running || attached.checks < 1) {
      link.dispose();
      throw new Error('Owner not running');
    }
    const summary = this.summary(link, false);
    this.link = link;
    return summary;
  }

  private async snapshot(): Promise<string> {
    const link = this.requireLink();
    const next = await link.refresh();
    if (!next) {
      throw new Error('Owner unavailable');
    }
    return this.summary(link, false);
  }

  private async stop(): Promise<string> {
    const link = this.requireLink();
    await link.stop();
    return this.summary(link, false);
  }

  private async cleanup(): Promise<string> {
    const link = this.requireLink();
    await link.waitForCleanup();
    return this.summary(link, true);
  }

  private requireLink(): OwnerLink {
    if (!this.link) {
      throw new Error('Owner not attached');
    }
    return this.link;
  }

  private disconnect(): void {
    if (this.link) {
      this.link.dispose();
      this.link = undefined;
    }
  }

  private summary(link: OwnerLink, endpointAbsent: boolean): string {
    const state = link.state();
    if (!this.expected || state.instance !== this.expected || state.errorCode !== Fault.None) {
      throw new Error('Owner identity mismatch');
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
