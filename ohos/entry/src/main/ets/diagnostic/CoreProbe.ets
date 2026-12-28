import { common, Want } from '@kit.AbilityKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { util } from '@kit.ArkTS';
import { vpnExtension } from '@kit.NetworkKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import bridge from 'libflclash_bridge.so';
import { protectedProfileRoot } from '../profile/ProfileArea';
import { LinkState, ServiceLink } from '../service/ServiceLink';
import { Fault, Phase, SelectionMode, TrafficTotals, TunnelSnapshot } from '../service/TunnelSnapshot';
import { EXTENSION, ProbeChannel, Signal, trialRevision } from './ProbeChannel';

export enum ProbeState {
  Idle,
  Waiting,
  Checking,
  Stopping,
  StopPending,
  Passed,
  Failed,
  Denied,
  TimedOut,
  Unsupported,
  StartFailed,
  StopFailed,
  TunnelChecking,
  TunnelPassed,
  TunnelFailed,
  TunnelStopFailed,
  ServiceConnect,
  ServicePrepare,
  ServiceAttach,
  ServiceRun,
  ServiceDrain,
  ServiceComplete,
  ServiceLost,
  ServiceFailed,
  LaunchPending,
  TrialChecking,
  TrialPassed,
  TrialFailed
}

export enum ProbeKind {
  Loopback,
  Tunnel,
  Service,
  Trial
}

class Attempt {
  readonly request: string = util.generateRandomUUID(false);
  readonly channel: ProbeChannel;
  readonly observer: vpnExtension.VpnObserver = vpnExtension.createVpnObserver();
  readonly want: Want;
  readonly kind: ProbeKind;
  pending?: ProbeState;
  launch?: Promise<void>;
  started: boolean = false;
  requested: boolean = false;
  inFlight: boolean = false;
  challenge: string = '';
  revision: number = 0;
  trialRoot: string = '';
  cancelled: boolean = false;
  timer: number = -1;

  constructor(bundle: string, kind: ProbeKind) {
    this.kind = kind;
    this.channel = new ProbeChannel(bundle, this.request);
    this.want = { bundleName: bundle, abilityName: EXTENSION, parameters: { request: this.request } };
  }
}

type ProbeListener = (state: ProbeState, checks: number, snapshot?: TunnelSnapshot, rates?: TrafficTotals) => void;

class CoreProbe {
  private active?: Attempt;
  private state: ProbeState = ProbeState.Idle;
  private listener?: ProbeListener;
  private visible: boolean = true;
  private directory: string = '';
  private link?: ServiceLink;
  private checks: number = 0;

  attach(listener: ProbeListener, directory: string = ''): void {
    this.listener = listener;
    if (this.link) {
      this.update(ProbeState.ServiceConnect);
      this.link.observe(this.visible);
      return;
    }
    listener(this.state, this.checks);
    if (directory && !this.active && !this.directory) {
      this.directory = directory;
      this.connect();
    }
  }

  detach(listener: ProbeListener): void {
    if (this.listener === listener) {
      this.listener = undefined;
      this.link?.observe(false);
      this.cancelDiagnostic();
    }
  }

  setVisible(visible: boolean): void {
    if (this.visible !== visible) {
      this.visible = visible;
      if (this.listener && this.link) {
        if (visible && this.state === ProbeState.ServiceRun) {
          this.update(ProbeState.ServiceConnect);
        }
        this.link.observe(visible);
      }
    }
  }

  private update(state: ProbeState, checks: number = 0, snapshot?: TunnelSnapshot, rates?: TrafficTotals): void {
    if (state !== this.state || checks !== this.checks) {
      hilog.info(0, 'CoreProbe', 'probe.state %{public}d', state);
    }
    this.checks = checks;
    this.state = state;
    this.listener?.(state, checks, snapshot, rates);
  }

