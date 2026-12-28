import { Draft } from '../profile/ProfileStore';
import { ProfileLibrary, profileName } from './ProfileLibrary';

export function profileFailure(code: string): Resource {
  switch (code) {
    case 'name':
      return $r('app.string.profile_name_invalid');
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
    case 'full':
      return $r('app.string.profile_full');
    case 'limit':
      return $r('app.string.profile_limit');
    case 'scope':
      return $r('app.string.profile_scope');
    case 'node':
      return $r('app.string.profile_node');
    case 'group':
      return $r('app.string.profile_group');
    case 'corrupt':
      return $r('app.string.profile_corrupt');
    case 'vault':
      return $r('app.string.profile_vault');
    case 'legacy':
      return $r('app.string.profile_legacy');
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
        .maxLines(1)
        .minFontSize(16)
        .maxFontSize(27)
        .width('100%')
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

export function profileLabel(draft: Draft, id: number): Resource {
  const name = profileName(draft, id);
  return name ? $r('app.string.profile_named', id.toString(), name) :
    $r('app.string.profile_number', id.toString());
}

@ComponentV2
export struct ProfileSummary {
  @Require @Param library: ProfileLibrary;
  @Require @Param draft: Draft;
  @Param interactive: boolean = true;
  @Event onSwitch: () => void = () => {};

  private options(): SelectOption[] {
    return this.draft.ids.map((id: number): SelectOption => {
      return { value: profileLabel(this.draft, id) };
    });
  }

  private switchFrom(shown: Draft): (index: number) => void {
    return (index: number): void => {
      if (this.interactive && this.library.select(shown, index)) {
        this.onSwitch();
      }
    };
  }

  build() {
    Column({ space: 12 }) {
      if (this.draft.ids.length > 1 && !this.library.pending) {
        Select(this.options())
          .selected(this.draft.ids.indexOf(this.draft.selected))
          .value(profileLabel(this.draft, this.draft.selected))
          .optionWidth(OptionWidthMode.FIT_TRIGGER)
          .width('100%')
          .constraintSize({ minHeight: 48 })
          .font({ size: 18, weight: FontWeight.Medium })
          .fontColor($r('app.color.primary_text'))
          .enabled(this.interactive)
          .onSelect(this.switchFrom(this.draft))
      } else {
        Text(profileLabel(this.draft, this.draft.selected))
          .width('100%')
          .constraintSize({ minHeight: this.draft.ids.length > 1 ? 48 : 0 })
          .maxLines(3)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .wordBreak(WordBreak.BREAK_ALL)
          .fontSize(18)
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.primary_text'))
      }
      Text($r('app.string.profile_pending', this.draft.revision.toString()))
        .fontSize(15)
        .fontColor($r('app.color.secondary_text'))
      Row({ space: 8 }) {
        Metric({ label: $r('app.string.profile_proxies'), value: this.draft.proxies }).layoutWeight(1)
        Metric({ label: $r('app.string.profile_groups'), value: this.draft.groups }).layoutWeight(1)
        Metric({ label: $r('app.string.profile_rules'), value: this.draft.rules }).layoutWeight(1)
      }
      .width('100%')
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
  }
}
