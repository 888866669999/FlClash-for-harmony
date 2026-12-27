@Builder
function section(index: number, title: Resource, content: Resource) {
  Column({ space: 8 }) {
    Row({ space: 10 }) {
      Text(index.toString())
        .fontColor($r('app.color.accent'))
        .fontWeight(FontWeight.Bold)
        .fontSize(17)
      Text(title)
        .layoutWeight(1)
        .fontColor($r('app.color.primary_text'))
        .fontSize(17)
        .fontWeight(FontWeight.Bold)
    }
    .accessibilityGroup(true)
    Text(content)
      .fontColor($r('app.color.secondary_text'))
      .fontSize(16)
      .lineHeight(25)
      .copyOption(CopyOptions.InApp)
    if (index === 1) {
      Text($r('app.string.disclaimerNoServiceStatement'))
        .fontColor($r('app.color.primary_text'))
        .fontSize(16)
        .lineHeight(25)
        .copyOption(CopyOptions.InApp)
    }
  }
  .alignItems(HorizontalAlign.Start)
  .width('100%')
}

@Builder
export function terms(scroller: Scroller) {
  Scroll(scroller) {
    Column({ space: 24 }) {
      Text($r('app.string.disclaimer'))
        .fontSize(24)
        .fontWeight(FontWeight.Bold)
        .fontColor($r('app.color.primary_text'))
      Text($r('app.string.disclaimerDesc'))
        .fontSize(16)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.primary_text'))
        .lineHeight(25)
      section(1, $r('app.string.disclaimerSoftwareTitle'), $r('app.string.disclaimerSoftwareContent'))
      section(2, $r('app.string.disclaimerUsageTitle'), $r('app.string.disclaimerUsageContent'))
      section(3, $r('app.string.disclaimerResponsibilityTitle'), $r('app.string.disclaimerResponsibilityContent'))
      section(4, $r('app.string.disclaimerThirdPartyTitle'), $r('app.string.disclaimerThirdPartyContent'))
      section(5, $r('app.string.disclaimerWarrantyTitle'), $r('app.string.disclaimerWarrantyContent'))
      section(6, $r('app.string.disclaimerLiabilityTitle'), $r('app.string.disclaimerLiabilityContent'))
      section(7, $r('app.string.disclaimerPrivacyTitle'), $r('app.string.disclaimerPrivacyContent'))
      section(8, $r('app.string.disclaimerLicenseTitle'), $r('app.string.disclaimerLicenseContent'))
      section(9, $r('app.string.disclaimerChangesTitle'), $r('app.string.disclaimerChangesContent'))
      section(10, $r('app.string.disclaimerAcceptTitle'), $r('app.string.disclaimerAcceptContent'))
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 20, bottom: 24 })
    .alignItems(HorizontalAlign.Start)
  }
  .scrollBar(BarState.Auto)
  .align(Alignment.Top)
  .height('100%')
}
