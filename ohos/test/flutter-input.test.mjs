import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { projectHarmonyInput } from '../flutter/input-projection.mjs';
import { adapt, edits } from '../flutter/project.mjs';

const source = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const application = 'lib/application.dart';
const ordinary = { ordinary: true };
const project = path => adapt(path, source(path), ordinary);
const withInput = dart => projectHarmonyInput(dart, ordinary);

// Replay the edit table before the post-pass, even once adapt itself invokes it.
function beforeInput() {
  let dart = source(application);
  for (const [before, after, count = 1] of edits[application]) {
    const parts = dart.split(before);
    assert.equal(parts.length, count + 1, before);
    dart = parts.join(typeof after === 'function' ? after(true) : after);
  }
  return dart;
}

function section(text, start, end) {
  const first = text.indexOf(start);
  const last = text.indexOf(end, first + start.length);
  assert.ok(first >= 0 && last > first, start);
  return text.slice(first, last);
}

const base = beforeInput();
const projected = withInput(base);
const widget = section(projected, 'class HarmonyInputShortcuts', 'Widget buildManagerStack({');
const stack = text => section(text, '  if (system.isOhos) {', '  final platformApp = isDesktop');

test('the ordinary application gets one window-local wrapper; lab sources pass through', () => {
  const lab = adapt(application, source(application));
  assert.equal(projectHarmonyInput(lab), lab);
  assert.equal(projectHarmonyInput(base, { ordinary: false }), base);
  assert.doesNotMatch(lab, /HarmonyInputShortcuts|harmonyDesktopProvider/);
  const app = project(application);
  assert.equal(app, projected);
  assert.match(projected, /import 'package:fl_clash\/common\/ohos_window.dart' show harmonyDesktopProvider;/);
  assert.match(projected, /import 'package:fl_clash\/models\/common.dart' show CloseWindowIntent, EscapeBackIntent;/);
  assert.match(stack(projected), /ConnectivityManager\(\s*connectivityStream: harmonyNetworkChanges\(\),\s*readSsid: \(\) async => null,\s*onConnectivityChanged: onConnectivityChanged,\s*child: HarmonyInputShortcuts\(child: child\),/);
  assert.equal(stack(projected).replace('HarmonyInputShortcuts(child: child)', 'child'), stack(base));
  assert.equal(projected.slice(projected.indexOf('  final platformApp = isDesktop')), base.slice(base.indexOf('  final platformApp = isDesktop')));
  assert.doesNotMatch(stack(projected) + widget, /HotKeyManager|registerHotKeys|setHotKeys|addEarlyKeyEventHandler|HardwareKeyboard/);
});

test('live desktop mode gates both maps without conditionally mounting the navigator', () => {
  assert.match(widget, /final desktop = ref\.watch\(harmonyDesktopProvider\);\s*return Shortcuts\(\s*shortcuts: desktop\s*\? const \{[^}]+\}\s*: const \{\},\s*child: Actions\(\s*actions: desktop\s*\? \{[^}]+\}\s*: const \{\},\s*child: child,/);
  assert.doesNotMatch(widget, /isDesktop|MediaQuery|defaultTargetPlatform|Platform\.|harmonyDesktop\.value/);
  const window = source('ohos/flutter/ohos_window.dart');
  assert.match(window, /harmonyDesktopProvider = Provider<bool>[^]*ref\.invalidateSelf\(\);[^]*harmonyDesktop\.addListener\(changed\);[^]*return harmonyDesktop\.value;/);
});

test('only unmodified Escape and Ctrl+W bind, with no repeat, using the upstream actions', () => {
  const bindings = section(widget, '? const {', ': const {}').replace(/\s/g, '');
  assert.equal(bindings, '?const{' +
    'SingleActivator(LogicalKeyboardKey.keyW,control:true,includeRepeats:false,):CloseWindowIntent(),' +
    'SingleActivator(LogicalKeyboardKey.escape,includeRepeats:false,):EscapeBackIntent(),}');
  const hotkeys = source('lib/manager/hotkey_manager.dart');
  const callbacks = section(hotkeys, 'CloseWindowIntent: CallbackAction', 'DoNothingIntent: CallbackAction');
  const actions = section(widget, 'CloseWindowIntent: CallbackAction', '}');
  assert.equal(actions.replace(/\s/g, ''), callbacks.replace(/\s/g, ''));
  assert.match(widget, /handleClose\(false\)/);
  assert.doesNotMatch(widget, /DismissIntent|DoNothingIntent|\.pop\(|handleExit|MethodChannel|selectAll|copy/i);
});

test('editor suggestions, snippet, menu, composition and find retain priority over app Escape', () => {
  const keyboard = project('plugins/code_forge/lib/code_forge/code_area/editor_state_keyboard.dart');
  const editor = project('lib/pages/editor.dart');
  assert.equal(editor, source('lib/pages/editor.dart'));
  assert.match(keyboard, /if \(_controller\.isComposingActive\) return KeyEventResult\.ignored;/);
  assert.match(keyboard, /if \(_handleSuggestionKey\(key\)\) return KeyEventResult\.handled;/);
  assert.match(keyboard, /case LogicalKeyboardKey\.escape:\s*_controller\.suggestionsNotifier\.value = null;/);
  assert.match(keyboard, /case LogicalKeyboardKey\.escape:\s*if \(_controller\.suggestions == null && !controller\.isSnippetActive\) \{\s*return false;\s*\}\s*controller\.endSnippet\(\);/);
  assert.match(editor, /SingleActivator\(LogicalKeyboardKey\.escape\): _CloseFindIntent\(\),[^]*_CloseFindIntent: _dismiss, DismissIntent: _dismiss/);
  assert.match(editor, /bool isEnabled\(Intent intent\) =>\s*!_page\._isOnTop \|\|\s*_page\._isComposing \|\|\s*\(_page\._editor\?\.isSearching \?\? false\);/);
  assert.match(editor, /bool consumesKey\(Intent intent\) => !_page\._isOnTop \|\| !_page\._isComposing;/);
  assert.match(editor, /if \(!_page\._isOnTop\) \{\s*_page\._popAbove\(\);\s*\} else if \(!_page\._isComposing\) \{\s*_page\._editor\?\.closeSearch\(\);/);
});

test('the original held Escape guard and dirty editor confirmation are still on the back path', () => {
  const main = project('lib/main.dart');
  assert.match(main, /runApp\(guardedRoot\(buildAppRoot\(container\)\)\);/);
  assert.match(main, /Widget guardedRoot\(Widget app\) => HeldEscapeGuard\(child: app\);/);
  assert.match(project('lib/manager/held_escape_guard.dart'), /event is KeyRepeatEvent && event.logicalKey == LogicalKeyboardKey.escape\s*\? KeyEventResult.handled\s*: KeyEventResult.ignored/);
  const editor = project('lib/pages/editor.dart');
  assert.match(editor, /return PopGuard\(\s*onPop: \(_\) => _finish\(back: true\),/);
  assert.match(editor, /if \(!_isDirty\) \{\s*if \(back\) _close\(\);[^]*if \(back\) \{[^]*widget\.confirmSave \?\? dialogs\.showSaveChanges/);
});

test('handleClose(false) sends background on OHOS and returns before desktop or mobile fallback', () => {
  const system = project('lib/providers/actions/system.dart');
  const close = section(system, 'Future<void> handleClose(', 'Future<void> updateVisible()');
  assert.match(project('lib/providers/action.dart'), /import 'package:fl_clash\/common\/ohos_window.dart';/);
  assert.match(close, /minimizeOnExit \|\| !exit\) \{\s*if \(system\.isDesktop \|\| system\.isOhos\) \{\s*await _savePreferencesSafely\(\);\s*\}\s*if \(system\.isOhos\) \{\s*await harmonyWindow.background\(\);\s*return;\s*\}\s*await app\?\.moveTaskToBack\(\);/);
  assert.equal(close.match(/harmonyWindow\.background/g)?.length, 1);
});

const sdk = process.env.HARMONY_CLI_HOME || process.env.DEVECO_SDK_HOME;
test('one background request minimizes once and reports window failures without exiting', {
  skip: sdk ? false : 'requires the Harmony SDK TypeScript loader',
}, async () => {
  const { compile } = await import('./ets.mjs');
  const load = compile(new URL('../flutter/EntryAbility.ets', import.meta.url));
  for (const failure of [null, 'lookup', 'minimize', 'replaced']) {
    const calls = [];
    const window = { getLastWindow() { calls.push('child'); } };
    const main = {
      isInFreeWindowMode: () => true,
      on() {},
      async minimize() {
        calls.push('minimize');
        if (failure === 'minimize') throw new Error('minimize failed');
      },
    };
    const entry = {};
    load(entry, id => ({
      '@kit.ArkUI': { window },
      '@kit.BasicServicesKit': { deviceInfo: { deviceType: '2in1', DeviceTypes: { TYPE_2IN1: '2in1' } } },
      '@ohos/flutter_ohos': { FlutterAbility: class { onWindowStageCreate() {} } },
    })[id]);
    const app = new entry.default();
    app.context = { terminateSelf: async () => calls.push('exit') };
    app.onWindowStageCreate({ getMainWindowSync() {
      calls.push('lookup');
      if (calls.length === 1) return main;
      if (failure === 'lookup') throw new Error('missing window');
      return failure === 'replaced' ? { ...main } : main;
    } });
    app.onMethodCall({ method: 'background' }, {
      success: value => calls.push(['ok', value]),
      error: code => calls.push(['error', code]),
      notImplemented: () => calls.push('unsupported'),
    });
    await new Promise(resolve => setImmediate(resolve));
    const expected = ['lookup', 'lookup'];
    if (!failure || failure === 'minimize') expected.push('minimize');
    expected.push(failure ? ['error', 'background'] : ['ok', null]);
    assert.deepEqual(calls, expected);
  }
});

test('missing, duplicate and already projected application anchors fail closed', () => {
  for (const anchor of [
    "import 'package:fl_clash/common/ohos_network.dart';",
    'Widget buildManagerStack({',
    '  if (system.isOhos) {\n    return AppEnvManager(',
    '          onConnectivityChanged: onConnectivityChanged,\n          child: child,',
    '  final platformApp = isDesktop',
  ]) {
    assert.throws(() => withInput(base.replace(anchor, '')), /lib\/application\.dart: expected one .* anchor, found 0/);
    assert.throws(() => withInput(base.replace(anchor, anchor + anchor)), /lib\/application\.dart: expected one .* anchor, found 2/);
  }
  assert.throws(() => withInput(source(application)), /OHOS manager/);
  assert.throws(() => withInput(projected), /already applied/);
});