  start(bundle: string, kind: ProbeKind = ProbeKind.Loopback, context?: common.Context): void {
    if (this.active || this.link || !this.listener || (kind === ProbeKind.Service && !this.directory)) {
      return;
    }
    if (!canIUse('SystemCapability.Communication.NetManager.Vpn')) {
      this.update(ProbeState.Unsupported);
      return;
    }
    let attempt: Attempt;
    try {
      attempt = new Attempt(bundle, kind);
    } catch {
      this.update(ProbeState.StartFailed);
      return;
    }
    if (kind === ProbeKind.Trial && bridge.serviceLab) {
      try {
        attempt.trialRoot = protectedProfileRoot(context);
      } catch {
        this.update(ProbeState.TrialFailed);
        return;
      }
    }
    this.active = attempt;
    this.update(ProbeState.Waiting);
    attempt.timer = setTimeout(() => this.finish(attempt, ProbeState.TimedOut), 60000);
    attempt.launch = this.launch(attempt).catch(() => this.finish(attempt, ProbeState.StartFailed));
  }

  choose(mode: SelectionMode): void {
    if (this.listener && this.state === ProbeState.ServiceRun) {
      this.link?.choose(mode);
    }
  }

  cancelDiagnostic(): boolean {
    if (!this.active || this.active.kind === ProbeKind.Service) {
      return false;
    }
    this.cancel();
    return this.state === ProbeState.Stopping;
  }

  cancel(): void {
    if (this.link) {
      this.link.stop();
    } else if (this.active) {
      this.active.cancelled = true;
      this.finish(this.active, ProbeState.Idle);
    }
  }

  private async prepareTrial(attempt: Attempt): Promise<number> {
    if (!attempt.trialRoot) {
      return 0;
    }
    try {
      const result: Promise<string> = bridge.profileTrial(attempt.trialRoot, 'prepare', 0, attempt.request);
      return trialRevision(await result);
    } catch {
      return 0;
    }
  }

  private async launch(attempt: Attempt): Promise<void> {
    if (attempt.kind === ProbeKind.Trial) {
      attempt.revision = await this.prepareTrial(attempt);
      if (this.active !== attempt) {
        return;
      }
      if (!attempt.revision) {
        this.finish(attempt, ProbeState.TrialFailed);
        return;
      }
    }
    await attempt.channel.listen((code, challenge, revision) => this.receive(attempt, code, challenge, revision));
    if (this.active !== attempt || this.state !== ProbeState.Waiting) {
      return;
    }
    attempt.observer.onAuthorizationResult((accepted: boolean) => {
      hilog.info(0, 'CoreProbe', accepted ? 'probe.authorized' : 'probe.denied');
      if (!accepted) {
        this.finish(attempt, ProbeState.Denied);
      }
    });
    if (this.active !== attempt) {
      attempt.observer.offAuthorizationResult();
      return;
    }
    attempt.requested = true;
    hilog.info(0, 'CoreProbe', 'probe.launching');
    attempt.inFlight = true;
    try {
      await vpnExtension.startVpnExtensionAbility(attempt.want);
    } catch (error) {
      hilog.warn(0, 'CoreProbe', 'probe.launch_failed %{public}d', (error as BusinessError)?.code ?? -1);
      this.finish(attempt, ProbeState.StartFailed);
      return;
    } finally {
      attempt.inFlight = false;
    }
    attempt.started = true;
    hilog.info(0, 'CoreProbe', 'probe.started');
    this.tryRun(attempt);
  }

