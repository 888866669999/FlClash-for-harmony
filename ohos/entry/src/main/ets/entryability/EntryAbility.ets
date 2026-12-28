import { UIAbility } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { coreProbe } from '../diagnostic/CoreProbe';

export default class EntryAbility extends UIAbility {
  onWindowStageCreate(stage: window.WindowStage): void {
    try {
      stage.loadContent('pages/Index').catch(() => this.loadFailed());
    } catch {
      this.loadFailed();
    }
  }

  onForeground(): void {
    coreProbe.setVisible(true);
  }

  onBackground(): void {
    coreProbe.setVisible(false);
  }

  private loadFailed(): void {
    hilog.error(0, 'FlClash', 'Unable to load the main page');
  }
}
