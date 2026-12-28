interface Counter {
  id: number;
  upload: number;
  download: number;
}

interface Opened extends Counter {
  start: number;
  network: string;
  inboundType: string;
  sourceIp: string;
  sourcePort: number;
  destinationIp: string;
  destinationPort: number;
  remoteDestination?: string;
  rule: string;
  rulePayload: string;
  ruleIndex: number;
  chains: string[];
  mitm: boolean;
  mitmRefused: boolean;
  failure?: Object;
}

interface Ended {
  id: number;
  endedAt: number;
  reason: string;
  message?: string;
}

export interface ConnectionDelta {
  opened?: Opened[];
  counters?: Counter[];
  closed?: number[];
  ended?: Ended[];
}

function one<T>(items?: T[]): T {
  if (!Array.isArray(items) || items.length !== 1) {
    throw new Error('Expected exactly one record');
  }
  return items[0];
}

function port(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0 && value <= 65535;
}

function bytes(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0 && value <= 32;
}

class Evidence {
  private readonly leaf: string;
  id: number = 0;
  start: number = 0;
  source: number = 0;
  complete: boolean = false;
  wake?: () => void;

  constructor(leaf: string) {
    this.leaf = leaf;
  }

  open(info: Opened, lastId: number): void {
    if (this.id || !Number.isSafeInteger(info.id) || info.id <= lastId || !Number.isSafeInteger(info.start) ||
      info.start < 1 || info.network !== 'tcp' || info.inboundType !== 'Tun' || info.sourceIp !== '192.0.2.1' ||
      !port(info.sourcePort) || info.destinationIp !== '192.0.2.2' || info.destinationPort !== 18080 ||
      (info.remoteDestination !== undefined && info.remoteDestination !== '127.0.0.1')) {
      throw new Error('Unexpected tunnel connection');
    }
    if (info.rule !== 'IPCIDR' || info.rulePayload !== '192.0.2.2/32' || info.ruleIndex !== 0 ||
      !Array.isArray(info.chains) || info.chains.length !== 2 || info.chains[0] !== this.leaf ||
      info.chains[1] !== 'GLOBAL' || info.failure !== undefined || info.mitm !== false || info.mitmRefused !== false ||
      !bytes(info.upload) || !bytes(info.download)) {
      throw new Error('Unexpected tunnel decision');
    }
    this.id = info.id;
    this.start = info.start;
    this.source = info.sourcePort;
  }

  finish(id: number, totals: Counter, end: Ended): void {
    if (!this.id || id !== this.id || totals.id !== id || totals.upload !== 32 || totals.download !== 32 ||
      end.id !== id || !Number.isSafeInteger(end.endedAt) || end.endedAt < this.start || end.message !== undefined ||
      !['local', 'remote', 'finished'].includes(end.reason)) {
      throw new Error('Unconfirmed transfer');
    }
    this.complete = true;
    this.wake?.();
  }
}

export class ConnectionProof {
  private pending?: Evidence;
  private lastId: number = 0;
  private closed: boolean = false;

  accept(delta: ConnectionDelta): void {
    const pending = this.pending;
    if (this.closed || !pending || pending.complete || !delta || Array.isArray(delta) ||
      Object.keys(delta).some((key: string) => !['opened', 'closed', 'counters', 'ended'].includes(key))) {
      throw new Error('Unexpected connection event');
    }
    if (delta.opened !== undefined) {
      pending.open(one(delta.opened), this.lastId);
      this.lastId = pending.id;
      if (delta.closed === undefined && delta.counters === undefined && delta.ended === undefined) {
        return;
      }
    }
    pending.finish(one(delta.closed), one(delta.counters), one(delta.ended));
  }

  async verify(leaf: string, run: () => Promise<number | undefined>): Promise<void> {
    if (this.closed || this.pending) {
      throw new Error('Connection proof unavailable');
    }
    const pending = new Evidence(leaf);
    this.pending = pending;
    try {
      const source = await run();
      if (this.closed || source === undefined || !port(source)) {
        throw new Error('No native connection receipt');
      }
      if (!pending.complete) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('Missing connection event')), 1500);
          pending.wake = (): void => {
            clearTimeout(timer);
            resolve();
          };
        });
      }
      if (this.closed || !pending.complete || source !== pending.source) {
        throw new Error('Connection did not match receipt');
      }
    } finally {
      this.pending = undefined;
    }
  }

  close(): void {
    this.closed = true;
    this.pending?.wake?.();
  }
}
