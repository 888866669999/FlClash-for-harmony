import assert from 'node:assert/strict';
import test from 'node:test';
import { compile } from './ets.mjs';

const KeyCode = {
  KEYCODE_PAGE_UP: 2068,
  KEYCODE_PAGE_DOWN: 2069,
  KEYCODE_MOVE_HOME: 2081,
  KEYCODE_MOVE_END: 2082,
};
globalThis.KeyType = { Down: 0, Up: 1 };
globalThis.Edge = { Top: 'top', Bottom: 'bottom' };
test.after(() => {
  delete globalThis.KeyType;
  delete globalThis.Edge;
});

const keys = {};
compile('pages/ScrollKeys')(keys, () => ({ KeyCode }));

function keyboard() {
  const calls = [];
  const scroller = {
    scrollEdge: edge => calls.push(edge),
    scrollPage: options => calls.push(options),
  };
  const press = (keyCode, extra = {}) => keys.scrollByKey(scroller, { type: KeyType.Down, keyCode, ...extra });
  return { calls, press };
}

test('each unmodified navigation key scrolls the active view exactly once', () => {
  const { calls, press } = keyboard();
  assert.equal(press(KeyCode.KEYCODE_PAGE_UP), true);
  assert.equal(press(KeyCode.KEYCODE_PAGE_DOWN), true);
  assert.equal(press(KeyCode.KEYCODE_MOVE_HOME), true);
  assert.equal(press(KeyCode.KEYCODE_MOVE_END), true);
  assert.deepEqual(calls, [{ next: false, animation: true }, { next: true, animation: true }, Edge.Top, Edge.Bottom]);
});

test('key releases, shortcuts and focus, activation or escape keys remain available to ArkUI', () => {
  const { calls, press } = keyboard();
  for (const code of Object.values(KeyCode)) {
    assert.equal(press(code, { type: KeyType.Up }), false);
    assert.equal(press(code, { metaKey: true }), false);
    for (const modifier of ['Ctrl', 'Alt', 'Shift']) {
      assert.equal(press(code, { getModifierKeyState: names => names.includes(modifier) }), false);
    }
  }
  for (const code of [2049, 2054, 2070]) {
    assert.equal(press(code), false);
  }
  assert.deepEqual(calls, []);
});
