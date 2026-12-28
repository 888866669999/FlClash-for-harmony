import { LengthMetrics } from '@kit.ArkUI';
import bridge from 'libflclash_bridge.so';
import { Action } from '../profile/ProfileStore';
import { ProfileLibrary } from './ProfileLibrary';
import { profileFailure, ProfileSummary } from './ProfileSummary';
import { brand, Destination, Workspace } from './Workspace';

@ComponentV2
export struct Dashboard {
  @Require @Param scroller: Scroller;
  @Require @Param library: ProfileLibrary;
  @Event profiles: () => void = () => {};
  @Event inventory: () => void = () => {};
  @Event probe: () => void = () => {};
  @Event review: () => void = () => {};

  aboutToAppear(): void {
    this.library.load();
  }

  @LocalBuilder
  summary() {
    brand()
    if (this.library.draft) {
      Text(this.library.draft.proxies ? $r('app.string.dashboard_selected') : $r('app.string.profile_empty'))
        .fontSize(30)
        .fontWeight(FontWeight.Bold)
        .fontColor($r('app.color.primary_text'))
      if (this.library.draft.proxies) {
        ProfileSummary({ library: this.library, draft: this.library.draft })
      } else {
        Text(bridge.emulatorBuild ? $r('app.string.profile_emulator') : $r('app.string.dashboard_import'))
          .fontSize(16)
          .lineSpacing(LengthMetrics.vp(5))
          .fontColor($r('app.color.secondary_text'))
      }
    } else if (this.library.error) {
      Text(profileFailure(this.library.error))
        .fontSize(16)
        .lineSpacing(LengthMetrics.vp(5))
        .fontColor($r('app.color.failure'))
    }
    if (this.library.pending) {
      LoadingProgress().size({ width: 32, height: 32 }).color($r('app.color.accent'))
    }
  }

  @Computed
  get retry(): boolean {
    return !this.library.draft && !!this.library.error;
  }

  @LocalBuilder
  controls() {
    Button(this.retry ? $r('app.string.retry') : $r('app.string.profile_title'))
      .width('100%')
      .constraintSize({ minHeight: 48 })
      .backgroundColor($r('app.color.accent'))
      .fontColor($r('app.color.on_accent'))
      .enabled(!this.library.pending)
      .onClick(() => {
        if (this.retry) {
          this.library.run(Action.Read);
        } else {
          this.profiles();
        }
      })
    Column() {
      if (this.library.draft?.proxies) {
        Destination({ label: $r('app.string.inventory_title'), symbol: $r('sys.symbol.list_bullet'),
          open: this.inventory })
      }
      if (!bridge.emulatorBuild) {
        Destination({ label: $r('app.string.probe_title'), symbol: $r('sys.symbol.waveform_path_circle'),
          open: this.probe })
      }
      Destination({ label: $r('app.string.disclaimer'), symbol: $r('sys.symbol.doc_text'), open: this.review })
    }
    .width('100%')
  }

  build() {
    Workspace({ scroller: this.scroller, summary: this.summary, controls: this.controls })
      .enabled(!this.library.changing)
  }
}
