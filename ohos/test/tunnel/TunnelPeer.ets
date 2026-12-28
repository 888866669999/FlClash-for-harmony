import { ChildProcess, ChildProcessArgs } from '@kit.AbilityKit';
import { process } from '@kit.ArkTS';
import { hilog } from '@kit.PerformanceAnalysisKit';
import peer from 'libflclash_peer.so';

export default class TunnelPeer extends ChildProcess {
  onStart(args?: ChildProcessArgs): void {
    try {
      peer.serve(args?.entryParams ?? '');
      hilog.info(0, 'TunnelLab', 'peer.closed');
    } catch {
      hilog.error(0, 'TunnelLab', 'peer.failed');
    } finally {
      new process.ProcessManager().exit(0);
    }
  }
}
