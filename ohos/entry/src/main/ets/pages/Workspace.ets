@ComponentV2
export struct Workspace {
  @Require @Param scroller: Scroller;
  @Param topAligned: boolean = false;
  @Local short: boolean = false;
  @BuilderParam summary: () => void;
  @BuilderParam controls: () => void;

  build() {
    Scroll(this.scroller) {
      Column() {
        GridRow({
          columns: 2,
          breakpoints: { value: ['680vp', '840vp'], reference: BreakpointsReference.ComponentSize },
          gutter: { x: { xs: 0, sm: 32, md: 64 }, y: this.short ? 16 : 24 }
        }) {
          GridCol({ span: { xs: 2, sm: 1 } }) {
            Column({ space: this.short ? 10 : 16 }) {
              this.summary()
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
          }
          GridCol({ span: { xs: 2, sm: 1 } }) {
            Column({ space: 12 }) {
              this.controls()
            }
            .width('100%')
          }
        }
        .alignItems(this.topAligned ? ItemAlign.Start : ItemAlign.Center)
        .width('100%')
      }
      .width('100%')
      .constraintSize({ maxWidth: 1040 })
      .padding({ left: 20, right: 20, top: this.short ? 8 : 20, bottom: this.short ? 12 : 24 })
    }
    .width('100%')
    .height('100%')
    .align(this.topAligned ? Alignment.Top : Alignment.Center)
    .scrollBar(BarState.Auto)
    .onSizeChange((_previous: SizeOptions, size: SizeOptions) => {
      const short = Number(size.height) < 360;
      if (this.short !== short) {
        this.short = short;
      }
    })
  }
}

@Builder
export function brand() {
  Row({ space: 10 }) {
    Image($r('app.media.glyph'))
      .size({ width: 44, height: 44 })
      .objectFit(ImageFit.Contain)
      .accessibilityLevel('no')
    Column({ space: 2 }) {
      Text($r('app.string.app_name'))
        .fontSize(18)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.primary_text'))
      Text($r('app.string.probe_details'))
        .fontSize(13)
        .fontColor($r('app.color.secondary_text'))
    }
    .layoutWeight(1)
    .alignItems(HorizontalAlign.Start)
  }
  .width('100%')
  .accessibilityGroup(true)
}

@ComponentV2
export struct BackButton {
  @Event back: () => void = () => {};

  build() {
    Button({ type: ButtonType.Capsule }) {
      Row({ space: 6 }) {
        SymbolGlyph($r('sys.symbol.arrow_left')).fontSize(18).fontColor([$r('app.color.accent')])
        Text($r('app.string.back')).fontSize(16).fontColor($r('app.color.accent'))
      }
    }
    .buttonStyle(ButtonStyleMode.TEXTUAL)
    .constraintSize({ minWidth: 72, minHeight: 48 })
    .accessibilityText($r('app.string.back'))
    .keyboardShortcut(FunctionKey.ESC, [])
    .onClick(() => this.back())
  }
}

@ComponentV2
export struct Destination {
  @Require @Param label: Resource;
  @Require @Param symbol: Resource;
  @Event open: () => void = () => {};

  build() {
    Button({ type: ButtonType.Capsule }) {
      Row({ space: 12 }) {
        SymbolGlyph(this.symbol)
          .fontSize(21)
          .fontColor([$r('app.color.accent')])
          .accessibilityLevel('no')
        Text(this.label)
          .fontSize(16)
          .fontColor($r('app.color.primary_text'))
          .layoutWeight(1)
        SymbolGlyph($r('sys.symbol.chevron_right'))
          .fontSize(15)
          .fontColor([$r('app.color.secondary_text')])
          .accessibilityLevel('no')
      }
      .width('100%')
      .padding({ left: 18, right: 18, top: 12, bottom: 12 })
    }
    .width('100%')
    .constraintSize({ minHeight: 48 })
    .buttonStyle(ButtonStyleMode.TEXTUAL)
    .accessibilityText(this.label)
    .onClick(() => this.open())
  }
}
