import { LengthMetrics } from '@kit.ArkUI';
import bridge from 'libflclash_bridge.so';
import { coreProbe, ProbeKind, ProbeState } from '../diagnostic/CoreProbe';
import { SelectionMode, TrafficTotals, TunnelSnapshot } from '../service/TunnelSnapshot';
import { BackButton, brand, Destination, Workspace } from './Workspace';

function bytes(value?: number): string {
  return value === undefined ? '—' : `${value} B`;
}

function rate(value?: number): string {
  return value === undefined ? '—' : `${value} B/s`;
}

function probeInfo(): Resource {
  if (!bridge.serviceLab) {
    return $r('app.string.probe_info');
  }
  return bridge.emulatorBuild ? $r('app.string.service_info') : $r('app.string.service_device_info');
}

@ComponentV2
export struct ProbeView {
  @Require @Param scroller: Scroller;
  @Param bundle: string = '';
  @Param filesDir: string = '';
  @Event back: () => void = () => {};
  @Event profiles: () => void = () => {};
  @Event review: () => void = () => {};
  @Local state: ProbeState = ProbeState.Idle;
  @Local checks: number = 0;
  @Local selection?: TunnelSnapshot;
  @Local rates?: TrafficTotals;
  private revealPending: boolean = false;
  private readonly revealStatus = (): void => {
    this.cancelReveal();
    const context = this.getUIContext();
    const view = this.scroller.getFrameNode();
    const status = context.getFrameNodeById('probe-status');
    if (!view || !status) {
      return;
    }
    const top = status.getPositionToWindow().y - view.getPositionToWindow().y;
    const height = context.px2vp(status.getMeasuredSize().height);
    const viewport = context.px2vp(view.getMeasuredSize().height);
    if (top < 0 || top + height > viewport) {
      this.scroller.scrollBy(0, top - 8);
    }
  };
  private readonly changed = (state: ProbeState, checks: number, snapshot?: TunnelSnapshot,
    rates?: TrafficTotals): void => {
    if (state !== this.state && state !== ProbeState.Idle && !this.revealPending) {
      this.revealPending = true;
      this.getUIContext().getUIObserver().on('didLayout', this.revealStatus);
    }
    if (snapshot?.seq !== this.selection?.seq || snapshot?.instance !== this.selection?.instance) {
      this.selection = snapshot;
    }
    this.rates = rates;
    this.checks = checks;
    this.state = state;
  };

  private cancelReveal(): void {
    if (this.revealPending) {
      this.getUIContext().getUIObserver().off('didLayout', this.revealStatus);
      this.revealPending = false;
    }
  }

  aboutToAppear(): void {
    coreProbe.attach(this.changed, bridge.serviceLab ? this.filesDir : '');
  }

  aboutToDisappear(): void {
    this.cancelReveal();
    coreProbe.detach(this.changed);
  }

  @Computed
  get busy(): boolean {
    return this.state === ProbeState.TrialChecking || this.state === ProbeState.Waiting || this.state === ProbeState.Checking ||
      this.state === ProbeState.Stopping || this.state === ProbeState.TunnelChecking ||
      this.state === ProbeState.ServiceConnect || this.state === ProbeState.ServicePrepare ||
      this.state === ProbeState.ServiceAttach || this.state === ProbeState.ServiceRun ||
      this.state === ProbeState.ServiceDrain || this.state === ProbeState.ServiceLost;
  }

  @Computed
  get pending(): boolean {
    return this.state === ProbeState.StopPending || this.state === ProbeState.LaunchPending;
  }

