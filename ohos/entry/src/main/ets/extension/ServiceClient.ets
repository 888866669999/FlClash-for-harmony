import bridge, { ServiceStream } from 'libflclash_bridge.so';
import { EngineStatus, helloParams, validateHello } from './CoreClient';

interface Pending {
  resolve: (value: Object) => void;
  reject: (error: Error) => void;
  timer: number;
}

interface Batch {
  sub: number;
  seq: number;
  data: EngineStatus[];
  dropped?: number;
  resync?: boolean;
}

interface Frame {
  jsonrpc: string;
  id?: number;
  method?: string;
  params?: Batch;
  result?: Object;
  error?: Object;
}

interface Request {
  jsonrpc: string;
  id?: number;
  method: string;
  params: Object;
}

interface Cancel {
  id: number;
}

interface Credit {
  sub: number;
  n: number;
}

interface NetworkUpdate {
  dnsServers: string[];
  interfaceChanged: boolean;
}

interface Subscribe {
  credit: number;
}

interface Watch {
  sub: number;
  snapshot: EngineStatus;
}

interface General {
  fellBack?: boolean;
  mode: string;
}

function running(status: EngineStatus): boolean {
  return !!status && status.state === 'running' && (status.faults === undefined ||
    (Array.isArray(status.faults) && status.faults.length === 0));
}

export class ServiceClient {
  private readonly stream: ServiceStream;
  private readonly failed: () => void;
  private readonly pending: Map<number, Pending> = new Map();
  private readonly early: Batch[] = [];
  private next: number = 1;
  private watchId: number = 0;
  private sub: number = 0;
  private seq: number = 0;
  private closed: boolean = false;

  constructor(failed: () => void) {
    this.failed = failed;
    this.stream = bridge.openServiceStream((frame: string) => this.receive(frame));
  }

  async watch(): Promise<void> {
    if (this.next !== 1) {
      throw new Error('Monitor already used');
    }
    try {
      const hello = validateHello(await this.call('core.hello', helloParams()), ['network.update']);
      if (!running(hello)) {
        throw new Error('Not running');
      }
      this.watchId = this.next;
      const params: Subscribe = { credit: 4 };
      const empty: Record<string, Object> = {};
      const replies = await Promise.all([this.call('engine.state', params), this.call('config.general', empty)]);
      const watch = replies[0] as Watch;
      const config = replies[1] as General;
      if (this.closed || !running(watch.snapshot) || !Number.isSafeInteger(watch.sub) || watch.sub < 1 ||
        config.mode !== 'rule' || (config.fellBack !== undefined && config.fellBack !== false)) {
        throw new Error('Invalid snapshot');
      }
      this.sub = watch.sub;
      for (const batch of this.early) {
        this.accept(batch);
      }
      this.early.length = 0;
    } catch {
      this.fail();
      throw new Error('Could not establish engine monitor');
    }
  }

  async updateNetwork(dnsServers: string[], interfaceChanged: boolean): Promise<void> {
    if (!this.sub || this.closed) {
      throw new Error('Monitor not ready');
    }
    const params: NetworkUpdate = { dnsServers, interfaceChanged };
    const reply = await this.call('network.update', params);
    if (Object.keys(reply).length !== 0) {
      this.fail();
      throw new Error('Unexpected network reply');
    }
  }

  private send(method: string, params: Object, id?: number): boolean {
    const request: Request = { jsonrpc: '2.0', method, params, id };
    try {
      return this.stream.send(JSON.stringify(request));
    } catch {
      return false;
    }
  }

  private call(method: string, params: Object): Promise<Object> {
    return new Promise<Object>((resolve, reject) => {
      if (this.closed || this.pending.size >= 4) {
        reject(new Error('Monitor unavailable'));
        return;
      }
      const id = this.next++;
      const timer = setTimeout(() => this.fail(), 3000);
      this.pending.set(id, { resolve, reject, timer });
      if (!this.send(method, params, id)) {
        this.fail();
      }
    });
  }

  private receive(raw: string): void {
    if (this.closed) {
      return;
    }
    try {
      const frame = JSON.parse(raw) as Frame;
      if (frame.jsonrpc !== '2.0' || frame.error !== undefined) {
        throw new Error('Invalid response');
      }
      if (frame.method === '$/event' && frame.id === undefined && frame.result === undefined && frame.params &&
        this.watchId !== 0) {
        if (this.sub !== 0) {
          this.accept(frame.params);
        } else if (this.early.length < 4) {
          this.early.push(frame.params);
        } else {
          throw new Error('Event queue full');
        }
        return;
      }
      const id = frame.id ?? 0;
      const pending = this.pending.get(id);
      if (!pending || frame.method !== undefined || !frame.result || typeof frame.result !== 'object' ||
        Array.isArray(frame.result)) {
        throw new Error('Unexpected reply');
      }
      this.pending.delete(id);
      clearTimeout(pending.timer);
      pending.resolve(frame.result);
    } catch {
      this.fail();
    }
  }

  private accept(batch: Batch): void {
    if (batch.sub !== this.sub || batch.seq !== this.seq + 1 || batch.resync !== undefined ||
      (batch.dropped !== undefined && batch.dropped !== 0) || !Array.isArray(batch.data) ||
      !batch.data.length || !batch.data.every(running)) {
      throw new Error('Stale or unhealthy engine stream');
    }
    this.seq = batch.seq;
    const credit: Credit = { sub: this.sub, n: 1 };
    if (!this.send('$/credit', credit)) {
      throw new Error('Monitor closed');
    }
  }

  private fail(): void {
    if (!this.closed) {
      this.close();
      this.failed();
    }
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    if (this.watchId) {
      const cancel: Cancel = { id: this.watchId };
      this.send('$/cancel', cancel);
    }
    this.pending.forEach((pending: Pending) => {
      clearTimeout(pending.timer);
      pending.reject(new Error('Monitor closed'));
    });
    this.pending.clear();
    this.early.length = 0;
    this.stream.close();
  }
}
