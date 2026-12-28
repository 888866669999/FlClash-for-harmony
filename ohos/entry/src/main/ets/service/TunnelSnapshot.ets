export const LOCAL_REVISION = 'local-v5';
export const DELAY_TIMEOUT_MS = 1500;

export function validDelay(ms: number): boolean {
  return Number.isInteger(ms) && ms > 0 && ms <= DELAY_TIMEOUT_MS;
}

export enum SelectionMode {
  Auto = 'auto',
  Primary = 'primary',
  Alternate = 'alternate'
}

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

export interface TrafficTotals {
  upload: number;
  download: number;
}

export interface TrafficSample extends TrafficTotals {
  at: number;
}

export function validTraffic(sample: TrafficSample, previous?: TrafficSample): boolean {
  if (!sample || Object.keys(sample).length !== 3 || !Number.isSafeInteger(sample.at) || sample.at < 0 ||
    !Number.isSafeInteger(sample.upload) || sample.upload < 0 ||
    !Number.isSafeInteger(sample.download) || sample.download < 0) {
    return false;
  }
  if (!previous) {
    return true;
  }
  if (sample.at === previous.at) {
    return sample.upload === previous.upload && sample.download === previous.download;
  }
  return sample.at - previous.at >= 1000 && sample.upload >= previous.upload && sample.download >= previous.download;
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
  delayMs: number;
  mode: SelectionMode;
  alternate: boolean;
  checking: boolean;
  traffic?: TrafficSample;
}