  private receive(attempt: Attempt, code: number, challenge: string, revision: number): void {
    if (this.active !== attempt) {
      return;
    }
    if (code === Signal.Ready && this.state === ProbeState.Waiting) {
      attempt.challenge = challenge;
      this.tryRun(attempt);
    } else if (challenge !== attempt.challenge || !attempt.challenge) {
      return;
    } else if (attempt.kind === ProbeKind.Service && this.state === ProbeState.ServiceConnect) {
      if (code === Signal.ServiceReady) {
        this.unsubscribe(attempt);
        this.active = undefined;
        this.connect(challenge, attempt.request);
      } else if (code === Signal.ServiceUnavailable) {
        this.finish(attempt, ProbeState.StartFailed);
      }
    } else if (attempt.kind === ProbeKind.Tunnel && (this.state === ProbeState.TunnelChecking || attempt.pending !== undefined)) {
      if (code === Signal.TunnelPassed || code === Signal.TunnelFailed || code === Signal.TunnelStopFailed) {
        const result = code === Signal.TunnelPassed ? ProbeState.TunnelPassed : ProbeState.TunnelFailed;
        const finalState = code === Signal.TunnelStopFailed ? ProbeState.TunnelStopFailed : (attempt.pending ?? result);
        attempt.pending = undefined;
        this.beginStop(attempt, finalState);
      }
    } else if (this.state === ProbeState.TrialChecking && revision === attempt.revision) {
      if (code === Signal.TrialPassed || code === Signal.TrialFailed) {
        this.finish(attempt, code === Signal.TrialPassed ? ProbeState.TrialPassed : ProbeState.TrialFailed);
      }
    } else if (this.state === ProbeState.Checking) {
      if (code === Signal.Passed || code === Signal.Failed) {
        this.finish(attempt, code === Signal.Passed ? ProbeState.Passed : ProbeState.Failed);
      }
    }
  }

  private tryRun(attempt: Attempt): void {
    // A previously authorized extension can start without an authorization dialog or callback.
    if (this.active !== attempt || this.state !== ProbeState.Waiting || !attempt.started || !attempt.challenge) {
      return;
    }
    clearTimeout(attempt.timer);
    attempt.timer = setTimeout(() => this.finish(attempt, ProbeState.TimedOut), 10000);
    if (attempt.kind === ProbeKind.Service) {
      this.update(ProbeState.ServiceConnect);
      attempt.channel.send(Signal.PrepareService, attempt.challenge)
        .catch(() => this.finish(attempt, ProbeState.StartFailed));
      return;
    }
    if (attempt.kind === ProbeKind.Trial) {
      this.update(ProbeState.TrialChecking);
      attempt.channel.send(Signal.RunTrial, attempt.challenge, attempt.revision)
        .catch(() => this.finish(attempt, ProbeState.TrialFailed));
      return;
    }
    this.update(attempt.kind === ProbeKind.Tunnel ? ProbeState.TunnelChecking : ProbeState.Checking);
    attempt.channel.send(attempt.kind === ProbeKind.Tunnel ? Signal.RunTunnel : Signal.Run, attempt.challenge)
      .catch(() => this.finish(attempt, ProbeState.Failed));
  }

  private finish(attempt: Attempt, result: ProbeState): void {
    if (this.active !== attempt || this.state === ProbeState.Stopping || this.state === ProbeState.StopPending ||
      this.state === ProbeState.LaunchPending) {
      return;
    }
    if (this.state === ProbeState.TunnelChecking) {
      attempt.pending = result;
      this.update(ProbeState.Stopping);
      clearTimeout(attempt.timer);
      attempt.timer = setTimeout(() => {
        if (this.active === attempt && attempt.pending !== undefined) {
          attempt.pending = undefined;
          this.beginStop(attempt, ProbeState.TunnelStopFailed);
        }
      }, 5000);
      attempt.channel.send(Signal.CancelTunnel, attempt.challenge)
        .catch(() => hilog.warn(0, 'CoreProbe', 'probe.cancel_unconfirmed'));
      return;
    }
    this.beginStop(attempt, result);
  }

  private unsubscribe(attempt: Attempt): void {
    clearTimeout(attempt.timer);
    attempt.channel.close();
    if (attempt.requested) {
      try {
        attempt.observer.offAuthorizationResult();
      } catch {
        hilog.warn(0, 'CoreProbe', 'Could not remove the VPN observer');
      }
    }
  }

