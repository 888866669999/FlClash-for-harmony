import { systemDateTime } from '@kit.BasicServicesKit';
import { vpnExtension } from '@kit.NetworkKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import bridge, { LocalControl } from 'libflclash_bridge.so';
import { ControlProtocol } from '../service/ControlProtocol';
import { Lease, TunnelCoordinator } from '../service/TunnelCoordinator';
import { Phase } from '../service/TunnelSnapshot';
import { EngineCheck } from './EngineCheck';
import { SystemTunnel } from './SystemTunnel';

function now(): number {
  return systemDateTime.getUptime(systemDateTime.TimeType.STARTUP);
}

export class LocalService {
  private readonly coordinator: TunnelCoordinator;
  private readonly protocol: ControlProtocol;
  private readonly socket: LocalControl;
  private readonly done: () => void;
  private timer: number = -1;
  private deadline: number = 0;
  private closed: boolean = false;
  private lastPhase?: Phase;
  private lastChecks: number = -1;

  constructor(context: vpnExtension.VpnExtensionContext, instance: string, ticket: string, done: () => void) {
    this.done = done;
    this.coordinator = new TunnelCoordinator(instance, (lease: Lease): Promise<void> => {
      if (!this.socket.markPending()) {
        lease.uncertain();
        return Promise.reject(new Error('Cannot mark service ownership'));
      }
      const tunnel = new SystemTunnel(context, lease.active);
      return new EngineCheck(lease.active, lease).run(context.filesDir, tunnel);
    }, now);
    this.protocol = new ControlProtocol(this.coordinator, ticket);
    this.deadline = now() + 10000;
    this.socket = bridge.listenControl(context.filesDir);
    this.timer = setTimeout(() => this.poll(), 50);
  }

  private poll(): void {
    if (this.closed) {
      return;
    }
    try {
      if (this.deadline && now() >= this.deadline && this.coordinator.settled) {
        this.done();
        return;
      }
      const frame = this.socket.read();
      if (frame) {
        this.socket.reply(this.protocol.handle(frame));
      }
      const state = this.coordinator.snapshot();
      if (state.phase !== this.lastPhase || state.checks !== this.lastChecks) {
        this.lastPhase = state.phase;
        this.lastChecks = state.checks;
        hilog.info(0, 'CoreProbe', 'service.%{public}s checks=%{public}d', state.phase, state.checks);
      }
      if (state.generation && !this.coordinator.settled) {
        this.deadline = 0;
      } else if ((state.phase === Phase.Idle || state.phase === Phase.Unknown) && state.generation && !this.deadline) {
        this.deadline = now() + 4000;
      }
    } catch {
      this.coordinator.stop();
      if (this.coordinator.settled) {
        this.done();
        return;
      }
    }
    this.timer = setTimeout(() => this.poll(), 50);
  }

  close(): void {
    if (!this.closed) {
      this.closed = true;
      clearTimeout(this.timer);
      this.coordinator.stop();
      try {
        const state = this.coordinator.snapshot();
        if (this.coordinator.settled && state.phase === Phase.Idle && state.generation === 1 &&
          !this.socket.confirmCleanup(JSON.stringify(state))) {
          hilog.warn(0, 'CoreProbe', 'service.lock_pending');
        }
      } finally {
        this.socket.close();
      }
    }
  }
}
