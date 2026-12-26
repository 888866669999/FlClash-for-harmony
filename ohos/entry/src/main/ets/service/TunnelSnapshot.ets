export const LOCAL_REVISION = 'local-v1';

export enum Phase {
  Idle = 'idle',
  Preparing = 'preparing',
  Attaching = 'attaching',
  Running = 'running',
  Stopping = 'stopping',
  Unknown = 'cleanupUnknown'
}

export enum Fault {
  None = 'none',
  Startup = 'startup',
  Check = 'check',
  Timeout = 'timeout',
  Cleanup = 'cleanup'
}

export interface TunnelSnapshot {
  instance: string;
  generation: number;
  seq: number;
  phase: Phase;
  revision: string;
  scope: string;
  errorCode: Fault;
  checks: number;
}
