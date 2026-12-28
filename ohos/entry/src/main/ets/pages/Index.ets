import { common } from '@kit.AbilityKit';
import { KeyboardAvoidMode } from '@kit.ArkUI';
import { hilog } from '@kit.PerformanceAnalysisKit';
import bridge from 'libflclash_bridge.so';
import { coreProbe } from '../diagnostic/CoreProbe';
import { InventorySection, pageSize } from '../profile/ProxyInventory';
import { compareStatement, hasConsent, Match, saveConsent } from './Consent';
import { Dashboard } from './Dashboard';
import { ProfileLibrary } from './ProfileLibrary';
import { ProfilePrompt, ProfileView } from './ProfileView';
import { ProbeView } from './ProbeView';
import { ProxyBrowser } from './ProxyBrowser';
import { ProxyView } from './ProxyView';
import { scrollByKey } from './ScrollKeys';
import { terms } from './Terms';

enum Page {
  Loading,
  Terms,
  Restate,
  Dashboard,
  Probe,
  Profiles,
  Inventory,
  Review,
  Error
}

const home = bridge.serviceLab ? Page.Probe : Page.Dashboard;

@Entry
@ComponentV2
struct Index {
  private readonly context = this.getUIContext().getHostContext() as common.UIAbilityContext;
  private readonly termsScroller: Scroller = new Scroller();
  private readonly dashboardScroller: Scroller = new Scroller();
  private readonly library: ProfileLibrary = new ProfileLibrary(this.context.filesDir);
  private readonly probeScroller: Scroller = new Scroller();
  private readonly inventoryScroller: Scroller = new Scroller();
  private readonly profileScroller: Scroller = new Scroller();
  @Local browser: ProxyBrowser = new ProxyBrowser();
  @Local page: Page = Page.Loading;
  @Local input: string = '';
  @Local matching: Match = Match.Partial;
  @Local saving: boolean = false;
  @Local prompt: ProfilePrompt = ProfilePrompt.None;

  aboutToAppear(): void {
    this.getUIContext().setKeyboardAvoidMode(KeyboardAvoidMode.RESIZE_WITH_CARET);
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
    if (this.saving || this.library.changing) {
      return true;
    }
    if (this.page === Page.Restate) {
      this.input = '';
      this.matching = Match.Partial;
      this.page = Page.Terms;
      return true;
    }
    if (this.page === Page.Profiles && this.prompt !== ProfilePrompt.None) {
      this.prompt = ProfilePrompt.None;
      return true;
    }
    if (this.page === Page.Probe) {
      const stopping = coreProbe.cancelDiagnostic();
      if (home === Page.Probe) {
        return false;
      }
      if (stopping) {
        return true;
      }
    }
    if (this.page === Page.Inventory) {
      if (this.browser.detail && this.library.draft) {
        const offset = Math.floor((this.browser.detail.id - 1) / pageSize) * pageSize;
        this.inventoryScroller.scrollEdge(Edge.Top);
        this.browser.show(this.library, InventorySection.Groups, offset);
        return true;
      }
      this.browser.close();
    }
    if (this.page === Page.Review || this.page === Page.Profiles ||
      this.page === Page.Inventory || this.page === Page.Probe) {
      this.page = home;
      return true;
    }
    return false;
  }

