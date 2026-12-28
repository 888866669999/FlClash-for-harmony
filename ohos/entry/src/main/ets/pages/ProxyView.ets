import { LengthMetrics } from '@kit.ArkUI';
import { Action, Draft } from '../profile/ProfileStore';
import { InventoryRow, InventorySection, pageSize } from '../profile/ProxyInventory';
import { ProfileLibrary } from './ProfileLibrary';
import { profileFailure, profileLabel } from './ProfileSummary';
import { ProxyBrowser } from './ProxyBrowser';
import { BackButton, Workspace } from './Workspace';

@ComponentV2
export struct ProxyView {
  @Require @Param scroller: Scroller;
  @Require @Param library: ProfileLibrary;
  @Event back: () => void = () => {};
  @Require @Param browser: ProxyBrowser;

  aboutToAppear(): void {
    this.browser.show(this.library, InventorySection.Nodes);
  }

  aboutToDisappear(): void {
    this.browser.close();
  }

  @Computed
  get draft(): Draft | undefined {
    return this.library.draft;
  }

  @Computed
  get total(): number {
    if (this.browser.detail) {
      return this.browser.detail.count;
    }
    return (this.browser.section === InventorySection.Nodes ? this.draft?.proxies : this.draft?.groups) ?? 0;
  }

  private async reload(): Promise<void> {
    await this.library.run(Action.Read);
    if (this.draft?.proxies) {
      this.browser.show(this.library, InventorySection.Nodes);
    }
  }

  private turn(delta: number): void {
    if (this.browser.loading) {
      return;
    }
    const offset = this.browser.offset + delta;
    if (offset >= 0 && offset < this.total) {
      this.scroller.scrollEdge(Edge.Top);
      this.browser.show(this.library, this.browser.section, offset, this.browser.detail);
    }
  }

  private openGroup(id: number, count: number): void {
    if (!this.browser.loading && this.browser.section === InventorySection.Groups && count > 0) {
      this.scroller.scrollEdge(Edge.Top);
      this.browser.show(this.library, InventorySection.Members, 0, { id, count });
    }
  }

  @LocalBuilder
  summary() {
    BackButton({ back: this.back })
    Text($r('app.string.inventory_title'))
      .fontSize(30)
      .fontWeight(FontWeight.Bold)
      .fontColor($r('app.color.primary_text'))
    if (this.draft?.proxies) {
      Text(profileLabel(this.draft, this.draft.selected))
        .fontSize(18)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.primary_text'))
        .wordBreak(WordBreak.BREAK_ALL)
        .maxLines(3)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
      Text($r('app.string.profile_pending', this.draft.revision.toString()))
        .fontSize(15)
        .fontColor($r('app.color.secondary_text'))
      Text(this.browser.detail ? $r('app.string.inventory_detail_hint') :
        (this.browser.section === InventorySection.Nodes ? $r('app.string.inventory_hint') :
          $r('app.string.inventory_groups_hint')))
        .fontSize(15)
        .fontColor($r('app.color.secondary_text'))
        .lineSpacing(LengthMetrics.vp(4))
    }
  }

  @LocalBuilder
  tab(section: InventorySection, label: Resource) {
    Button(label)
      .layoutWeight(1)
      .constraintSize({ minHeight: 48 })
      .buttonStyle(this.browser.section === section ? ButtonStyleMode.EMPHASIZED : ButtonStyleMode.TEXTUAL)
      .backgroundColor(this.browser.section === section ? $r('app.color.accent') : Color.Transparent)
      .fontColor(this.browser.section === section ? $r('app.color.on_accent') : $r('app.color.accent'))
      .accessibilitySelected(this.browser.section === section)
      .onClick(() => {
        if (this.browser.section !== section) {
          this.browser.show(this.library, section);
        }
      })
  }

  @LocalBuilder
  pager() {
    Row({ space: 4 }) {
      Button($r('app.string.inventory_prev'))
        .layoutWeight(1)
        .constraintSize({ minHeight: 48 })
        .buttonStyle(ButtonStyleMode.NORMAL)
        .fontColor($r('app.color.accent'))
        .enabled(this.browser.offset > 0)
        .onClick(() => this.turn(-pageSize))
      Text(this.browser.rows.length === 1 ?
        $r('app.string.inventory_single', (this.browser.offset + 1).toString(), this.total.toString()) :
        $r('app.string.inventory_range', (this.browser.offset + 1).toString(),
          (this.browser.offset + this.browser.rows.length).toString(), this.total.toString()))
        .fontColor($r('app.color.secondary_text'))
        .fontSize(14)
        .constraintSize({ maxWidth: '42%' })
        .textAlign(TextAlign.Center)
      Button($r('app.string.inventory_next'))
        .layoutWeight(1)
        .constraintSize({ minHeight: 48 })
        .buttonStyle(ButtonStyleMode.NORMAL)
        .fontColor($r('app.color.accent'))
        .enabled(this.browser.offset + pageSize < this.total)
        .onClick(() => this.turn(pageSize))
    }
    .width('100%')
  }

