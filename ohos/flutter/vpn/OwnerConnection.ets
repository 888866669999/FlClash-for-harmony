import { util } from '@kit.ArkTS';
import { Fault, Phase, TunnelSnapshot } from '../service/TunnelSnapshot';
import { OwnerLauncher } from './OwnerLauncher';
import { OwnerLink } from './OwnerLink';

const START_TIMEOUT_MS = 10000;
const RETRY_MS = 100;

export class OwnerConnection {
  private readonly directory: string;
  private readonly bundle: string;
  private readonly launcher: OwnerLauncher = new OwnerLauncher();
  private closed: boolean = false;
  private claimed: boolean = false;
  private revision: number = 0;
  private opening?: number;
  private baseline?: TunnelSnapshot;
  private link?: OwnerLink;
  private retiring?: OwnerLink;
  private cleaning?: Promise<TunnelSnapshot>;

  constructor(directory: string, bundle: string) {
    this.directory = directory;
    this.bundle = bundle;
  }

  private begin(): number {
    if (this.closed || this.opening !== undefined || this.link || this.retiring) {
      throw new Error('Owner connection unavailable');
    }
    this.opening = ++this.revision;
    return this.revision;
  }

  private check(revision: number): void {
    if (this.opening !== revision) throw new Error('Stale owner request');
  }

  private finish(revision: number): void {
    if (this.opening === revision) this.opening = undefined;
  }

  async inspect(): Promise<string> {
    if (this.claimed) throw new Error('Owner already claimed');
    const revision = this.begin();
    this.baseline = undefined;
    try {
      const probe = await OwnerLink.inspect(this.directory);
      this.check(revision);
      this.baseline = probe.snapshot;
      return probe.status;
    } finally {
      this.finish(revision);
    }
  }

  async start(): Promise<TunnelSnapshot> {
    if (this.claimed) throw new Error('Owner already claimed');
    const revision = this.begin();
    this.claimed = true;
    this.baseline = undefined;
    let candidate: OwnerLink | undefined;
    try {
      await OwnerLink.requireAbsent(this.directory);
      this.check(revision);
      const instance = util.generateRandomUUID(false);
      const ticket = util.generateRandomUUID(false);
      if (!instance || !ticket || instance === ticket) throw new Error('Owner start unavailable');
      await this.launcher.launch(this.bundle, this.directory, instance, ticket);
      this.check(revision);
      candidate = new OwnerLink(this.directory, instance, ticket);
      const deadline = Date.now() + START_TIMEOUT_MS;
      while (Date.now() < deadline) {
        this.check(revision);
        const idle = await candidate.attach();
        this.check(revision);
        if (!idle) {
          await new Promise<void>((resolve) => { setTimeout(() => resolve(), RETRY_MS); });
          continue;
        }
        if (idle.generation !== 0 || idle.phase !== Phase.Idle) throw new Error('Unexpected owner state');
        this.baseline = idle;
        const state = await candidate.start();
        this.check(revision);
        if (state.generation !== 1 || state.errorCode !== Fault.None ||
          (state.phase !== Phase.Preparing && state.phase !== Phase.Attaching && state.phase !== Phase.Running)) {
          throw new Error('Owner start unconfirmed');
        }
        this.link = candidate;
        return state;
      }
      throw new Error('Owner start timeout');
    } finally {
      if (candidate !== this.link) candidate?.dispose();
      this.finish(revision);
    }
  }

  async attach(recover: boolean = false): Promise<TunnelSnapshot> {
    if (recover === this.claimed) throw new Error('Owner attach unavailable');
    const revision = this.begin();
    this.claimed = true;
    const baseline = this.baseline;
    let candidate: OwnerLink | undefined;
    try {
      if (!baseline) throw new Error('Missing owner identity');
      candidate = new OwnerLink(this.directory, baseline.instance);
      const state = await candidate.attach(baseline);
      this.check(revision);
      if (!state || state.generation !== 1 || state.phase !== Phase.Running || state.checks < 1 ||
        state.errorCode !== Fault.None) {
        throw new Error('Owner not running');
      }
      this.link = candidate;
      return state;
    } finally {
      if (candidate !== this.link) candidate?.dispose();
      this.finish(revision);
    }
  }

  private active(): OwnerLink {
    if (!this.link) throw new Error('Owner not attached');
    return this.link;
  }

  async snapshot(): Promise<TunnelSnapshot> {
    const link = this.active();
    const state = await link.refresh();
    if (!state || this.link !== link) throw new Error('Owner unavailable');
    return state;
  }

  observe(): Promise<void> {
    return this.active().observe();
  }

  endObservation(): void {
    this.link?.endObservation();
  }

  send(frame: string): void {
    this.active().send(frame);
  }

  receive(): Promise<Uint8Array> {
    return this.active().receive();
  }

  async stop(): Promise<TunnelSnapshot> {
    const link = this.active();
    this.link = undefined;
    this.baseline = undefined;
    this.retiring = link;
    return link.stop();
  }

  async cleanup(): Promise<TunnelSnapshot> {
    const link = this.retiring;
    if (!link) throw new Error('Owner cleanup unavailable');
    const pending = this.cleaning ?? link.waitForCleanup();
    this.cleaning = pending;
    try {
      const state = await pending;
      if (this.closed) throw new Error('Owner detached');
      return state;
    } finally {
      if (this.cleaning === pending) this.cleaning = undefined;
    }
  }

  disconnect(): boolean {
    this.opening = undefined;
    this.launcher.dispose();
    if (!this.claimed) this.baseline = undefined;
    const link = this.link;
    if (!link) return false;
    this.link = undefined;
    this.baseline = link.state();
    link.dispose();
    return this.baseline.phase === Phase.Running;
  }

  dispose(): void {
    this.closed = true;
    this.disconnect();
    this.baseline = undefined;
    this.retiring?.dispose();
    this.retiring = undefined;
  }
}