  @Builder
  restatement() {
    Scroll() {
      Column({ space: 18 }) {
        Text($r('app.string.disclaimerRestateTitle'))
          .fontSize(24)
          .fontWeight(FontWeight.Bold)
          .fontColor($r('app.color.primary_text'))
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
          .constraintSize({ minHeight: 112, maxHeight: 192 })
          .enabled(!this.saving)
          .onChange((value: string, preview?: PreviewText) => {
            this.input = value;
            this.matching = compareStatement(value, this.statement(), !!preview?.value);
          })
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .padding({ left: 16, right: 16, top: 20, bottom: 12 })
    }
    .align(Alignment.Top)
    .height('100%')
    .keyboardShortcut(FunctionKey.ESC, [], () => this.onBackPress())
  }

  @Builder
  actions() {
    Row({ space: 12 }) {
      if (this.page === Page.Review) {
        Button($r('app.string.back'))
          .layoutWeight(1)
          .height(48)
          .backgroundColor($r('app.color.accent'))
          .fontColor($r('app.color.on_accent'))
          .keyboardShortcut(FunctionKey.ESC, [])
          .onClick(() => this.onBackPress())
      } else {
        Button(this.page === Page.Restate ? $r('app.string.cancel') : $r('app.string.exit'))
          .buttonStyle(ButtonStyleMode.NORMAL)
          .fontColor($r('app.color.accent'))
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
    .padding({ left: 16, right: 16, top: 8, bottom: 12 })
    .constraintSize({ maxWidth: 512 })
    .width('100%')
  }

  build() {
    Column() {
      if (this.page === Page.Loading) {
        LoadingProgress().size({ width: 32, height: 32 }).color($r('app.color.accent'))
      } else if (this.page === Page.Error) {
        Scroll() {
          Column({ space: 16 }) {
            Text($r('app.string.consent_error')).fontColor($r('app.color.failure'))
            Button($r('app.string.retry')).onClick(() => this.load())
          }
          .padding(16)
        }
      } else if (this.page === Page.Dashboard) {
        Dashboard({
          scroller: this.dashboardScroller,
          library: this.library,
          profiles: () => { this.page = Page.Profiles; },
          inventory: () => {
            this.browser = new ProxyBrowser();
            this.page = Page.Inventory;
          },
          probe: () => { this.page = Page.Probe; },
          review: () => { this.page = Page.Review; }
        })
      } else if (this.page === Page.Inventory) {
        ProxyView({
          scroller: this.inventoryScroller,
          browser: this.browser,
          library: this.library,
          back: () => { this.onBackPress(); }
        })
      } else if (this.page === Page.Probe) {
        ProbeView({
          back: () => { this.onBackPress(); },
          scroller: this.probeScroller,
          bundle: this.context.applicationInfo.name, filesDir: this.context.filesDir,
          review: () => { this.page = Page.Review; },
          profiles: () => { this.page = Page.Profiles; }
        })
      } else if (this.page === Page.Profiles) {
        ProfileView({
          scroller: this.profileScroller,
          library: this.library,
          prompt: this.prompt!!,
          navigate: () => { this.onBackPress(); },
          pending: (busy: boolean) => { this.saving = busy; }
        })
      } else {
        Column() {
          Stack() {
            if (this.page === Page.Restate) {
              this.restatement()
            } else {
              terms(this.termsScroller)
            }
          }
          .layoutWeight(1)
          .width('100%')
          if (this.page === Page.Restate && this.matching === Match.Mismatch) {
            Text($r('app.string.disclaimerRestateMismatch'))
              .fontSize(15)
              .fontColor($r('app.color.failure'))
              .padding({ left: 16, right: 16, top: 4 })
          }
          this.actions()
        }
        .height('100%')
        .constraintSize({ maxWidth: 752 })
        .width('100%')
      }
    }
    .onKeyEvent((event: KeyEvent): boolean => {
      switch (this.page) {
        case Page.Dashboard:
          return scrollByKey(this.dashboardScroller, event);
        case Page.Probe:
          return scrollByKey(this.probeScroller, event);
        case Page.Inventory:
          return scrollByKey(this.inventoryScroller, event);
        case Page.Profiles:
          return scrollByKey(this.profileScroller, event);
        case Page.Terms:
        case Page.Review:
          return scrollByKey(this.termsScroller, event);
        default:
          return false;
      }
    })
    .justifyContent(FlexAlign.Center)
    .width('100%')
    .height('100%')
    .backgroundColor($r('app.color.page_background'))
  }
}
