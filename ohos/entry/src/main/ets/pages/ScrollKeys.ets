import { KeyCode } from '@kit.InputKit';

export function scrollByKey(scroller: Scroller, event: KeyEvent): boolean {
  if (event.type !== KeyType.Down || event.metaKey || event.getModifierKeyState?.(['Ctrl']) ||
    event.getModifierKeyState?.(['Alt']) || event.getModifierKeyState?.(['Shift'])) {
    return false;
  }
  switch (event.keyCode) {
    case KeyCode.KEYCODE_PAGE_UP:
    case KeyCode.KEYCODE_PAGE_DOWN:
      scroller.scrollPage({ next: event.keyCode === KeyCode.KEYCODE_PAGE_DOWN, animation: true });
      return true;
    case KeyCode.KEYCODE_MOVE_HOME:
    case KeyCode.KEYCODE_MOVE_END:
      scroller.scrollEdge(event.keyCode === KeyCode.KEYCODE_MOVE_HOME ? Edge.Top : Edge.Bottom);
      return true;
    default:
      return false;
  }
}
