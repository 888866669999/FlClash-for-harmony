import { common } from '@kit.AbilityKit';
import { LengthMetrics } from '@kit.ArkUI';
import { exportProfile } from '../profile/ProfileExport';
import { pickProfile } from '../profile/ProfileImport';
import { Action, Draft, maxNameLength, maxProfiles, renameInput, validName } from '../profile/ProfileStore';
import { ProfileLibrary, profileName } from './ProfileLibrary';
import { profileFailure, ProfileSummary } from './ProfileSummary';
import { BackButton, Workspace } from './Workspace';

export enum ProfilePrompt {
  None,
  Delete,
  Rename,
  Export
}

enum ExportResult {
  None,
  Saved,
  Failed
}

@ComponentV2
struct NameEditor {
  @Require @Param profileId: number;
  @Require @Param initial: string;
  @Event save: (input: ArrayBuffer) => void = () => {};
  @Event cancel: () => void = () => {};
  @Local text: string = '';
  @Local editing: boolean = false;
  @Local composing: boolean = false;

  aboutToAppear(): void {
    this.text = this.initial;
  }

  private submit(text: string): boolean {
    if (this.composing || !validName(text)) {
      this.editing = true;
      return false;
    }
    this.save(renameInput(this.profileId, text));
    return true;
  }

  build() {
    Column({ space: 12 }) {
      Text($r('app.string.profile_name_label', this.profileId.toString()))
        .fontSize(18)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.primary_text'))
      TextInput({ text: this.text })
        .id('profile-name')
        .fontSize(18)
        .height(48)
        .width('100%')
        .accessibilityText($r('app.string.profile_name_label', this.profileId.toString()))
        .enableAutoFill(false)
        .enablePreviewText(true)
        .enterKeyType(EnterKeyType.Done)
        .onChange((text: string, preview?: PreviewText) => {
          this.text = text;
          this.editing = true;
          this.composing = !!preview?.value;
        })
        .onSubmit((_key: EnterKeyType, event: SubmitEvent) => {
          if (!this.submit(event.text)) {
            event.keepEditableState();
          }
        })
        .onAppear(() => this.getUIContext().getFocusController().requestFocus('profile-name'))
      if (this.editing && !this.composing && !validName(this.text)) {
        Text(this.text.trim().length > maxNameLength ? $r('app.string.profile_name_long') :
          $r('app.string.profile_name_invalid'))
          .fontSize(15)
          .fontColor($r('app.color.failure'))
      } else {
        Text($r('app.string.profile_name_hint'))
          .fontSize(15)
          .fontColor($r('app.color.secondary_text'))
      }
      Row({ space: 12 }) {
        Button($r('app.string.cancel'))
          .layoutWeight(1)
          .height(48)
          .buttonStyle(ButtonStyleMode.NORMAL)
          .fontColor($r('app.color.accent'))
          .onClick(() => this.cancel())
        Button($r('app.string.save'))
          .layoutWeight(1)
          .height(48)
          .backgroundColor($r('app.color.accent'))
          .fontColor($r('app.color.on_accent'))
          .enabled(!this.composing && validName(this.text))
          .onClick(() => { this.submit(this.text); })
      }
      .width('100%')
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }
}

@ComponentV2
export struct ProfileView {
  @Require @Param scroller: Scroller;
  private readonly context = this.getUIContext().getHostContext() as common.UIAbilityContext;
  @Require @Param library: ProfileLibrary;
  @Require @Param prompt: ProfilePrompt;
  @Event $prompt: (prompt: ProfilePrompt) => void = () => {};
  @Event navigate: () => void = () => {};
  @Event pending: (busy: boolean) => void = () => {};
  @Local picking: boolean = false;
  @Local exportResult: ExportResult = ExportResult.None;
  @Local added: boolean = false;
  @Local unchanged: boolean = false;
  @Local previewed: boolean = false;
  private visible: boolean = false;

  aboutToAppear(): void {
    this.visible = true;
    this.library.load();
  }

  aboutToDisappear(): void {
    this.visible = false;
  }

  @Computed
  get draft(): Draft | undefined {
    return this.library.draft;
  }

  @Computed
  get busy(): boolean {
    return this.picking || this.library.pending;
  }

  private resetStatus(): void {
    this.added = false;
    this.unchanged = false;
    this.previewed = false;
    this.exportResult = ExportResult.None;
  }

