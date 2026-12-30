import bridge, { ObservationPort, ServiceStream } from 'libflclash_bridge.so';

interface Request {
  jsonrpc: string;
  id?: number;
  method: string;
  params?: Object;
}

interface Credit {
  sub: number;
  n: number;
}

interface Cancel {
  id: number;
}

function positive(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

function notification(method: string, params: Object): boolean {
  if (method === '$/cancel') {
    const cancel = params as Cancel;
    return Object.keys(params).length === 1 && positive(cancel.id);
  }
  if (method === '$/credit') {
    const credit = params as Credit;
    return Object.keys(params).length === 2 && positive(credit.sub) && positive(credit.n) && credit.n <= 4;
  }
  return false;
}

function allowed(method: string, params?: Object): boolean {
  const body = JSON.stringify(params);
  switch (method) {
    case 'core.hello':
      return body === '{"protocol":{"min":1,"max":1},"client":{"name":"flclash","version":""}}';
    case 'config.general':
    case 'provider.list':
    case 'core.capabilities':
      return params === undefined;
    case 'core.stats':
      return params === undefined || body === '{"view":"detail"}';
    case 'engine.state':
      return params === undefined || body === '{"credit":0}';
    case 'connection.watch':
      return body === '{"counters":false,"credit":0,"maxBatchMs":250}' ||
        body === '{"credit":0,"maxBatchMs":250}' ||
        body === '{"credit":0}';
    case 'proxy.watch':
    case 'dns.watch':
      return body === '{"credit":0}';
    case 'events.watch':
      return body === '{"delays":true,"state":true,"credit":0}';
    case 'log.watch':
      return body === '{"level":"debug","credit":0}';
    case 'traffic.watch':
      return body === '{"intervalMs":250,"onlyProxy":false,"credit":0,"maxBatchMs":0}' ||
        body === '{"intervalMs":1000,"onlyProxy":false,"credit":0,"maxBatchMs":0}' ||
        body === '{"onlyProxy":false,"credit":0,"maxBatchMs":0}';
    default:
      return false;
  }
}

export class CoreObservation {
  private port?: ObservationPort;
  private stream?: ServiceStream;
  private lastId: number = 0;

  attach(port: ObservationPort): void {
    this.close();
    this.port = port;
    this.lastId = 0;
    this.pump(port);
  }

  private accepts(raw: string): boolean {
    if (!raw || raw.length > 1024) {
      return false;
    }
    const frame = JSON.parse(raw) as Request;
    const clean: Request = { jsonrpc: '2.0', id: frame.id, method: frame.method, params: frame.params };
    if (JSON.stringify(clean) !== raw) {
      return false;
    }
    if (frame.id === undefined) {
      return this.lastId > 0 && !!frame.params && notification(frame.method, frame.params);
    }
    if (!positive(frame.id) || frame.id <= this.lastId || (this.lastId === 0) !== (frame.method === 'core.hello') ||
      !allowed(frame.method, frame.params)) {
      return false;
    }
    this.lastId = frame.id;
    return true;
  }

  private async pump(port: ObservationPort): Promise<void> {
    try {
      const stream = bridge.openObservationStream((frame: Uint8Array) => {
        if (this.port !== port) {
          return;
        }
        if (!(frame instanceof Uint8Array) || frame.byteLength < 1 || frame.byteLength > 4 * 1024 * 1024 ||
          !port.send(frame)) {
          this.close();
        }
      });
      this.stream = stream;
      while (this.port === port) {
        const raw = await port.receive();
        if (this.port !== port || !this.accepts(raw) || !stream.send(raw)) {
          break;
        }
      }
    } catch {
      return;
    } finally {
      if (this.port === port) {
        this.close();
      }
    }
  }

  close(): void {
    const port = this.port;
    const stream = this.stream;
    this.port = undefined;
    this.stream = undefined;
    try {
      port?.close();
    } finally {
      stream?.close();
    }
  }
}
