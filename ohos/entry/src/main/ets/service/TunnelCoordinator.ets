import {
  Fault, LOCAL_REVISION, Phase, SelectionMode, TrafficSample, TrafficTotals, TunnelSnapshot, validDelay, validTraffic
} from './TunnelSnapshot';

type Check = (alternate: boolean) => Promise<number>;
type Sampler = () => Promise<TrafficTotals>;

export interface Lease {
  active: () => boolean;
  cancelled: () => boolean;
  attaching: () => void;
  onStop: (cancel: () => void) => void;
  hold: (firstDelay: number, check: Check, sample?: Sampler) => Promise<void>;
  releasing: () => void;
  uncertain: () => void;
  failed: () => void;
}

export class TunnelCoordinator {
  private readonly instance: string;
  private readonly run: (lease: Lease) => Promise<void>;
  private readonly now: () => number;
  private readonly selectable: boolean;
  private generation: number = 0;
  private seq: number = 0;
  private phase: Phase = Phase.Idle;
  private fault: Fault = Fault.None;
  private checks: number = 0;
  private delayMs: number = 0;
  private sample?: Sampler;
  private sampling: boolean = false;
  private traffic?: TrafficSample;
  private mode: SelectionMode = SelectionMode.Auto;
  private alternate: boolean = false;
  private target?: boolean;
  private immediate: boolean = false;
  private busy: boolean = false;
  private shutdownTask?: Promise<void>;
  private finishShutdown?: () => void;
  private wanted: boolean = false;
  private timer: number = -1;
  private wake?: () => void;
  private cancellations: Array<() => void> = [];
  private deadline: number = 0;

  constructor(instance: string, run: (lease: Lease) => Promise<void>, now: () => number,
    selectable: boolean = true) {
    this.instance = instance;
    this.run = run;
    this.now = now;
    this.selectable = selectable;
  }

  get settled(): boolean {
    return !this.busy;
  }

  snapshot(): TunnelSnapshot {
    const state: TunnelSnapshot = {
      instance: this.instance, generation: this.generation, seq: this.seq, phase: this.phase,
      revision: LOCAL_REVISION, scope: 'app-local', errorCode: this.fault, checks: this.checks,
      mode: this.mode, alternate: this.alternate, delayMs: this.delayMs,
      checking: this.phase === Phase.Running && (this.immediate || this.target !== undefined)
    };
    if (this.traffic) {
      state.traffic = { at: this.traffic.at, upload: this.traffic.upload, download: this.traffic.download };
    }
    return state;
  }

  requestTraffic(): void {
    const generation = this.generation;
    if (!this.sample || !this.live(generation) || this.sampling) {
      return;
    }
    const at = this.now();
    if (!this.traffic || at - this.traffic.at >= 1000) {
      this.sampling = true;
      this.readTraffic(this.sample, generation, at);
    }
  }

  private async readTraffic(sample: Sampler, generation: number, at: number): Promise<void> {
    try {
      const reading: Promise<TrafficTotals> = sample();
      const totals = await reading;
      if (!this.live(generation)) {
        return;
      }
      const next: TrafficSample = { at, upload: totals.upload, download: totals.download };
      if (!validTraffic(next, this.traffic)) {
        throw new Error('Invalid traffic counters');
      }
      this.traffic = next;
      this.seq++;
    } catch {
      if (this.live(generation)) {
        this.release(Fault.Check);
      }
    } finally {
      if (generation === this.generation) {
        this.sampling = false;
      }
    }
  }

  start(): void {
    if (this.shutdownTask || this.phase === Phase.Unknown || this.wanted) {
      return;
    }
    this.wanted = true;
    if (this.phase === Phase.Idle) {
      this.begin();
    }
  }

  choose(mode: SelectionMode): boolean {
    if (!this.selectable || this.phase !== Phase.Running || !this.live(this.generation) ||
      (mode !== SelectionMode.Auto && mode !== SelectionMode.Primary && mode !== SelectionMode.Alternate)) {
      return false;
    }
    if (this.mode !== mode) {
      this.mode = mode;
      this.immediate = mode !== SelectionMode.Auto && this.target !== (mode === SelectionMode.Alternate);
      this.seq++;
      this.wake?.();
    }
    return true;
  }

  stop(): void {
    this.wanted = false;
    if (this.active(this.generation)) {
      this.release(Fault.None);
    }
  }

  shutdown(): Promise<void> {
    if (!this.shutdownTask) {
      this.shutdownTask = new Promise<void>((resolve) => {
        this.finishShutdown = resolve;
      });
      this.stop();
      if (this.settled || this.phase === Phase.Unknown) {
        this.finishShutdown?.();
      }
    }
    return this.shutdownTask;
  }

  private active(generation: number): boolean {
    return generation === this.generation && (this.phase === Phase.Preparing || this.phase === Phase.Attaching ||
      this.phase === Phase.Running);
  }

