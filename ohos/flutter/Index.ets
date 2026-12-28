import { FlutterPage } from '@ohos/flutter_ohos';

@Entry({ useSharedStorage: true })
@Component
struct Index {
  @LocalStorageLink('viewId') viewId: string = '';

  build() {
    Column() {
      FlutterPage({ viewId: this.viewId })
    }
  }

  onBackPress(): boolean {
    this.getUIContext().getHostContext()?.eventHub.emit('EVENT_BACK_PRESS');
    return true;
  }
}