  @Computed
  get message(): Resource {
    switch (this.state) {
      case ProbeState.TrialChecking:
        return $r('app.string.trial_checking');
      case ProbeState.TrialPassed:
        return $r('app.string.trial_passed');
      case ProbeState.TrialFailed:
        return $r('app.string.trial_failed');
      case ProbeState.ServiceConnect:
        return $r('app.string.service_connect');
      case ProbeState.ServicePrepare:
        return $r('app.string.service_prepare');
      case ProbeState.ServiceAttach:
        return $r('app.string.service_attach');
      case ProbeState.ServiceRun:
        return $r('app.string.service_run', this.checks);
      case ProbeState.ServiceDrain:
        return $r('app.string.service_drain');
      case ProbeState.ServiceLost:
        return $r('app.string.service_lost');
      case ProbeState.ServiceComplete:
        return $r('app.string.service_complete', this.checks);
      case ProbeState.ServiceFailed:
        return $r('app.string.service_failed');
      case ProbeState.TunnelChecking:
        return $r('app.string.probe_tunnel_checking');
      case ProbeState.TunnelPassed:
        return $r('app.string.probe_tunnel_passed');
      case ProbeState.TunnelFailed:
        return $r('app.string.probe_tunnel_failed');
      case ProbeState.TunnelStopFailed:
        return $r('app.string.probe_tunnel_stop_failed');
      case ProbeState.Waiting:
        return $r('app.string.probe_waiting');
      case ProbeState.Checking:
        return $r('app.string.probe_checking');
      case ProbeState.Stopping:
        return $r('app.string.probe_stopping');
      case ProbeState.LaunchPending:
        return $r('app.string.probe_launch_pending');
      case ProbeState.StopPending:
        return $r('app.string.probe_stop_pending');
      case ProbeState.Passed:
        return $r('app.string.probe_passed');
      case ProbeState.Failed:
        return $r('app.string.probe_failed');
      case ProbeState.Denied:
        return $r('app.string.probe_denied');
      case ProbeState.TimedOut:
        return $r('app.string.probe_timeout');
      case ProbeState.Unsupported:
        return $r('app.string.probe_unsupported');
      case ProbeState.StartFailed:
        return $r('app.string.probe_start_failed');
      case ProbeState.StopFailed:
        return $r('app.string.probe_stop_failed');
      default:
        return bridge.serviceLab && bridge.emulatorBuild ?
          $r('app.string.service_warning') : $r('app.string.probe_warning');
    }
  }

  @Computed
  get passed(): boolean {
    return this.state === ProbeState.TrialPassed || this.state === ProbeState.Passed || this.state === ProbeState.TunnelPassed ||
      this.state === ProbeState.ServiceComplete || this.state === ProbeState.ServiceRun;
  }

  @Computed
  get statusColor(): Resource {
    if (this.passed) {
      return $r('app.color.success');
    }
    return this.state === ProbeState.Idle || (this.busy && this.state !== ProbeState.ServiceLost) ?
      $r('app.color.secondary_text') : $r('app.color.failure');
  }

  @LocalBuilder
  summary() {
    if (bridge.serviceLab) {
      brand()
    } else {
      BackButton({ back: this.back })
    }
    Text($r('app.string.probe_title'))
      .fontSize(30)
      .fontWeight(FontWeight.Bold)
      .fontColor($r('app.color.primary_text'))
    Text(probeInfo())
      .fontSize(16)
      .lineSpacing(LengthMetrics.vp(5))
      .fontColor($r('app.color.secondary_text'))
    Row({ space: 10 }) {
      if (this.busy && this.state !== ProbeState.ServiceLost && !this.passed) {
        LoadingProgress().size({ width: 21, height: 21 }).color($r('app.color.accent'))
      } else {
        SymbolGlyph(this.passed ? $r('sys.symbol.checkmark_circle') :
          (this.state === ProbeState.Idle ? $r('sys.symbol.info_circle') : $r('sys.symbol.exclamationmark_circle')))
          .fontSize(20)
          .fontColor([this.statusColor])
          .accessibilityLevel('no')
      }
      Text(this.message)
        .fontSize(15)
        .lineSpacing(LengthMetrics.vp(4))
        .layoutWeight(1)
        .fontColor(this.statusColor)
    }
    .id('probe-status')
    .alignItems(VerticalAlign.Top)
    .width('100%')
    if (bridge.serviceLab && this.state === ProbeState.ServiceRun) {
      Column({ space: 6 }) {
        Text($r('app.string.service_delay', this.selection && !this.selection.checking ?
          `${this.selection.delayMs} ms` : '—'))
          .id('service-delay')
          .fontSize(15)
          .fontColor($r('app.color.primary_text'))
        Text($r('app.string.service_upload', bytes(this.selection?.traffic?.upload), rate(this.rates?.upload)))
          .id('service-upload')
          .fontSize(15)
          .fontColor($r('app.color.primary_text'))
        Text($r('app.string.service_download', bytes(this.selection?.traffic?.download), rate(this.rates?.download)))
          .id('service-download')
          .fontSize(15)
          .fontColor($r('app.color.primary_text'))
      }
      .alignItems(HorizontalAlign.Start)
      .width('100%')
    }
  }