  @LocalBuilder
  entry(item: InventoryRow, position: number) {
    Row({ space: 10 }) {
      Text(`#${position}`)
        .fontSize(14)
        .fontColor($r('app.color.secondary_text'))
        .constraintSize({ minWidth: 36 })
      if (item.source === 'missing') {
        Text($r('app.string.inventory_missing')).fontSize(16).fontColor($r('app.color.secondary_text'))
      } else {
        if (item.source) {
          Text(item.source === 'builtin' ? $r('app.string.inventory_builtin') :
            (item.source === 'node' ? $r('app.string.inventory_node_id', item.id?.toString()) :
              $r('app.string.inventory_group_id', item.id?.toString())))
            .fontSize(15)
            .fontColor($r('app.color.secondary_text'))
            .constraintSize({ maxWidth: '42%' })
        }
        Text(item.kind === 'other' ? $r('app.string.inventory_other') : item.kind)
          .fontSize(17)
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.primary_text'))
          .layoutWeight(1)
        if (this.browser.section === InventorySection.Groups) {
          Text($r('app.string.inventory_members', item.members < 0 ? '—' : item.members.toString()))
            .fontSize(15)
            .fontColor(item.members > 0 ? $r('app.color.accent') : $r('app.color.secondary_text'))
            .constraintSize({ maxWidth: '38%' })
          if (item.members > 0) {
            SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(16).fontColor([$r('app.color.accent')])
          } else {
            Blank().width(16)
          }
        }
      }
    }
    .width('100%')
    .constraintSize({ minHeight: 48 })
    .padding({ left: 8, right: 8, top: 6, bottom: 6 })
    .accessibilityGroup(true)
  }

  @LocalBuilder
  entries() {
    Column() {
      ForEach(this.browser.rows, (item: InventoryRow, index: number) => {
        if (item.members > 0) {
          Button({ type: ButtonType.Capsule }) {
            this.entry(item, this.browser.offset + index + 1)
          }
          .width('100%')
          .padding(0)
          .constraintSize({ minHeight: 48 })
          .buttonStyle(ButtonStyleMode.TEXTUAL)
          .onClick(() => this.openGroup(this.browser.offset + index + 1, item.members))
        } else {
          this.entry(item, this.browser.offset + index + 1)
        }
      }, (item: InventoryRow, index: number) =>
        `${this.browser.section}:${this.browser.offset + index}:${item.source}:${item.id}:${item.kind}:${item.members}`)
    }
    .width('100%')
  }

  @LocalBuilder
  controls() {
    if (this.library.error) {
      Text(profileFailure(this.library.error)).fontSize(16).fontColor($r('app.color.failure'))
      Button($r('app.string.retry'))
        .constraintSize({ minHeight: 48 })
        .width('100%')
        .backgroundColor($r('app.color.accent'))
        .fontColor($r('app.color.on_accent'))
        .onClick(() => this.reload())
    } else if (this.draft?.proxies) {
      if (this.browser.detail) {
        Text($r('app.string.inventory_detail', this.browser.detail.id.toString()))
          .fontSize(20)
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.primary_text'))
          .width('100%')
      } else {
        Row({ space: 8 }) {
          this.tab(InventorySection.Nodes, $r('app.string.inventory_nodes', this.draft.proxies.toString()))
          this.tab(InventorySection.Groups, $r('app.string.inventory_groups', this.draft.groups.toString()))
        }
        .width('100%')
      }
      if (this.browser.loading) {
        LoadingProgress().size({ width: 32, height: 32 }).color($r('app.color.accent'))
      } else if (!this.total) {
        Text($r('app.string.inventory_empty')).fontSize(16).fontColor($r('app.color.secondary_text'))
      } else {
        this.entries()
        if (this.total > pageSize) {
          this.pager()
        }
      }
    } else if (this.library.pending) {
      LoadingProgress().size({ width: 32, height: 32 }).color($r('app.color.accent'))
    } else {
      Text($r('app.string.profile_empty')).fontSize(16).fontColor($r('app.color.secondary_text'))
    }
  }

  build() {
    Workspace({ scroller: this.scroller, topAligned: true, summary: this.summary, controls: this.controls })
  }
}
