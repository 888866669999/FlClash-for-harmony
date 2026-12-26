import { UIAbility } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { hilog } from '@kit.PerformanceAnalysisKit';

export default class EntryAbility extends UIAbility {
  onWindowStageCreate(stage: window.WindowStage): void {
    try {
      stage.loadContent('pages/Index').catch(() => this.loadFailed());
    } catch {
      this.loadFailed();
    }
  }

  private loadFailed(): void {
    hilog.error(0, 'FlClash', 'Unable to load the main page');
  }
}
