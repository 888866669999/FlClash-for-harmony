import { common } from '@kit.AbilityKit';
import { pickProfile } from '../profile/ProfileImport';
import { Action, Draft, profile } from '../profile/ProfileStore';

function failure(code: string): Resource {
  switch (code) {
    case 'size':
      return $r('app.string.profile_size');
    case 'encoding':
      return $r('app.string.profile_encoding');
    case 'syntax':
      return $r('app.string.profile_syntax');
    case 'unsupported':
      return $r('app.string.profile_unsupported');
    case 'duplicate':
      return $r('app.string.profile_duplicate');
    case 'limit':
      return $r('app.string.profile_limit');
    case 'corrupt':
      return $r('app.string.profile_corrupt');
    case 'file':
      return $r('app.string.profile_file');
    case 'stale':
      return $r('app.string.profile_stale');
    default:
      return $r('app.string.profile_storage');
  }
}

@ComponentV2
struct Metric {
  @Require @Param label: Resource;
  @Require @Param value: number;

  build() {
    Column({ space: 4 }) {
      Text(this.value.toString())
        .fontSize(27)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.primary_text'))
      Text(this.label)
        .fontSize(14)
        .fontColor($r('app.color.secondary_text'))
    }
    .alignItems(HorizontalAlign.Start)
    .accessibilityGroup(true)
  }
}

@ComponentV2
export struct ProfileView {
  private readonly context = this.getUIContext().getHostContext() as common.UIAbilityContext;
  @Require @Param standalone: boolean;
  @Event navigate: () => void = () => {};
  @Event pending: (busy: boolean) => void = () => {};
  @Local draft?: Draft;
  @Local busy: boolean = false;
  @Local confirmDelete: boolean = false;
  @Local error: string = '';
  @Local unchanged: boolean = false;
  private visible: boolean = false;

  aboutToAppear(): void {
    this.visible = true;
    this.run(Action.Read);
  }

  aboutToDisappear(): void {
    this.visible = false;
  }

  private async run(action: Action): Promise<void> {
    if (this.busy || (action !== Action.Read && !this.draft)) {
      return;
    }
    this.busy = true;
    this.error = '';
    this.unchanged = false;
    this.confirmDelete = false;
    const expected = this.draft?.revision ?? 0;
    try {
      let input: ArrayBuffer | undefined;
      if (action === Action.Import) {
        input = await pickProfile(this.context);
        if (!this.visible || !input) {
          return;
        }
      }
      this.pending(true);
      const result = await profile(this.context.filesDir, action, expected, input);
      if (this.visible) {
        this.draft = result;
        this.unchanged = action === Action.Import && result.revision === expected;
      }
    } catch (reason) {
      if (this.visible) {
        this.error = (reason as Error)?.message ?? 'storage';
        if (this.error === 'stale' || this.error === 'storage' || this.error === 'corrupt') {
          this.draft = undefined;
        }
      }
    } finally {
      if (this.visible) {
        this.busy = false;
        this.pending(false);
      }
    }
  }

  @Builder
  actions() {
    if (this.confirmDelete) {
      Text($r('app.string.profile_confirm'))
        .fontSize(16)
        .fontColor($r('app.color.primary_text'))
      Row({ space: 12 }) {
        Button($r('app.string.cancel'))
          .buttonStyle(ButtonStyleMode.NORMAL)
          .layoutWeight(1)
          .height(48)
          .onClick(() => { this.confirmDelete = false; })
        Button($r('app.string.profile_delete'))
          .backgroundColor($r('app.color.failure'))
          .fontColor($r('app.color.on_accent'))
          .layoutWeight(1)
          .height(48)
          .onClick(() => this.run(Action.Delete))
      }
    } else if (this.draft) {
      Button(this.draft.proxies ? $r('app.string.profile_replace') : $r('app.string.profile_import'))
        .width('100%')
        .height(48)
        .backgroundColor($r('app.color.accent'))
        .fontColor($r('app.color.on_accent'))
        .onClick(() => this.run(Action.Import))
      if (this.draft.previous) {
        Button($r('app.string.profile_restore'))
          .width('100%')
          .height(48)
          .buttonStyle(ButtonStyleMode.NORMAL)
          .fontColor($r('app.color.accent'))
          .onClick(() => this.run(Action.Restore))
      }
      if (this.draft.proxies) {
        Button($r('app.string.profile_delete'))
          .buttonStyle(ButtonStyleMode.TEXTUAL)
          .fontColor($r('app.color.failure'))
          .onClick(() => { this.confirmDelete = true; })
      }
    } else {
      Button($r('app.string.retry')).width('100%').height(48).onClick(() => this.run(Action.Read))
    }
  }

  build() {
    Scroll() {
      Column({ space: 20 }) {
        Row({ space: 12 }) {
          if (this.standalone) {
            Image($r('app.media.glyph'))
              .size({ width: 40, height: 40 })
              .objectFit(ImageFit.Contain)
              .accessibilityLevel('no')
            Text($r('app.string.app_name'))
              .fontSize(18)
              .fontWeight(FontWeight.Medium)
              .fontColor($r('app.color.primary_text'))
              .layoutWeight(1)
          }
          Button(this.standalone ? $r('app.string.disclaimer') : $r('app.string.back'))
            .buttonStyle(ButtonStyleMode.TEXTUAL)
            .fontColor($r('app.color.accent'))
            .enabled(!this.busy)
            .onClick(() => this.navigate())
        }
        .width('100%')
        Text($r('app.string.profile_title'))
          .fontSize(28)
          .fontWeight(FontWeight.Bold)
          .fontColor($r('app.color.primary_text'))
        Text(this.standalone ? $r('app.string.profile_emulator') : $r('app.string.profile_hint'))
          .fontSize(16)
          .lineHeight(25)
          .fontColor($r('app.color.secondary_text'))
        if (this.draft && this.draft.proxies) {
          Text($r('app.string.profile_pending', this.draft.revision.toString()))
            .fontSize(18)
            .fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.primary_text'))
          Row({ space: 8 }) {
            Metric({ label: $r('app.string.profile_proxies'), value: this.draft.proxies }).layoutWeight(1)
            Metric({ label: $r('app.string.profile_groups'), value: this.draft.groups }).layoutWeight(1)
            Metric({ label: $r('app.string.profile_rules'), value: this.draft.rules }).layoutWeight(1)
          }
          .width('100%')
          Text($r('app.string.profile_retention'))
            .fontSize(15)
            .lineHeight(23)
            .fontColor($r('app.color.secondary_text'))
        } else if (this.draft) {
          Text($r('app.string.profile_empty'))
            .fontSize(18)
            .fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.primary_text'))
        }
        if (this.error) {
          Text(failure(this.error)).fontSize(15).lineHeight(23).fontColor($r('app.color.failure'))
        } else if (this.unchanged) {
          Text($r('app.string.profile_unchanged')).fontSize(15).fontColor($r('app.color.secondary_text'))
        }
        if (this.busy) {
          LoadingProgress().size({ width: 32, height: 32 }).color($r('app.color.accent'))
        } else {
          Column({ space: 12 }) {
            this.actions()
          }
          .width('100%')
        }
      }
      .alignItems(HorizontalAlign.Start)
      .width('100%')
      .padding({ top: 24, bottom: 32 })
    }
    .height('100%')
    .align(Alignment.Top)
  }
}