  private async run(action: Action, input?: ArrayBuffer): Promise<void> {
    if (!this.visible || this.busy || (action !== Action.Read && !this.draft)) {
      return;
    }
    this.$prompt(ProfilePrompt.None);
    const expected = this.draft?.revision ?? 0;
    if (action === Action.Import || action === Action.Add) {
      this.picking = true;
      try {
        input = await pickProfile(this.context);
      } catch (reason) {
        if (this.visible) {
          this.resetStatus();
          this.library.fail(reason as Error);
        }
        return;
      } finally {
        if (this.visible) {
          this.picking = false;
        }
      }
      if (!this.visible || !input) {
        return;
      }
    }
    this.resetStatus();
    await this.library.run(action, input);
    if (this.visible && !this.library.error) {
      this.previewed = action === Action.Preview;
      this.added = action === Action.Add;
      this.unchanged = action === Action.Import && this.draft?.revision === expected;
    }
  }

  private async saveCopy(): Promise<void> {
    if (this.busy || !this.draft?.proxies || this.prompt !== ProfilePrompt.Export) {
      return;
    }
    this.picking = true;
    this.exportResult = ExportResult.None;
    this.$prompt(ProfilePrompt.None);
    try {
      const saved = await exportProfile(this.context, this.draft.revision,
        () => this.visible, () => this.pending(true), profileName(this.draft, this.draft.selected));
      if (this.visible && saved) {
        this.exportResult = ExportResult.Saved;
      }
    } catch (reason) {
      if (this.visible) {
        if ((reason as Error)?.message === 'export') {
          this.exportResult = ExportResult.Failed;
        } else {
          this.resetStatus();
          this.library.fail(reason as Error);
        }
      }
    } finally {
      if (this.visible) {
        this.picking = false;
        this.pending(false);
      }
    }
  }

  @LocalBuilder
  summary() {
    BackButton({ back: this.navigate }).enabled(!this.picking && !this.library.changing)
    Row({ space: 8 }) {
      Text($r('app.string.profile_title'))
        .layoutWeight(1)
        .fontSize(30)
        .fontWeight(FontWeight.Bold)
        .fontColor($r('app.color.primary_text'))
      if (this.draft?.proxies && this.prompt === ProfilePrompt.None) {
        Button($r('app.string.rename'))
          .constraintSize({ minHeight: 48 })
          .buttonStyle(ButtonStyleMode.TEXTUAL)
          .fontColor($r('app.color.accent'))
          .enabled(!this.busy)
          .onClick(() => { this.$prompt(ProfilePrompt.Rename); })
      }
    }
    .width('100%')
    if (this.draft && this.prompt === ProfilePrompt.Rename) {
      NameEditor({
        profileId: this.draft.selected,
        initial: profileName(this.draft, this.draft.selected),
        cancel: () => { this.$prompt(ProfilePrompt.None); },
        save: (input: ArrayBuffer) => {
          if (this.prompt === ProfilePrompt.Rename) {
            this.run(Action.Rename, input);
          }
        }
      })
    } else if (this.draft && this.draft.proxies) {
      ProfileSummary({
        library: this.library,
        draft: this.draft,
        interactive: !this.busy && this.prompt === ProfilePrompt.None,
        onSwitch: () => this.resetStatus()
      })
      if (this.prompt === ProfilePrompt.None) {
        if (this.added) {
          Text($r('app.string.profile_added', this.draft.revision.toString()))
            .fontSize(15)
            .fontColor($r('app.color.success'))
        }
        if (this.draft.ids.length < maxProfiles) {
          Button($r('app.string.profile_add'))
            .width('100%')
            .constraintSize({ minHeight: 48 })
            .buttonStyle(ButtonStyleMode.NORMAL)
            .fontColor($r('app.color.accent'))
            .enabled(!this.busy)
            .onClick(() => this.run(Action.Add))
        } else {
          Text($r('app.string.profile_full'))
            .fontSize(15)
            .fontColor($r('app.color.secondary_text'))
        }
      }
    } else if (this.draft) {
      Text($r('app.string.profile_empty'))
        .fontSize(18)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.primary_text'))
    }
  }

  @LocalBuilder
  controls() {
    if (this.prompt === ProfilePrompt.Rename) {
      Text($r('app.string.profile_name_private'))
        .fontSize(16)
        .lineSpacing(LengthMetrics.vp(5))
        .fontColor($r('app.color.secondary_text'))
        .width('100%')
    } else {
      this.actions()
    }
  }

