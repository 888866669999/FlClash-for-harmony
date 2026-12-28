import bridge, { CoreSession, ServiceProtection } from 'libflclash_bridge.so';

interface Request {
  jsonrpc: string;
  id: number;
  method: string;
  params: Object;
}

interface Reply {
  jsonrpc: string;
  id: number;
  error?: Object;
  result?: Object;
}

interface ProtocolRange {
  min: number;
  max: number;
}

interface ClientInfo {
  name: string;
  version: string;
}

interface HelloParams {
  protocol: ProtocolRange;
  client: ClientInfo;
}

interface Platform {
  os: string;
  privileged: boolean;
  capabilities: string[];
}

interface HelloResult {
  protocol: number;
  platform: Platform;
  methods: string[];
  engine: EngineStatus;
}

export interface EngineStatus {
  state: string;
  faults?: Object[];
}

const emptyParams: Record<string, Object> = {};
const requiredMethods: string[] = [
  'core.init', 'config.validate', 'config.apply', 'config.general', 'rule.list',
  'core.stats', 'engine.state', 'engine.start', 'tun.start', 'tun.stop', 'engine.stop'
];

export function helloParams(): HelloParams {
  return { protocol: { min: 1, max: 1 }, client: { name: 'FlClash', version: bridge.version } };
}

export function validateHello(value: Object, extraMethods: string[] = []): EngineStatus {
  const result = value as HelloResult;
  const platform = result.platform;
  if (result.protocol !== 1 || !platform || platform.os !== 'ohos' || platform.privileged !== false) {
    throw new Error('Expected an unprivileged HarmonyOS core speaking protocol 1');
  }
  if (!Array.isArray(platform.capabilities) || !platform.capabilities.includes('tun.inherited') ||
    !platform.capabilities.includes('host.protect')) {
    throw new Error('Concord lacks inherited TUN or host socket protection');
  }
  if (!Array.isArray(result.methods)) {
    throw new Error('Missing Concord method list');
  }
  for (const method of requiredMethods.concat(extraMethods)) {
    if (!result.methods.includes(method)) {
      throw new Error('Concord does not support ' + method);
    }
  }
  return result.engine;
}

export class CoreClient {
  private readonly session: CoreSession = bridge.open();
  private nextId: number = 1;
  private closed: boolean = false;
  private offline: boolean = false;

  async hello(extraMethods: string[] = []): Promise<EngineStatus> {
    return validateHello(await this.call('core.hello', helloParams()), extraMethods);
  }

  async call(method: string, params: Object = emptyParams): Promise<Object> {
    if (this.disconnected) {
      throw new Error('Closed session');
    }
    const id = this.nextId++;
    const request: Request = { jsonrpc: '2.0', id, method, params };
    let reply: Reply;
    try {
      const response: Promise<string> = this.session.request(JSON.stringify(request));
      reply = JSON.parse(await response) as Reply;
      if (!reply || reply.jsonrpc !== '2.0' || reply.id !== id) {
        throw new Error('Invalid RPC envelope');
      }
    } catch {
      // The native session still owns the pre-VPN route baseline until cleanup finishes.
      this.offline = true;
      throw new Error('Invalid or incomplete Concord response');
    }
    if (reply.error !== undefined || !reply.result || typeof reply.result !== 'object' || Array.isArray(reply.result)) {
      throw new Error('Unsuccessful Concord request');
    }
    return reply.result;
  }

  prepareProxy(alternate: boolean = false): number {
    const port = alternate ? this.serviceProtection().prepareAlternateProxy() : this.session.prepareProxy();
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      throw new Error('Invalid diagnostic port');
    }
    return port;
  }

  checkProxy(protect: (fd: number, done: (ok: boolean) => void) => void): Promise<void> {
    return this.session.checkProxy(protect);
  }

  serviceProtection(): ServiceProtection {
    if (!bridge.serviceLab || this.disconnected) {
      throw new Error('Service protection unavailable');
    }
    return this.session;
  }

  route(): string {
    return this.session.route();
  }

  openSocket(): number {
    return this.session.openSocket();
  }

  checkProtection(): boolean {
    return this.session.checkProtection();
  }

  prepareTun(tunnelFd?: number): number {
    const handle = tunnelFd === undefined ? this.session.prepareLoopback() : this.session.adoptTunnel(tunnelFd);
    if (!Number.isSafeInteger(handle) || handle <= 0) {
      throw new Error('Invalid inherited TUN handle');
    }
    return handle;
  }

  checkLoopback(): Promise<void> {
    return this.session.checkLoopback();
  }

  get disconnected(): boolean {
    return this.closed || this.offline;
  }

  close(): void {
    if (!this.closed) {
      this.closed = true;
      this.session.close();
    }
  }
}