  @LocalBuilder
  option(mode: SelectionMode, label: Resource) {
    Button({ type: ButtonType.Capsule }) {
      Text(label)
        .fontSize(15)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.selection?.mode === mode ? $r('app.color.on_accent') : $r('app.color.accent'))
        .textAlign(TextAlign.Center)
        .padding({ top: 10, bottom: 10, left: 4, right: 4 })
    }
    .id('proxy-' + mode)
    .buttonStyle(this.selection?.mode === mode ? ButtonStyleMode.EMPHASIZED : ButtonStyleMode.NORMAL)
    .backgroundColor(this.selection?.mode === mode ? $r('app.color.accent') : undefined)
    .accessibilityText(label)
    .accessibilitySelected(this.selection?.mode === mode)
    .constraintSize({ minHeight: 48 })
    .layoutWeight(1)
    .onClick(() => coreProbe.choose(mode))
  }

  @LocalBuilder
  selector() {
    Column({ space: 10 }) {
      Text($r('app.string.selector_title'))
        .fontSize(18)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.primary_text'))
      Row({ space: 8 }) {
        this.option(SelectionMode.Auto, $r('app.string.selector_auto'))
        this.option(SelectionMode.Primary, $r('app.string.selector_primary'))
        this.option(SelectionMode.Alternate, $r('app.string.selector_alternate'))
      }
      .width('100%')
      Text(this.selection?.checking ? $r('app.string.selector_checking') :
        (this.selection?.alternate ? $r('app.string.selector_verified_b') : $r('app.string.selector_verified_a')))
        .id('proxy-result')
        .fontSize(14)
        .fontColor($r('app.color.secondary_text'))
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
  }

  @LocalBuilder
  controls() {
    if (this.busy) {
      Button(this.state === ProbeState.ServiceRun || this.state === ProbeState.ServiceLost ?
        $r('app.string.service_stop') : $r('app.string.cancel'))
        .width('100%')
        .height(48)
        .buttonStyle(ButtonStyleMode.NORMAL)
        .fontColor($r('app.color.accent'))
        .enabled(this.state !== ProbeState.Stopping && this.state !== ProbeState.ServiceDrain)
        .onClick(() => coreProbe.cancel())
      if (bridge.serviceLab && this.state === ProbeState.ServiceRun && this.selection) {
        this.selector()
      }
    } else {
      Button(this.state === ProbeState.Passed ? $r('app.string.probe_repeat') : $r('app.string.probe_start'))
        .width('100%')
        .height(48)
        .backgroundColor($r('app.color.accent'))
        .fontColor($r('app.color.on_accent'))
        .enabled(!this.pending)
        .onClick(() => coreProbe.start(this.bundle))
      Button($r('app.string.probe_tunnel_start'))
        .width('100%')
        .height(48)
        .buttonStyle(ButtonStyleMode.NORMAL)
        .fontColor($r('app.color.accent'))
        .enabled(!this.pending)
        .onClick(() => coreProbe.start(this.bundle, ProbeKind.Tunnel))
      if (bridge.serviceLab) {
        Button($r('app.string.service_start'))
          .width('100%')
          .height(48)
          .buttonStyle(ButtonStyleMode.NORMAL)
          .fontColor($r('app.color.accent'))
          .enabled(!this.pending)
          .onClick(() => coreProbe.start(this.bundle, ProbeKind.Service))
        Button($r('app.string.trial_start'))
          .width('100%')
          .height(48)
          .buttonStyle(ButtonStyleMode.NORMAL)
          .fontColor($r('app.color.accent'))
          .enabled(!this.pending)
          .onClick(() => coreProbe.start(this.bundle, ProbeKind.Trial, this.getUIContext().getHostContext()))
        Text($r('app.string.trial_info'))
          .fontSize(13)
          .lineSpacing(LengthMetrics.vp(3))
          .fontColor($r('app.color.secondary_text'))
          .width('100%')
      }
    }
    if (bridge.serviceLab) {
      Column() {
        Destination({ label: $r('app.string.profile_title'), symbol: $r('sys.symbol.folder'), open: this.profiles })
          .enabled(!this.busy || this.state === ProbeState.ServiceRun || this.state === ProbeState.ServiceLost)
        Destination({ label: $r('app.string.disclaimer'), symbol: $r('sys.symbol.doc_text'), open: this.review })
          .enabled(!this.busy)
      }
      .width('100%')
      .margin({ top: 4 })
    }
  }

  build() {
    Workspace({ scroller: this.scroller, summary: this.summary, controls: this.controls })
  }
}