  @LocalBuilder
  actions() {
    if (this.exportResult !== ExportResult.None && this.prompt === ProfilePrompt.None) {
      Text(this.exportResult === ExportResult.Saved ? $r('app.string.profile_export_done') :
        $r('app.string.profile_export_error'))
        .fontSize(16)
        .lineSpacing(LengthMetrics.vp(5))
        .fontColor(this.exportResult === ExportResult.Saved ? $r('app.color.success') : $r('app.color.failure'))
        .width('100%')
    }
    if (this.library.error) {
      Text(profileFailure(this.library.error))
        .fontSize(16)
        .lineSpacing(LengthMetrics.vp(5))
        .fontColor($r('app.color.failure'))
        .width('100%')
    } else if (this.draft?.proxies) {
      Text(this.previewed ? $r('app.string.profile_preview_result') : $r('app.string.profile_preview_hint'))
        .fontSize(16)
        .lineSpacing(LengthMetrics.vp(5))
        .fontColor(this.previewed ? $r('app.color.success') : $r('app.color.secondary_text'))
        .width('100%')
    } else if (this.draft) {
      Text($r('app.string.profile_hint'))
        .fontSize(16)
        .lineSpacing(LengthMetrics.vp(5))
        .fontColor($r('app.color.secondary_text'))
        .width('100%')
    }
    if (this.unchanged) {
      Text($r('app.string.profile_unchanged')).fontSize(15).fontColor($r('app.color.secondary_text'))
    }
    if (this.busy) {
      LoadingProgress().size({ width: 32, height: 32 }).color($r('app.color.accent'))
    } else if (this.draft && this.prompt !== ProfilePrompt.None) {
      Text(this.prompt === ProfilePrompt.Export ?
        $r('app.string.profile_export_confirm', this.draft.selected.toString()) :
        $r('app.string.profile_confirm', this.draft.selected.toString()))
        .fontSize(16)
        .fontColor($r('app.color.primary_text'))
        .width('100%')
      if (this.prompt === ProfilePrompt.Export && profileName(this.draft, this.draft.selected)) {
        Text($r('app.string.profile_export_named'))
          .fontSize(15)
          .fontColor($r('app.color.secondary_text'))
          .width('100%')
      }
      Button($r('app.string.cancel'))
        .fontColor($r('app.color.accent'))
        .buttonStyle(ButtonStyleMode.NORMAL)
        .width('100%')
        .height(48)
        .onClick(() => { this.$prompt(ProfilePrompt.None); })
      Button(this.prompt === ProfilePrompt.Export ? $r('app.string.profile_save_as') : $r('app.string.profile_delete'))
        .backgroundColor(this.prompt === ProfilePrompt.Export ? $r('app.color.accent') : $r('app.color.failure'))
        .fontColor($r('app.color.on_accent'))
        .width('100%')
        .constraintSize({ minHeight: 48 })
        .onClick(() => {
          if (this.prompt === ProfilePrompt.Export) {
            this.saveCopy();
          } else if (this.prompt === ProfilePrompt.Delete) {
            this.run(Action.Delete);
          }
        })
    } else if (this.draft) {
      Button(this.draft.proxies ? $r('app.string.profile_preview') : $r('app.string.profile_import'))
        .width('100%')
        .constraintSize({ minHeight: 48 })
        .backgroundColor($r('app.color.accent'))
        .fontColor($r('app.color.on_accent'))
        .onClick(() => this.run(this.draft?.proxies ? Action.Preview : Action.Import))
      if (this.draft.proxies) {
        Text($r('app.string.profile_retention'))
          .fontSize(15)
          .lineSpacing(LengthMetrics.vp(4))
          .fontColor($r('app.color.secondary_text'))
          .width('100%')
        Button($r('app.string.profile_replace'))
          .width('100%')
          .constraintSize({ minHeight: 48 })
          .buttonStyle(ButtonStyleMode.NORMAL)
          .fontColor($r('app.color.accent'))
          .onClick(() => this.run(Action.Import))
      }
      if (this.draft.previous) {
        Button($r('app.string.profile_restore'))
          .width('100%')
          .height(48)
          .buttonStyle(ButtonStyleMode.NORMAL)
          .fontColor($r('app.color.accent'))
          .onClick(() => this.run(Action.Restore))
      }
      if (this.draft.proxies) {
        Button($r('app.string.profile_export'))
          .width('100%')
          .constraintSize({ minHeight: 48 })
          .buttonStyle(ButtonStyleMode.NORMAL)
          .fontColor($r('app.color.accent'))
          .onClick(() => { this.$prompt(ProfilePrompt.Export); })
        Button($r('app.string.profile_delete'))
          .constraintSize({ minHeight: 48 })
          .buttonStyle(ButtonStyleMode.TEXTUAL)
          .fontColor($r('app.color.failure'))
          .onClick(() => { this.$prompt(ProfilePrompt.Delete); })
      }
    } else {
      Button($r('app.string.retry')).width('100%').height(48).onClick(() => this.run(Action.Read))
    }
  }

  build() {
    Workspace({ scroller: this.scroller, summary: this.summary, controls: this.controls })
  }
}
