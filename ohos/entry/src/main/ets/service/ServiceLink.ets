import { util } from '@kit.ArkTS';
import bridge from 'libflclash_bridge.so';
import { cleanupResult, Operation, request, response } from './ControlProtocol';
import { Phase, SelectionMode, TunnelSnapshot } from './TunnelSnapshot';

export enum LinkState {
  Watching,
  Stopping,
  Lost,
  Closed
}

export class ServiceLink {
  private readonly directory: string;
  private readonly changed: (status: LinkState, snapshot?: TunnelSnapshot) => void;
  private readonly expected: string;
  private ticket: string;
  private snapshot?: TunnelSnapshot;
  private timer: number = -1;
  private busy: boolean = false;
  private subscribed: boolean = true;
  private choice?: SelectionMode;
  private stopping: boolean = false;
  private sent: boolean = false;
  private failures: number = 0;
  private closed: boolean = false;

  constructor(directory: string, changed: (status: LinkState, snapshot?: TunnelSnapshot) => void,
    expected: string = '', ticket: string = '') {
    this.directory = directory;
    this.changed = changed;
    this.expected = expected;
    this.ticket = ticket;
  }

  observe(enabled: boolean): void {
    this.subscribed = enabled;
    if (enabled) {
      this.refresh();
    } else if (this.choice === undefined && (!this.stopping || this.sent)) {
      clearTimeout(this.timer);
    }
  }

  choose(mode: SelectionMode): void {
    if (!this.subscribed || this.closed || this.stopping || this.failures || this.snapshot?.phase !== Phase.Running ||
      (mode !== SelectionMode.Auto && mode !== SelectionMode.Primary && mode !== SelectionMode.Alternate)) {
      return;
    }
    if (!this.busy && this.choice === undefined && this.snapshot.mode === mode) {
      return;
    }
    this.choice = mode;
    this.refresh();
  }

  stop(): void {
    if (this.closed) {
      return;
    }
    if (!this.snapshot && !this.expected) {
      this.refresh();
      return;
    }
    this.choice = undefined;
    this.stopping = true;
    this.ticket = '';
    this.changed(LinkState.Stopping, this.snapshot);
    this.refresh();
  }

  private async exchange(op: Operation, ticket: string = ''): Promise<TunnelSnapshot | undefined> {
    const id = util.generateRandomUUID(false);
    const attach = op === Operation.Attach;
    const instance = this.snapshot?.instance ?? this.expected;
    const frame = request(id, op, attach ? '' : instance, attach ? 0 : (this.snapshot?.generation ?? 0), ticket);
    const result: Promise<string> = bridge.exchangeControl(this.directory, frame);
    const raw = await result;
    if (raw === 'absent') {
      return undefined;
    }
    return response(raw, id, instance, this.snapshot);
  }

  private async sync(): Promise<void> {
    const attach = this.failures > 0 || !this.snapshot;
    const choice = this.choice;
    this.choice = undefined;
    let operation = attach ? Operation.Attach : Operation.Snapshot;
    if (!attach && choice !== undefined && this.snapshot?.phase === Phase.Running) {
      operation = choice === SelectionMode.Auto ? Operation.UseAuto :
        (choice === SelectionMode.Primary ? Operation.UsePrimary : Operation.UseAlternate);
    }
    const current = await this.exchange(operation);
    if (!current) {
      if (this.snapshot) {
        const idle = this.snapshot.phase === Phase.Idle && (this.snapshot.generation > 0 || this.sent);
        if (!idle) {
          const result: Promise<string> = bridge.readControlResult(this.directory);
          this.snapshot = cleanupResult(await result, this.snapshot);
        }
      } else if (this.expected || this.failures > 0) {
        throw new Error('Extension no longer reachable');
      }
      this.closed = true;
      this.changed(LinkState.Closed, this.snapshot);
      return;
    }
    if (choice !== undefined && current.phase === Phase.Running && current.mode !== choice) {
      throw new Error('Selection unconfirmed');
    }
    this.snapshot = current;
    if (this.ticket) {
      const ticket = this.ticket;
      this.ticket = '';
      if (current.generation !== 0) {
        throw new Error('Unexpected service generation');
      }
      const result = await this.exchange(Operation.Start, ticket);
      if (!result || result.generation !== 1) {
        throw new Error('Start unconfirmed');
      }
      this.snapshot = result;
    }
    if (this.stopping && !this.sent) {
      const result = await this.exchange(Operation.Stop);
      if (!result || result.generation !== this.snapshot.generation ||
        (result.phase !== Phase.Stopping && result.phase !== Phase.Idle && result.phase !== Phase.Unknown)) {
        throw new Error('Stop unconfirmed');
      }
      this.sent = true;
      this.snapshot = result;
    }
    this.changed(this.stopping ? LinkState.Stopping : LinkState.Watching, this.snapshot);
  }

  private async refresh(): Promise<void> {
    if (this.closed || this.busy) {
      return;
    }
    this.busy = true;
    clearTimeout(this.timer);
    try {
      await this.sync();
      this.failures = 0;
    } catch {
      this.ticket = '';
      this.choice = undefined;
      this.failures++;
      this.changed(LinkState.Lost, this.snapshot);
    } finally {
      this.busy = false;
    }
    if (!this.closed && this.failures < 3 &&
      (this.subscribed || this.choice !== undefined || (this.stopping && !this.sent))) {
      const delay = this.choice !== undefined ? 0 : (this.snapshot?.checking && !this.failures ? 200 : 1000);
      this.timer = setTimeout(() => this.refresh(), delay);
    }
  }
}
