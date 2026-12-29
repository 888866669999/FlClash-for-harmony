import { systemDateTime } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import bridge, { LocalControl, ObservationPort } from 'libflclash_bridge.so';
import { ControlProtocol } from '../service/ControlProtocol';
import { Lease, TunnelCoordinator } from '../service/TunnelCoordinator';
import { Phase } from '../service/TunnelSnapshot';

function now(): number {
  return systemDateTime.getUptime(systemDateTime.TimeType.STARTUP);
}

export interface Observer {
  attach(port: ObservationPort): void;
  close(): void;
}

export class LocalService {
  private readonly coordinator: TunnelCoordinator;
  private readonly protocol: ControlProtocol;
  private readonly socket: LocalControl;
  private readonly done: () => void;
  private readonly observe?: (id: string) => void;
  private timer: number = -1;
  private deadline: number = 0;
  private closing?: Promise<boolean>;
  private lastPhase?: Phase;
  private lastChecks: number = -1;

  constructor(directory: string, instance: string, ticket: string, done: () => void,
    run: (lease: Lease) => Promise<void>, selectable: boolean = true, observer?: Observer) {
    this.done = done;
    if (observer) {
      this.observe = (id: string): void => observer.attach(this.socket.replyObservation(id));
    }
    this.coordinator = new TunnelCoordinator(instance, (lease: Lease): Promise<void> => {
      if (!this.socket.markPending()) {
        lease.uncertain();
        return Promise.reject(new Error('Cannot mark service ownership'));
      }
      if (observer) {
        lease.onStop(() => observer.close());
      }
      return run(lease);
    }, now, selectable);
    this.protocol = new ControlProtocol(this.coordinator, ticket);
    this.deadline = now() + 10000;
    this.socket = bridge.listenControl(directory);
    this.timer = setTimeout(() => this.poll(), 50);
  }

  private poll(): void {
    if (this.closing) {
      return;
    }
    try {
      if (this.deadline && now() >= this.deadline) {
        this.done();
        return;
      }
      const frame = this.socket.read();
      if (frame) {
        const reply = this.protocol.handle(frame, this.observe);
        if (reply) {
          this.socket.reply(reply);
        }
      }
      const state = this.coordinator.snapshot();
      const changed = state.phase !== this.lastPhase;
      if (changed || state.checks !== this.lastChecks) {
        this.lastPhase = state.phase;
        this.lastChecks = state.checks;
        hilog.info(0, 'CoreProbe', 'service.%{public}s checks=%{public}d', state.phase, state.checks);
      }
      if (state.generation && changed) {
        this.deadline = state.phase === Phase.Idle || state.phase === Phase.Unknown ? now() + 4000 : 0;
      }
    } catch {
      this.done();
      return;
    }
    this.timer = setTimeout(() => this.poll(), 50);
  }

  close(): Promise<boolean> {
    if (!this.closing) {
      clearTimeout(this.timer);
      let finish: (ok: boolean) => void;
      this.closing = new Promise<boolean>((resolve) => {
        finish = resolve;
      });
      this.release().catch(() => {
        hilog.warn(0, 'CoreProbe', 'service.close_failed');
        return false;
      }).then(finish!);
    }
    return this.closing;
  }

  private async release(): Promise<boolean> {
    try {
      await this.coordinator.shutdown();
      const state = this.coordinator.snapshot();
      if (!this.coordinator.settled || state.phase !== Phase.Idle || state.generation !== 1) {
        return false;
      }
      if (!this.socket.confirmCleanup(JSON.stringify(state))) {
        hilog.warn(0, 'CoreProbe', 'service.lock_pending');
        return false;
      }
      return true;
    } finally {
      this.socket.close();
    }
  }
}
