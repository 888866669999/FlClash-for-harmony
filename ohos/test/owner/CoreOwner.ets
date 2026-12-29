import { ChildProcess, ChildProcessArgs } from '@kit.AbilityKit';
import { process } from '@kit.ArkTS';
import { hilog } from '@kit.PerformanceAnalysisKit';

function exit(ok: boolean): void {
  if (ok) {
    hilog.info(0, 'OwnerLab', 'owner.closed');
  } else {
    hilog.error(0, 'OwnerLab', 'owner.failed');
  }
  new process.ProcessManager().exit(ok ? 0 : 1);
}

export default class CoreOwner extends ChildProcess {
  onStart(args?: ChildProcessArgs): void {
    setTimeout(() => exit(false), 90000);
    this.open(args?.entryParams ?? '').catch(() => exit(false));
  }

  private async open(params: string): Promise<void> {
    const owner = await import('./LoopbackOwner');
    owner.serve(params, exit);
  }
}