  private move(phase: Phase): void {
    this.phase = phase;
    if (phase !== Phase.Running) {
      this.delayMs = 0;
      this.sample = undefined;
      this.traffic = undefined;
      this.sampling = false;
    }
    this.seq++;
  }

  private begin(): void {
    const generation = ++this.generation;
    this.fault = Fault.None;
    this.checks = 0;
    this.alternate = false;
    this.mode = SelectionMode.Auto;
    this.immediate = false;
    this.target = undefined;
    this.move(Phase.Preparing);
    this.limit(15000, Fault.Timeout);
    const lease: Lease = {
      active: (): boolean => this.live(generation),
      cancelled: (): boolean => generation === this.generation && this.phase === Phase.Stopping &&
        this.fault === Fault.None,
      attaching: (): void => {
        if (this.live(generation) && this.phase === Phase.Preparing) {
          this.move(Phase.Attaching);
        }
      },
      onStop: (cancel: () => void): void => {
        if (!this.live(generation)) {
          cancel();
        } else {
          this.cancellations.push(cancel);
        }
      },
      hold: (firstDelay: number, check: Check, sample?: Sampler): Promise<void> =>
        this.hold(generation, firstDelay, check, sample),
      releasing: (): void => {
        if (this.active(generation)) {
          this.release(this.phase === Phase.Running ? Fault.Check : Fault.Startup);
        }
      },
      uncertain: (): void => this.unknown(generation),
      failed: (): void => {
        if (this.active(generation)) {
          this.release(Fault.Check);
        }
      }
    };
    this.busy = true;
    this.execute(lease, generation);
  }

  private async execute(lease: Lease, generation: number): Promise<void> {
    try {
      await this.run(lease);
    } catch {
      // The lease records the stage and cleanup result, not the core's exception text.
    }
    this.busy = false;
    lease.releasing();
    if (generation === this.generation && this.phase === Phase.Stopping) {
      clearTimeout(this.timer);
      this.move(Phase.Idle);
      if (this.wanted) {
        this.begin();
      }
    }
    this.finishShutdown?.();
  }

  private limit(duration: number, fault: Fault): void {
    clearTimeout(this.timer);
    const generation = this.generation;
    const phase = this.phase;
    this.deadline = this.now() + duration;
    this.timer = setTimeout(() => {
      if (this.active(generation) && (phase === Phase.Running) === (this.phase === Phase.Running)) {
        this.release(fault);
      }
    }, duration);
  }

  private live(generation: number): boolean {
    if (this.active(generation) && this.now() >= this.deadline) {
      this.release(this.phase === Phase.Running ? Fault.None : Fault.Timeout);
    }
    return this.active(generation);
  }

  private release(fault: Fault): void {
    const generation = this.generation;
    this.wanted = false;
    this.fault = fault;
    this.move(Phase.Stopping);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.unknown(generation), 5000);
    this.interrupt();
  }

  private interrupt(): void {
    const callbacks = this.cancellations;
    this.cancellations = [];
    this.wake?.();
    for (const cancel of callbacks) {
      try {
        cancel();
      } catch {
        this.unknown(this.generation);
      }
    }
  }

  private unknown(generation: number): void {
    if (generation !== this.generation || this.phase === Phase.Idle || this.phase === Phase.Unknown) {
      return;
    }
    clearTimeout(this.timer);
    this.wanted = false;
    this.fault = Fault.Cleanup;
    this.move(Phase.Unknown);
    this.interrupt();
    this.finishShutdown?.();
  }

  private async waitForCheck(): Promise<boolean> {
    const elapsed = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(true), 5000);
      this.wake = (): void => {
        clearTimeout(timer);
        resolve(false);
      };
    });
    this.wake = undefined;
    return elapsed;
  }

  private async hold(generation: number, firstDelay: number, check: Check, sample?: Sampler): Promise<void> {
    if (!this.live(generation) || this.phase !== Phase.Attaching || !validDelay(firstDelay)) {
      throw new Error('Stale tunnel');
    }
    this.delayMs = firstDelay;
    this.checks = 1;
    this.sample = sample;
    this.move(Phase.Running);
    this.limit(60000, Fault.None);
    while (this.live(generation)) {
      if (!this.immediate && !(await this.waitForCheck())) {
        continue;
      }
      if (!this.live(generation)) {
        return;
      }
      this.immediate = false;
      const target = this.selectable && (this.mode === SelectionMode.Auto ? !this.alternate :
        this.mode === SelectionMode.Alternate);
      this.target = target;
      this.seq++;
      const pending: Promise<number> = check(target);
      const delay = await pending;
      if (this.live(generation)) {
        if (!validDelay(delay)) {
          throw new Error('Invalid delay receipt');
        }
        this.delayMs = delay;
        this.target = undefined;
        this.alternate = target;
        this.checks++;
        this.seq++;
      }
    }
  }
}
