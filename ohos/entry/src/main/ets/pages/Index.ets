import { common } from '@kit.AbilityKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import bridge from 'libflclash_bridge.so';
import { coreProbe } from '../diagnostic/CoreProbe';
import { compareStatement, hasConsent, Match, saveConsent } from './Consent';
import { ProfileView } from './ProfileView';
import { ProbeView } from './ProbeView';
import { terms } from './Terms';

enum Page {
  Loading,
  Terms,
  Restate,
  Probe,
  Profiles,
  Review,
  Error
}

const home = bridge.emulatorBuild && !bridge.serviceLab ? Page.Profiles : Page.Probe;

@Entry
@ComponentV2
struct Index {
  private readonly context = this.getUIContext().getHostContext() as common.UIAbilityContext;
  @Local page: Page = Page.Loading;
  @Local input: string = '';
  @Local matching: Match = Match.Partial;
  @Local saving: boolean = false;

  aboutToAppear(): void {
    this.load();
  }

  private async load(): Promise<void> {
    this.page = Page.Loading;
    try {
      this.page = await hasConsent(this.context) ? home : Page.Terms;
    } catch {
      this.page = Page.Error;
    }
  }

  private statement(): string {
    try {
      return this.context.resourceManager.getStringSync($r('app.string.disclaimerNoServiceStatement').id);
    } catch {
      this.page = Page.Error;
      return '';
    }
  }

  private async confirm(): Promise<void> {
    if (this.page !== Page.Restate || this.saving || this.matching !== Match.Complete ||
      compareStatement(this.input, this.statement(), false) !== Match.Complete) {
      return;
    }
    this.saving = true;
    try {
      await saveConsent(this.context);
      this.page = home;
    } catch {
      this.page = Page.Error;
    } finally {
      this.input = '';
      this.saving = false;
    }
  }

  private async exit(): Promise<void> {
    try {
      await this.context.terminateSelf();
    } catch {
      hilog.warn(0, 'FlClash', 'Could not close the disclaimer page');
    }
  }

  onBackPress(): boolean {
    if (this.saving) {
      return true;
    }
    if (this.page === Page.Restate) {
      this.input = '';
      this.matching = Match.Partial;
      this.page = Page.Terms;
      return true;
    }
    if (this.page === Page.Review || (this.page === Page.Profiles && home !== Page.Profiles)) {
      this.page = home;
      return true;
    }
    if (this.page === Page.Probe) {
      coreProbe.cancelDiagnostic();
    }
    return false;
  }

  @Builder
  restatement() {
    Scroll() {
      Column({ space: 18 }) {
        Text($r('app.string.disclaimerRestateTip'))
          .fontSize(16)
          .lineHeight(24)
          .fontColor($r('app.color.secondary_text'))
        Text($r('app.string.disclaimerNoServiceStatement'))
          .fontSize(17)
          .lineHeight(27)
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.primary_text'))
          .copyOption(CopyOptions.InApp)
        TextArea({ text: this.input, placeholder: $r('app.string.disclaimerRestateHint') })
          .fontSize(16)
          .enablePreviewText(true)
          .constraintSize({ minHeight: 128 })
          .enabled(!this.saving)
          .onChange((value: string, preview?: PreviewText) => {
            this.input = value;
            this.matching = compareStatement(value, this.statement(), !!preview?.value);
          })
        if (this.matching === Match.Mismatch) {
          Text($r('app.string.disclaimerRestateMismatch'))
            .fontSize(15)
            .fontColor($r('app.color.failure'))
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .padding({ top: 12, bottom: 24 })
    }
    .align(Alignment.Top)
    .height('100%')
  }

  @Builder
  actions() {
    Row({ space: 12 }) {
      if (this.page === Page.Review) {
        Button($r('app.string.back')).layoutWeight(1).height(48).onClick(() => this.onBackPress())
      } else {
        Button(this.page === Page.Restate ? $r('app.string.cancel') : $r('app.string.exit'))
          .buttonStyle(ButtonStyleMode.NORMAL)
          .layoutWeight(1)
          .height(48)
          .onClick(() => {
            if (this.page === Page.Terms) {
              this.exit();
            } else {
              this.onBackPress();
            }
          })
        Button(this.page === Page.Restate ? $r('app.string.confirm') : $r('app.string.agree'))
          .fontColor($r('app.color.on_accent'))
          .backgroundColor($r('app.color.accent'))
          .enabled(this.page === Page.Terms || this.matching === Match.Complete)
          .layoutWeight(1)
          .height(48)
          .onClick(() => {
            if (this.page === Page.Terms) {
              this.matching = Match.Partial;
              this.page = Page.Restate;
            } else {
              this.confirm();
            }
          })
      }
    }
    .enabled(!this.saving)
    .padding({ top: 12, bottom: 16 })
    .width('100%')
  }

  build() {
    Column() {
      if (this.page === Page.Loading) {
        LoadingProgress().size({ width: 32, height: 32 }).color($r('app.color.accent'))
      } else if (this.page === Page.Error) {
        Text($r('app.string.consent_error')).fontColor($r('app.color.failure')).margin(16)
        Button($r('app.string.retry')).onClick(() => this.load())
      } else if (this.page === Page.Probe) {
        ProbeView({
          bundle: this.context.applicationInfo.name, filesDir: this.context.filesDir,
          review: () => { this.page = Page.Review; },
          profiles: () => { this.page = Page.Profiles; }
        })
          .constraintSize({ maxWidth: 520 })
          .width('100%')
          .padding({ left: 24, right: 24 })
      } else if (this.page === Page.Profiles) {
        ProfileView({
          standalone: home === Page.Profiles,
          navigate: () => { this.page = home === Page.Profiles ? Page.Review : home; },
          pending: (busy: boolean) => { this.saving = busy; }
        })
          .constraintSize({ maxWidth: 520 })
          .width('100%')
          .padding({ left: 24, right: 24 })
      } else {
        Column() {
          Text(this.page === Page.Restate ? $r('app.string.disclaimerRestateTitle') : $r('app.string.disclaimer'))
            .fontSize(23)
            .fontWeight(FontWeight.Bold)
            .width('100%')
            .fontColor($r('app.color.primary_text'))
            .padding({ top: 18, bottom: 12 })
          Stack() {
            if (this.page === Page.Restate) {
              this.restatement()
            } else {
              terms()
            }
          }
          .layoutWeight(1)
          .width('100%')
          this.actions()
        }
        .height('100%')
        .constraintSize({ maxWidth: 752 })
        .width('100%')
        .padding({ left: 16, right: 16 })
      }
    }
    .justifyContent(FlexAlign.Center)
    .width('100%')
    .height('100%')
    .backgroundColor($r('app.color.page_background'))
  }
}
