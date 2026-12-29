import { util } from '@kit.ArkTS';
import client from 'libflclash_client.so';
import { cleanupResult, Operation, request, response } from '../service/ControlProtocol';
import { Phase, TunnelSnapshot } from '../service/TunnelSnapshot';

const OWNER_CLEANUP_TIMEOUT_MS = 15000;
const POLL_MS = 250;

function pause(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(() => resolve(), ms);
  });
}

export interface OwnerInspection {
  status: string;
  snapshot?: TunnelSnapshot;
}

export class OwnerLink {
  private readonly directory: string;
  private readonly expected: string;
  private ticket: string;
  private current?: TunnelSnapshot;
  private stopped?: TunnelSnapshot;
  private closed: boolean = false;

  constructor(directory: string, expected: string = '', ticket: string = '') {
    this.directory = directory;
    this.expected = expected;
    this.ticket = ticket;
  }

  state(): TunnelSnapshot {
    if (this.closed || !this.current) {
      throw new Error('Owner not attached');
    }
    return this.current;
  }

  dispose(): void {
    this.closed = true;
    this.ticket = '';
    this.current = undefined;
    this.stopped = undefined;
  }

  private async exchange(op: Operation, ticket: string = '', baseline?: TunnelSnapshot): Promise<TunnelSnapshot | undefined> {
    const previous = this.current;
    const id = util.generateRandomUUID(false);
    const frame = request(id, op, previous?.instance ?? '', previous?.generation ?? 0, ticket);
    const raw: string = await client.exchangeControl(this.directory, frame);
    if (this.closed || previous !== this.current) {
      throw new Error('Stale owner link');
    }
    if (raw === 'absent' || !raw) {
      return undefined;
    }
    const next = response(raw, id, this.expected, previous ?? baseline);
    this.current = next;
    return next;
  }

  static async inspect(directory: string): Promise<OwnerInspection> {
    const id = util.generateRandomUUID(false);
    const frame = request(id, Operation.Attach, '', 0, '');
    try {
      const raw: string = await client.exchangeControl(directory, frame);
      if (raw === 'absent') {
        return { status: 'absent' };
      }
      const state = response(raw, id, '');
      if (state.phase === Phase.Running && state.generation === 1 && state.checks > 0) {
        return { status: 'running', snapshot: state };
      }
    } catch {
      return { status: 'unknown' };
    }
    return { status: 'unknown' };
  }

  static async requireAbsent(directory: string): Promise<void> {
    if ((await OwnerLink.inspect(directory)).status !== 'absent') {
      throw new Error('Existing or uncertain owner');
    }
  }

  async attach(baseline?: TunnelSnapshot): Promise<TunnelSnapshot | undefined> {
    if (this.closed || this.current) {
      throw new Error('Owner already attached');
    }
    return this.exchange(Operation.Attach, '', baseline);
  }

  async start(): Promise<TunnelSnapshot> {
    const previous = this.state();
    if (previous.generation !== 0 || previous.phase !== Phase.Idle || !this.ticket) {
      throw new Error('Owner start unavailable');
    }
    const ticket = this.ticket;
    this.ticket = '';
    const next = await this.exchange(Operation.Start, ticket);
    if (!next || next.generation !== 1) {
      throw new Error('Owner start unconfirmed');
    }
    return next;
  }

  async refresh(): Promise<TunnelSnapshot | undefined> {
    this.state();
    return this.exchange(Operation.Snapshot);
  }

  async stop(): Promise<TunnelSnapshot> {
    const previous = this.state();
    if (previous.generation !== 1 || previous.phase === Phase.Idle ||
      previous.phase === Phase.Stopping || previous.phase === Phase.Unknown) {
      throw new Error('Owner stop unavailable');
    }
    const next = await this.exchange(Operation.Stop);
    if (!next || next.phase !== Phase.Stopping) {
      throw new Error('Owner stop unconfirmed');
    }
    this.stopped = next;
    return next;
  }

  async waitForCleanup(timeoutMs: number = OWNER_CLEANUP_TIMEOUT_MS): Promise<TunnelSnapshot> {
    if (this.closed) {
      throw new Error('Owner link closed');
    }
    const baseline = this.stopped;
    if (!baseline || baseline.generation !== 1 || baseline.phase === Phase.Unknown) {
      throw new Error('Owner cleanup unavailable');
    }
    const deadline = Date.now() + timeoutMs;
    let observed: TunnelSnapshot = baseline;
    while (!this.closed && Date.now() < deadline) {
      const id = util.generateRandomUUID(false);
      const raw: string = await client.exchangeControl(this.directory,
        request(id, Operation.Attach, '', 0, ''));
      if (raw === 'absent') {
        const receipt: string = await client.readControlResult(this.directory);
        if (receipt) {
          const final = cleanupResult(receipt, baseline);
          if (observed.phase === Phase.Idle && JSON.stringify(final) !== JSON.stringify(observed)) {
            throw new Error('Inconsistent cleanup receipt');
          }
          const probe = util.generateRandomUUID(false);
          const absent: string = await client.exchangeControl(this.directory,
            request(probe, Operation.Attach, '', 0, ''));
          if (absent === 'absent') {
            if (this.closed) {
              throw new Error('Owner link closed');
            }
            this.current = final;
            return final;
          }
          if (absent) {
            observed = response(absent, probe, baseline.instance, observed);
          }
        }
      } else if (raw) {
        observed = response(raw, id, baseline.instance, observed);
      }
      await pause(POLL_MS);
    }
    throw new Error('Owner cleanup timeout');
  }
}