  private connect(instance: string = '', ticket: string = ''): void {
    this.update(ProbeState.ServiceConnect);
    const link = new ServiceLink(this.directory, (status, snapshot, rates) =>
      this.serviceChanged(status, snapshot, rates), instance, ticket);
    this.link = link;
    link.observe(this.visible && this.listener !== undefined);
  }

  private serviceChanged(status: LinkState, snapshot?: TunnelSnapshot, rates?: TrafficTotals): void {
    if (status === LinkState.Closed) {
      this.link = undefined;
      if (!snapshot || (snapshot.errorCode === Fault.None && !snapshot.checks)) {
        this.update(ProbeState.Idle);
      } else {
        this.update(snapshot.errorCode === Fault.None ? ProbeState.ServiceComplete : ProbeState.ServiceFailed,
          snapshot.checks);
      }
    } else if (status === LinkState.Lost || snapshot?.phase === Phase.Unknown) {
      this.update(ProbeState.ServiceLost);
    } else if (status === LinkState.Stopping || snapshot?.phase === Phase.Stopping || snapshot?.phase === Phase.Idle) {
      this.update(ProbeState.ServiceDrain);
    } else if (snapshot?.phase === Phase.Running) {
      this.update(ProbeState.ServiceRun, snapshot.checks, snapshot, rates);
    } else if (snapshot?.phase === Phase.Attaching) {
      this.update(ProbeState.ServiceAttach);
    } else {
      this.update(ProbeState.ServicePrepare);
    }
  }

  private beginStop(attempt: Attempt, result: ProbeState): void {
    if (this.state !== ProbeState.Stopping) {
      this.update(ProbeState.Stopping);
    }
    this.unsubscribe(attempt);
    if (!attempt.requested) {
      this.complete(attempt, result);
      return;
    }
    const failure = result === ProbeState.Denied || result === ProbeState.TunnelStopFailed ? result : ProbeState.StopFailed;
    attempt.timer = setTimeout(() => {
      if (this.active === attempt) {
        this.update(attempt.inFlight ? ProbeState.LaunchPending : ProbeState.StopPending);
      }
    }, 5000);
    this.stop(attempt, result, failure);
  }

  private async stop(attempt: Attempt, result: ProbeState, failure: ProbeState): Promise<void> {
    try {
      // Stop targets the ability, not a request. Drain an in-flight launch before allowing another check.
      if (!attempt.started) {
        await attempt.launch;
      }
      if (this.active === attempt && this.state === ProbeState.LaunchPending) {
        this.update(ProbeState.StopPending);
      }
      await vpnExtension.stopVpnExtensionAbility(attempt.want);
      const late = this.state === ProbeState.StopPending && result !== ProbeState.TunnelStopFailed;
      if (!late && result === ProbeState.TrialPassed) {
        await this.verifyTrial(attempt);
        return;
      }
      this.complete(attempt, late ? ProbeState.TimedOut : result);
    } catch {
      this.complete(attempt, failure);
    }
  }

  private async verifyTrial(attempt: Attempt): Promise<void> {
    clearTimeout(attempt.timer);
    attempt.timer = setTimeout(() => this.complete(attempt, ProbeState.TimedOut), 5000);
    let result = ProbeState.TrialFailed;
    try {
      const reply: Promise<string> = bridge.profileTrial(attempt.trialRoot, 'verify', attempt.revision, attempt.request);
      if (await reply === 'ok') {
        result = ProbeState.TrialPassed;
      }
    } catch {
      hilog.warn(0, 'CoreProbe', 'probe.handoff_changed');
    }
    this.complete(attempt, attempt.cancelled ? ProbeState.Idle : result);
  }

  private complete(attempt: Attempt, result: ProbeState): void {
    if (this.active === attempt) {
      clearTimeout(attempt.timer);
      this.active = undefined;
      this.update(result);
    }
  }
}

export const coreProbe = new CoreProbe();
