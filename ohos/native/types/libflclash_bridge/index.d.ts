export interface ServiceProtection {
  openSocketGuard(protect: (fd: number, done: (ok: boolean) => void) => void): void;
  checkSocketBatch(): Promise<void>;
  prepareAlternateProxy(): number;
  checkServiceProxy(alternate: boolean): Promise<number>;
  checkServiceDelay(alternate: boolean): Promise<void>;
  closeSocketGuard(): void;
  socketGuardDrained(): boolean;
}

export interface CoreSession extends ServiceProtection {
  request(message: string): Promise<string>;
  prepareLoopback(): number;
  checkLoopback(): Promise<void>;
  prepareProxy(): number;
  checkProxy(protect: (fd: number, done: (ok: boolean) => void) => void): Promise<void>;
  adoptTunnel(fd: number): number;
  route(): string;
  openSocket(): number;
  checkProtection(): boolean;
  close(): void;
}

export interface ServiceStream {
  send(frame: string): boolean;
  close(): void;
}

export interface ObservationPort {
  send(frame: Uint8Array): boolean;
  receive(): Promise<string>;
  close(): void;
}

export interface LocalControl {
  replyObservation(id: string): ObservationPort;
  markPending(): boolean;
  confirmCleanup(result: string): boolean;
  read(): string;
  reply(frame: string): boolean;
  close(): void;
}

interface FlClashBridge {
  readonly emulatorBuild: boolean;
  readonly serviceLab: boolean;
  dnsAddress(address: string, family: number, port: number): string;
  profileTrial(filesDir: string, operation: string, revision: number, ticket: string): Promise<string>;
  profile(filesDir: string, operation: string, expected: number, input: ArrayBuffer): Promise<string>;
  exportProfile(filesDir: string, expected: number, fd: number): Promise<string>;
  openServiceStream(receive: (frame: string) => void): ServiceStream;
  openObservationStream(receive: (frame: Uint8Array) => void): ServiceStream;
  listenControl(filesDir: string): LocalControl;
  readControlResult(filesDir: string): Promise<string>;
  exchangeControl(filesDir: string, frame: string): Promise<string>;
  readonly version: string;
  open(): CoreSession;
}

declare const bridge: FlClashBridge;
export default bridge;
