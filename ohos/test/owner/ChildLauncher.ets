import { childProcessManager } from '@kit.AbilityKit';
import './CoreOwner';

const CHILD = 'entry/ets/entryability/CoreOwner.ets';

export class OwnerLauncher {
  async launch(_bundle: string, directory: string, instance: string, ticket: string): Promise<void> {
    if (!childProcessManager.isArkChildProcessSupported()) {
      throw new Error('Owner child unsupported');
    }
    await childProcessManager.startArkChildProcess(CHILD, { entryParams: directory + '|' + instance + '|' + ticket });
  }

  dispose(): void {}
}
