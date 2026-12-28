import bridge, { ServiceStream } from 'libflclash_bridge.so';
import { EngineStatus, helloParams, validateHello } from './CoreClient';
import { ConnectionDelta, ConnectionProof } from './ConnectionProof';
import { LabSelector, SelectParams } from './LabSelector';
import { Groups } from './ProxyGroups';
import { DELAY_TIMEOUT_MS, TrafficTotals, validDelay } from '../service/TunnelSnapshot';

interface Pending {
  resolve: (value: Object) => void;
  reject: (error: Error) => void;
  timer: number;
}

interface Batch {
  sub: number;
  seq: number;
  data: Object[];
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
  counters?: boolean;
  onlyProxy?: boolean;
}

interface DelayParams {
  proxy: string;
  url: string;
  expected: string;
  timeout: number;
}

interface DelayResult {
  name: string;
  url: string;
  value: number;
}

interface Traffic {
  up: number;
  down: number;
  totalUp: number;
  totalDown: number;
}

interface Watch<T> {
  sub: number;
  snapshot: T;
}

interface Connections {
  connections: Object[];
}

class Subscription {
  id: number = 0;
  sub: number = 0;
  seq: number = 0;

  start(sub: number): void {
    if (!Number.isSafeInteger(sub) || sub < 1) {
      throw new Error('Invalid subscription');
    }
    this.sub = sub;
  }

