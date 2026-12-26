import bridge from 'libflclash_bridge.so';
import { coreProbe, ProbeState } from '../diagnostic/CoreProbe';

@ComponentV2
export struct ProbeView {
  @Param bundle: string = '';
  @Param filesDir: string = '';
  @Event profiles: () => void = () => {};
  @Event review: () => void = () => {};
  @Local state: ProbeState = ProbeState.Idle;
  @Local checks: number = 0;
  private readonly changed = (state: ProbeState, checks: number): void => {
    this.checks = checks;
    this.state = state;
  };

  aboutToAppear(): void {
    coreProbe.attach(this.changed, bridge.serviceLab ? this.filesDir : '');
  }

  aboutToDisappear(): void {
    coreProbe.detach(this.changed);
  }

  @Computed
  get busy(): boolean {
    return this.state === ProbeState.Waiting || this.state === ProbeState.Checking ||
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
        return bridge.serviceLab ? $r('app.string.service_warning') : $r('app.string.probe_warning');
    }
  }

  build() {
    Scroll() {
      Column({ space: 18 }) {
        Image($r('app.media.glyph'))
          .size({ width: 64, height: 64 })
          .objectFit(ImageFit.Contain)
          .accessibilityLevel('no')
        Column({ space: 6 }) {
          Text($r('app.string.probe_title'))
            .fontSize(28)
            .fontWeight(FontWeight.Bold)
            .fontColor($r('app.color.primary_text'))
          Text($r('app.string.probe_details'))
            .fontSize(14)
            .fontColor($r('app.color.secondary_text'))
        }
        .alignItems(HorizontalAlign.Start)
        Text(bridge.serviceLab ? $r('app.string.service_info') : $r('app.string.probe_info'))
          .fontSize(17)
          .lineHeight(27)
          .fontColor($r('app.color.primary_text'))
        Row({ space: 12 }) {
          if (this.busy && this.state !== ProbeState.ServiceLost && this.state !== ProbeState.ServiceRun) {
            LoadingProgress().size({ width: 24, height: 24 }).color($r('app.color.accent'))
          }
          Text(this.message)
            .fontSize(15)
            .lineHeight(23)
            .layoutWeight(1)
            .fontColor(this.state === ProbeState.Passed || this.state === ProbeState.TunnelPassed ||
              this.state === ProbeState.ServiceComplete || this.state === ProbeState.ServiceRun ?
              $r('app.color.success') :
              ((this.busy && this.state !== ProbeState.ServiceLost) || this.state === ProbeState.Idle ? $r('app.color.secondary_text') : $r('app.color.failure')))
        }
        .width('100%')
        Column({ space: 8 }) {
          if (this.busy) {
            Button(this.state === ProbeState.ServiceRun || this.state === ProbeState.ServiceLost ?
              $r('app.string.service_stop') : $r('app.string.cancel'))
              .width('100%')
              .height(48)
              .buttonStyle(ButtonStyleMode.NORMAL)
              .enabled(this.state !== ProbeState.Stopping && this.state !== ProbeState.ServiceDrain)
              .onClick(() => coreProbe.cancel())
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
              .onClick(() => coreProbe.start(this.bundle, true))
            if (bridge.serviceLab) {
              Button($r('app.string.service_start'))
                .width('100%')
                .height(48)
                .buttonStyle(ButtonStyleMode.NORMAL)
                .fontColor($r('app.color.accent'))
                .enabled(!this.pending)
                .onClick(() => coreProbe.start(this.bundle, false, true))
            }
          }
          Button($r('app.string.profile_title'))
            .width('100%')
            .height(48)
            .buttonStyle(ButtonStyleMode.NORMAL)
            .fontColor($r('app.color.primary_text'))
            .enabled(!this.busy || this.state === ProbeState.ServiceRun || this.state === ProbeState.ServiceLost)
            .onClick(() => this.profiles())
          Button($r('app.string.disclaimer'))
            .buttonStyle(ButtonStyleMode.TEXTUAL)
            .fontColor($r('app.color.accent'))
            .enabled(!this.busy)
            .onClick(() => this.review())
        }
      }
      .alignItems(HorizontalAlign.Start)
      .width('100%')
      .padding({ top: 40, bottom: 24 })
    }
    .height('100%')
    .align(Alignment.Top)
  }
}
