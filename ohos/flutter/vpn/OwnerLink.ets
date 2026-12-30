import { util } from '@kit.ArkTS';
import client, { ObservationPort } from 'libflclash_client.so';
import { cleanupResult, Operation, request, response } from '../service/ControlProtocol';
import { Phase, TunnelSnapshot } from '../service/TunnelSnapshot';

const OWNER_CLEANUP_TIMEOUT_MS = 15000;
const POLL_MS = 250;
const MAX_FRAME_BYTES = 4 * 1024 * 1024;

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
  private stopRequested: boolean = false;
  private opening?: string;
  private port?: ObservationPort;
  private reading: boolean = false;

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
    this.stopRequested = true;
    this.ticket = '';
    this.current = undefined;
    this.stopped = undefined;
    this.endObservation();
  }

  async observe(): Promise<void> {
    const state = this.state();
    if (this.stopRequested || this.opening || this.port || state.phase !== Phase.Running ||
      state.generation !== 1 || state.checks < 1) {
      throw new Error('Owner observation unavailable');
    }
    const id = util.generateRandomUUID(false);
    const frame = request(id, Operation.Observe, state.instance, state.generation, '');
    this.opening = id;
    try {
      const port = await client.requestObservation(this.directory, frame, id);
      const current = this.current;
      if (this.opening !== id || !current || current.phase !== Phase.Running ||
        current.instance !== state.instance || current.generation !== state.generation) {
        port.close();
        throw new Error('Stale observation');
      }
      this.port = port;
    } finally {
      if (this.opening === id) {
        this.opening = undefined;
      }
    }
  }

  send(frame: string): void {
    const port = this.port;
    if (!port || !frame || frame.length > 1024) {
      throw new Error('Owner write unavailable');
    }
    try {
      if (!port.send(frame)) {
        throw new Error('Observation closed');
      }
    } catch {
      this.endObservation();
      throw new Error('Owner write failed');
    }
  }

  async receive(): Promise<Uint8Array> {
    const port = this.port;
    if (this.reading || !port) {
      throw new Error('Owner read unavailable');
    }
    this.reading = true;
    try {
      const frame: Object | null = await port.receive();
      if (this.port !== port || !(frame instanceof Uint8Array) || frame.byteOffset !== 0 ||
        frame.byteLength !== frame.buffer.byteLength || frame.byteLength < 1 || frame.byteLength > MAX_FRAME_BYTES) {
        throw new Error('Observation closed');
      }
      this.reading = false;
      return frame;
    } catch {
      if (this.port === port) {
        this.endObservation();
      }
      throw new Error('Owner read failed');
    }
  }

  endObservation(): void {
    this.opening = undefined;
    this.reading = false;
    const port = this.port;
    this.port = undefined;
    port?.close();
  }

  private async exchange(op: Operation, ticket: string = '', baseline?: TunnelSnapshot): Promise<TunnelSnapshot | undefined> {
    const previous = this.current;
    const id = util.generateRandomUUID(false);
    const frame = request(id, op, previous?.instance ?? '', previous?.generation ?? 0, ticket);
    const raw: string = await client.exchangeControl(this.directory, frame);
    if (this.closed || previous !== this.current || (this.stopRequested && op !== Operation.Stop)) {
      throw new Error('Stale owner link');
    }
    if (raw === 'absent' || !raw) {
      return undefined;
    }
    const next = response(raw, id, this.expected, previous ?? baseline);
    this.current = next;
    if (next.phase !== Phase.Running) {
      this.endObservation();
    }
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
    if (this.stopRequested) {
      throw new Error('Owner refresh unavailable');
    }
    return this.exchange(Operation.Snapshot);
  }

  async stop(): Promise<TunnelSnapshot> {
    const previous = this.state();
    if (this.stopRequested || previous.generation !== 1 || previous.phase === Phase.Idle ||
      previous.phase === Phase.Stopping || previous.phase === Phase.Unknown) {
      throw new Error('Owner stop unavailable');
    }
    this.stopRequested = true;
    this.endObservation();
    const next = await this.exchange(Operation.Stop);
    if (!next || next.phase !== Phase.Stopping) {
      throw new Error('Owner stop unconfirmed');
    }
    this.stopped = next;
    return next;
  }

  private requireOpen(): void {
    if (this.closed) throw new Error('Owner link closed');
  }

  async waitForCleanup(timeoutMs: number = OWNER_CLEANUP_TIMEOUT_MS): Promise<TunnelSnapshot> {
    this.requireOpen();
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
      this.requireOpen();
      if (raw === 'absent') {
        const receipt: string = await client.readControlResult(this.directory);
        this.requireOpen();
        if (receipt) {
          const final = cleanupResult(receipt, baseline);
          if (observed.phase === Phase.Idle && JSON.stringify(final) !== JSON.stringify(observed)) {
            throw new Error('Inconsistent cleanup receipt');
          }
          const probe = util.generateRandomUUID(false);
          const absent: string = await client.exchangeControl(this.directory,
            request(probe, Operation.Attach, '', 0, ''));
          this.requireOpen();
          if (absent === 'absent') {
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
