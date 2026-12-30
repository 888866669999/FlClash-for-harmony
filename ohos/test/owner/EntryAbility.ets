import { process, util } from '@kit.ArkTS';
import { hilog } from '@kit.PerformanceAnalysisKit';
import {
  FlutterAbility, FlutterEngine, MethodCall, MethodCallHandler, MethodChannel, MethodResult
} from '@ohos/flutter_ohos';
import { OwnerLauncher } from './OwnerLauncher';
import { Fault, Phase, TunnelSnapshot } from '../service/TunnelSnapshot';
import { OwnerLink } from './OwnerLink';

const resultStage = /^(PASS|(start|recover|running|observe|disconnect|attach|resume|checks|manager|stop|cleanup)\.ok|FAIL\.close)$/;
const failedStage = /^FAIL\.(start|recover|running|observe|disconnect|attach|resume|checks|manager|stop|cleanup|close)\.(StateError|TimeoutException|PlatformException|Error)\.[0-9]{1,5}(\.[0-9]{1,5})?$/;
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
  private readonly directory: string;
  private readonly bundle: string;
  private closed: boolean = false;
  private inspecting: boolean = false;
  private observed?: TunnelSnapshot;
  private started: boolean = false;
  private readonly launcher: OwnerLauncher = new OwnerLauncher();
  private expected: string = '';
  private link?: OwnerLink;
  private allowExit: boolean = false;

  constructor(directory: string, bundle: string) {
    this.directory = directory;
    this.bundle = bundle;
  }

  dispose(): void {
    this.closed = true;
    this.launcher.dispose();
    this.disconnect();
    this.observed = undefined;
  }

  private async inspect(): Promise<string> {
    this.observed = undefined;
    this.inspecting = true;
    try {
      const probe = await OwnerLink.inspect(this.directory);
      if (this.closed) {
        throw new Error('Owner detached');
      }
      this.observed = probe.snapshot;
      return probe.status;
    } finally {
      this.inspecting = false;
    }
  }

  onMethodCall(call: MethodCall, result: MethodResult): void {
    if (this.closed || this.inspecting) {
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
    if (call.method === 'inspect' && !this.started) {
      this.run(result, 'inspect', () => this.inspect());
      return;
    }
    if (call.method === 'start' || call.method === 'recover') {
      if (this.started) {
        result.error(call.method, 'Owner already started', null);
        return;
      }
      this.started = true;
      if (call.method === 'recover') {
        this.run(result, 'recover', () => this.attach(true));
      } else {
        this.run(result, 'start', () => this.start());
      }
      return;
    }
    if (call.method === 'exitClient') {
      if (!this.allowExit || this.link || !this.expected || this.closed ||
        this.bundle !== 'org.flclash.harmony.vpncheck') {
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
        await this.requireLink().observe();
        return 'attached';
      });
      return;
    }
    if (call.method === 'endObservation') {
      try {
        this.link?.endObservation();
        result.success(null);
      } catch {
        result.error('release', 'Owner observation release failed', null);
      }
      return;
    }
    if (call.method === 'readFrame') {
      this.run(result, 'read', async () => this.requireLink().receive());
      return;
    }
    if (call.method === 'writeFrame') {
      try {
        const frame: Object | null = call.argument('frame');
        if (typeof frame !== 'string') {
          throw new Error('Invalid frame');
        }
        this.requireLink().send(frame);
        result.success(null);
      } catch {
        result.error('write', 'Owner lab write failed', null);
      }
      return;
    }
    if (call.method === 'disconnect') {
      this.allowExit = this.link?.state().phase === Phase.Running;
      this.disconnect();
      result.success(null);
      return;
    }
    if (call.method === 'attach') {
      this.allowExit = false;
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

  private run(result: MethodResult, code: string, action: () => Promise<Object>): void {
    action().then((value: Object) => {
      result.success(value);
    }, () => {
      result.error(code, 'Owner lab request failed', null);
    });
  }

  private async start(): Promise<string> {
    await OwnerLink.requireAbsent(this.directory);
    if (this.closed) {
      throw new Error('Owner launch cancelled');
    }
    const instance = util.generateRandomUUID(false);
    const ticket = util.generateRandomUUID(false);
    if (!instance || !ticket) {
      throw new Error('Owner start unavailable');
    }
    await this.launcher.launch(this.bundle, this.directory, instance, ticket);
    if (this.closed) {
      throw new Error('Owner detached');
    }
    this.expected = instance;
    const deadline = Date.now() + START_TIMEOUT_MS;
    let link: OwnerLink | undefined;
    while (!link && !this.closed && Date.now() < deadline) {
      const candidate = new OwnerLink(this.directory, instance, ticket);
      let attached: TunnelSnapshot | undefined;
      try {
        attached = await candidate.attach();
      } catch {
        candidate.dispose();
        throw new Error('Owner attach failed');
      }
      if (this.closed) {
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
      if (started.generation !== 1 || this.closed) {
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

  private async attach(recover: boolean = false): Promise<string> {
    const baseline = recover ? this.observed : undefined;
    const instance = recover ? baseline?.instance : this.expected;
    if (!instance || this.link || this.closed) {
      throw new Error('Owner attach unavailable');
    }
    const link = new OwnerLink(this.directory, instance);
    let attached: TunnelSnapshot | undefined;
    try {
      attached = await link.attach(baseline);
    } catch {
      link.dispose();
      throw new Error('Owner attach failed');
    }
    if (!attached || attached.generation !== 1 || attached.phase !== Phase.Running || attached.checks < 1) {
      link.dispose();
      throw new Error('Owner not running');
    }
    if (this.closed || this.link || attached.errorCode !== Fault.None) {
      link.dispose();
      throw new Error('Stale owner attach');
    }
    if (recover) {
      this.expected = instance;
      this.observed = undefined;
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