  advance(batch: Batch): void {
    if (!this.sub || batch.sub !== this.sub || batch.seq !== this.seq + 1 || !Number.isSafeInteger(batch.seq) ||
      batch.resync !== undefined || (batch.dropped !== undefined && batch.dropped !== 0) ||
      !Array.isArray(batch.data) || !batch.data.length) {
      throw new Error('Incomplete subscription');
    }
    this.seq = batch.seq;
  }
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
  private readonly engine: Subscription = new Subscription();
  private readonly connections: Subscription = new Subscription();
  private readonly proxies: Subscription = new Subscription();
  private readonly traffic: Subscription = new Subscription();
  private selector?: LabSelector;
  private checking: boolean = false;
  private delayId: number = 0;
  private readonly proof: ConnectionProof = new ConnectionProof();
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
      const hello = validateHello(await this.call('core.hello', helloParams()),
        ['network.update', 'connection.watch', 'proxy.watch', 'proxy.select', 'traffic.watch', 'delay.test']);
      if (!running(hello)) {
        throw new Error('Not running');
      }
      this.engine.id = this.next;
      const params: Subscribe = { credit: 4 };
      const empty: Record<string, Object> = {};
      const replies = await Promise.all([this.call('engine.state', params), this.call('config.general', empty)]);
      const watch = replies[0] as Watch<EngineStatus>;
      const config = replies[1] as General;
      if (this.closed || !running(watch.snapshot) ||
        config.mode !== 'rule' || (config.fellBack !== undefined && config.fellBack !== false)) {
        throw new Error('Invalid snapshot');
      }
      this.engine.start(watch.sub);
      for (const batch of this.early) {
        this.accept(batch);
      }
      this.early.length = 0;
    } catch {
      this.fail();
      throw new Error('Could not establish engine monitor');
    }
  }

  async watchConnections(): Promise<void> {
    if (this.closed || !this.engine.sub || this.connections.id) {
      throw new Error('Connection monitor unavailable');
    }
    this.connections.id = this.next;
    try {
      const params: Subscribe = { credit: 4, counters: false };
      const watch = await this.call('connection.watch', params) as Watch<Connections>;
      if (this.closed || watch.sub === this.engine.sub || !Array.isArray(watch.snapshot?.connections) ||
        watch.snapshot.connections.length !== 0) {
        throw new Error('Expected isolated connections');
      }
      this.connections.start(watch.sub);
    } catch {
      this.fail();
      throw new Error('Could not establish connection monitor');
    }
  }

  async watchProxies(): Promise<void> {
    if (this.closed || !this.connections.sub || this.proxies.id) {
      throw new Error('Proxy monitor unavailable');
    }
    this.proxies.id = this.next;
    try {
      const params: Subscribe = { credit: 4 };
      const watch = await this.call('proxy.watch', params) as Watch<Groups>;
      if (this.closed || watch.sub === this.engine.sub || watch.sub === this.connections.sub) {
        throw new Error('Expected independent proxy stream');
      }
      this.proxies.start(watch.sub);
      this.selector = new LabSelector(watch.snapshot);
    } catch {
      this.fail();
      throw new Error('Could not establish proxy monitor');
    }
  }

  async sampleTraffic(): Promise<TrafficTotals> {
    if (this.closed || !this.proxies.sub || this.traffic.id || this.pending.size >= 4) {
      throw new Error('Traffic monitor unavailable');
    }
    const params: Subscribe = { credit: 0, onlyProxy: true };
    this.traffic.id = this.next;
    try {
      const watch = await this.call('traffic.watch', params) as Watch<Traffic>;
      const value = watch.snapshot;
      if (this.closed || watch.sub === this.engine.sub || watch.sub === this.connections.sub ||
        watch.sub === this.proxies.sub || !value || ![value.up, value.down, value.totalUp, value.totalDown]
          .every((n: number) => Number.isSafeInteger(n) && n >= 0)) {
        throw new Error('Invalid traffic snapshot');
      }
      this.traffic.start(watch.sub);
      if (!this.cancel(this.traffic)) {
        throw new Error('Traffic cancellation failed');
      }
      return { upload: value.totalUp, download: value.totalDown };
    } catch {
      this.fail();
      throw new Error('Could not read traffic');
    }
  }

  async verifyProxy(run: (alternate: boolean) => Promise<number | undefined>,
    alternate: boolean = false): Promise<boolean> {
    const selector = this.selector;
    if (this.closed || !selector || this.checking) {
      throw new Error('Proxy verification unavailable');
    }
    this.checking = true;
    try {
      if (selector.alternate !== alternate) {
        await selector.toggle((params: SelectParams) => this.call('proxy.select', params));
      }
      await this.proof.verify(selector.leaf, () => run(selector.alternate));
      if (this.closed) {
        throw new Error('Proxy verification cancelled');
      }
      return selector.alternate;
    } catch {
      this.fail();
      throw new Error('Could not verify proxy');
    } finally {
      this.checking = false;
    }
  }

  async measureDelay(serve: (alternate: boolean) => Promise<void>, alternate: boolean): Promise<number> {
    const selector = this.selector;
    if (this.closed || !selector || selector.alternate !== alternate || this.checking || this.pending.size >= 4) {
      throw new Error('Delay check unavailable');
    }
    this.checking = true;
    let listening: Promise<void> | undefined;
    try {
      const params: DelayParams = {
        proxy: selector.leaf, url: 'http://192.0.2.2:18080/generate_204', expected: '204', timeout: DELAY_TIMEOUT_MS
      };
      listening = serve(alternate);
      this.delayId = this.next;
      const reply = this.call('delay.test', params).then((result: Object): number => {
        const delay = result as DelayResult;
        if (delay.name !== params.proxy || delay.url !== params.url || !validDelay(delay.value)) {
          throw new Error('Invalid delay receipt');
        }
        return delay.value;
      });
      const results = await Promise.all([reply, listening]);
      if (this.closed) {
        throw new Error('Delay check cancelled');
      }
      return results[0];
    } catch {
      this.fail();
      // The main session cannot process tun.stop until the responder worker returns.
      await listening?.catch(() => {});
      throw new Error('Could not verify delay');
    } finally {
      this.delayId = 0;
      this.checking = false;
    }
  }

  async updateNetwork(dnsServers: string[], interfaceChanged: boolean): Promise<void> {
    if (!this.engine.sub || this.closed) {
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
        this.engine.id !== 0) {
        if (this.engine.sub !== 0) {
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
    if (batch.sub === this.engine.sub) {
      this.engine.advance(batch);
      if (!batch.data.every((item: Object) => running(item as EngineStatus))) {
        throw new Error('Unhealthy engine stream');
      }
    } else if (this.selector && batch.sub === this.proxies.sub) {
      this.proxies.advance(batch);
      for (const item of batch.data) {
        this.selector.accept(item);
      }
    } else {
      this.connections.advance(batch);
      for (const item of batch.data) {
        this.proof.accept(item as ConnectionDelta);
      }
    }
    const credit: Credit = { sub: batch.sub, n: 1 };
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

  private cancel(watch: Subscription): boolean {
    if (!watch.id) {
      return true;
    }
    const cancel: Cancel = { id: watch.id };
    watch.id = 0;
    return this.send('$/cancel', cancel);
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.selector?.close();
    this.proof.close();
    if (this.pending.has(this.delayId)) {
      const cancel: Cancel = { id: this.delayId };
      this.send('$/cancel', cancel);
    }
    for (const watch of [this.traffic, this.proxies, this.connections, this.engine]) {
      this.cancel(watch);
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
