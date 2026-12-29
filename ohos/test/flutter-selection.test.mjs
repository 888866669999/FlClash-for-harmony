import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { selectionEdits } from '../flutter/selection-projection.mjs';

const field = 'plugins/prism_ui/lib/text_field.dart';
const menu = 'plugins/prism_ui/lib/text_selection_menu.dart';
const source = file => readFileSync(new URL('../../' + file, import.meta.url), 'utf8').replaceAll('\r\n', '\n');

function replacement(file, part) {
  const matches = selectionEdits[file].filter(([anchor]) => anchor.includes(part));
  assert.equal(matches.length, 1, part);
  return matches[0][1].replace(/\s+/g, ' ').trim();
}

test('selection edits target only the two Prism controls and unique, independent anchors', () => {
  assert.deepEqual(Object.keys(selectionEdits).sort(), [field, menu]);
  for (const [file, edits] of Object.entries(selectionEdits)) {
    const original = source(file);
    assert.equal(new Set(edits.map(([anchor]) => anchor)).size, edits.length);
    for (const [anchor, after, count = 1] of edits) {
      assert.equal(count, 1);
      assert.equal(original.split(anchor).length - 1, count, file + ': ' + anchor);
      assert.equal(typeof after, 'string');
      assert.notEqual(after, anchor);
      for (const [other] of edits) {
        if (other === anchor) continue;
        assert.ok(!after.includes(other) && !anchor.includes(other), 'overlapping edit: ' + other);
      }
    }
  }
});

test('only OHOS overrides the EditableText focus option, leaving selection to CPF', () => {
  const original = source(field);
  assert.match(original, /final platform = defaultTargetPlatform;/);
  assert.doesNotMatch(original, /selectAllOnFocus:/);
  assert.equal(selectionEdits[field].length, 1);
  const [[anchor, after]] = selectionEdits[field];
  assert.match(anchor, /child: EditableText\(\s+key: editableTextKey,/);
  assert.ok(after.startsWith(anchor));
  assert.equal(after.slice(anchor.length).trim().replace(/\s+/g, ' '),
    'selectAllOnFocus: platform == TargetPlatform.ohos ? isDesktopPlatform : null,');
});

test('only an enabled OHOS desktop copy item gets a new callback', () => {
  assert.match(replacement(menu, 'widgets.dart'), /foundation\.dart' show defaultTargetPlatform;/);
  const helper = replacement(menu, 'static Widget editableText').split('static Widget editableText')[0];
  assert.ok(helper.includes('if (item.type != ContextMenuButtonType.copy || item.onPressed == null || ' +
    'defaultTargetPlatform != TargetPlatform.ohos || !isDesktopPlatform) { return item; } ' +
    'return item.copyWith(onPressed: copy);'));
  const additions = selectionEdits[menu].map(([, after]) => after).join('\n');
  assert.doesNotMatch(additions, /Clipboard\.|\bContextMenuButtonItem\(|clearSelection\(|\.selection\s*=/);
});

test('editable and read-only fields keep the Prism select-all filter and use keyboard copy', () => {
  const items = replacement(menu, 'if (item.type != ContextMenuButtonType.selectAll)');
  assert.equal(items, 'for (final item in state.contextMenuButtonItems) ' +
    'if (item.type != ContextMenuButtonType.selectAll) _copyItem(item, copy),');
  const editable = replacement(menu, 'static Widget editableText');
  assert.ok(editable.includes('void copy() { if (!state.mounted) return; ' +
    'state.copySelection(SelectionChangedCause.keyboard); state.hideToolbar(); }'));
  assert.match(source('plugins/prism_ui/lib/selectable_text.dart'),
    /class SelectableText[^]*contextMenuBuilder = TextSelectionMenu\.editableText/);
});

test('region copy uses the focused descendant of the menu owner, never the deprecated delegate', () => {
  const items = replacement(menu, 'buttonItems: state.contextMenuButtonItems');
  assert.ok(items.includes('for (final item in state.contextMenuButtonItems) _copyItem(item, copy),'));
  const region = replacement(menu, 'SelectableRegionState state');
  assert.ok(region.includes('if (!state.mounted) return;'));
  assert.ok(region.includes('final focused = primaryFocus?.context; ' +
    'if (focused != null && focused.mounted && focused.findAncestorStateOfType<SelectableRegionState>() == state) { ' +
    'Actions.maybeInvoke(focused, CopySelectionTextIntent.copy); } state.hideToolbar();'));
  assert.doesNotMatch(region, /\.copySelection\(|Actions\.\w+\(state\.context/);
});
