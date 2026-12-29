const field = `      child: EditableText(
        key: editableTextKey,`;
const editableItems = `        for (final item in state.contextMenuButtonItems)
          if (item.type != ContextMenuButtonType.selectAll) item,`;
const region = `    SelectableRegionState state,
  ) {
    return TextSelectionMenu(`;

export const selectionEdits = {
  'plugins/prism_ui/lib/text_field.dart': [
    [field, `${field}
        selectAllOnFocus: platform == TargetPlatform.ohos
            ? isDesktopPlatform
            : null,`],
  ],
  'plugins/prism_ui/lib/text_selection_menu.dart': [
    ["import 'package:flutter/widgets.dart';", `import 'package:flutter/foundation.dart' show defaultTargetPlatform;
import 'package:flutter/widgets.dart';`],
    ['  static Widget editableText(BuildContext context, EditableTextState state) {',
      `  static ContextMenuButtonItem _copyItem(
    ContextMenuButtonItem item,
    VoidCallback copy,
  ) {
    if (item.type != ContextMenuButtonType.copy ||
        item.onPressed == null ||
        defaultTargetPlatform != TargetPlatform.ohos ||
        !isDesktopPlatform) {
      return item;
    }
    return item.copyWith(onPressed: copy);
  }

  static Widget editableText(BuildContext context, EditableTextState state) {
    void copy() {
      if (!state.mounted) return;
      state.copySelection(SelectionChangedCause.keyboard);
      state.hideToolbar();
    }
`],
    [editableItems, `        for (final item in state.contextMenuButtonItems)
          if (item.type != ContextMenuButtonType.selectAll)
            _copyItem(item, copy),`],
    [region, `    SelectableRegionState state,
  ) {
    void copy() {
      if (!state.mounted) return;
      // CPF registers the copy action below the region, outside the menu overlay.
      final focused = primaryFocus?.context;
      if (focused != null &&
          focused.mounted &&
          focused.findAncestorStateOfType<SelectableRegionState>() == state) {
        Actions.maybeInvoke(focused, CopySelectionTextIntent.copy);
      }
      state.hideToolbar();
    }

    return TextSelectionMenu(`],
    ['      buttonItems: state.contextMenuButtonItems,', `      buttonItems: [
        for (final item in state.contextMenuButtonItems) _copyItem(item, copy),
      ],`],
  ],
};
