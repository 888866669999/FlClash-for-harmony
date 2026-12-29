import { TunnelCoordinator } from './TunnelCoordinator';
import { Fault, LOCAL_REVISION, Phase, SelectionMode, TunnelSnapshot, validDelay, validTraffic } from './TunnelSnapshot';

export enum Operation {
  Attach = 'Attach',
  Snapshot = 'GetSnapshot',
  Observe = 'Observe',
  Start = 'Start',
  Stop = 'Stop',
  UseAuto = 'UseAuto',
  UsePrimary = 'UsePrimary',
  UseAlternate = 'UseAlternate'
}

interface Request {
  v: number;
  id: string;
  op: Operation;
  instance: string;
  generation: number;
  ticket: string;
}

interface Response {
  v: number;
  id: string;
  state: TunnelSnapshot;
}

const phases = [Phase.Idle, Phase.Preparing, Phase.Attaching, Phase.Running, Phase.Stopping, Phase.Unknown];
const faults = [Fault.None, Fault.Startup, Fault.Check, Fault.Timeout, Fault.Cleanup];

function uuid(value: string): boolean {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function count(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

export function request(id: string, op: Operation, instance: string, generation: number, ticket: string): string {
  const data: Request = { v: 1, id, op, instance, generation, ticket };
  return JSON.stringify(data);
}

export function response(raw: string, id: string, instance: string, previous?: TunnelSnapshot): TunnelSnapshot {
  if (!raw || raw.length > 1024) {
    throw new Error('Missing snapshot');
  }
  const data = JSON.parse(raw) as Response;
  if (data.v !== 1 || data.id !== id || Object.keys(data).length !== 3) {
    throw new Error('Invalid response');
  }
  return validate(data.state, instance, previous);
}

export function cleanupResult(raw: string, previous: TunnelSnapshot): TunnelSnapshot {
  if (!raw || raw.length > 1024 || previous.phase === Phase.Unknown) {
    throw new Error('Missing cleanup result');
  }
  const state = validate(JSON.parse(raw) as TunnelSnapshot, previous.instance, previous);
  if (state.phase !== Phase.Idle || state.generation !== 1 || state.seq <= previous.seq ||
    (previous.phase === Phase.Stopping && (state.errorCode !== previous.errorCode || state.checks !== previous.checks))) {
    throw new Error('Invalid cleanup result');
  }
  return state;
}

function validSelection(state: TunnelSnapshot): boolean {
  if (typeof state.alternate !== 'boolean' || typeof state.checking !== 'boolean' ||
    (state.checking && state.phase !== Phase.Running) ||
    (state.checks === 0 && (state.alternate || state.mode !== SelectionMode.Auto))) {
    return false;
  }
  if (state.mode === SelectionMode.Auto) {
    return true;
  }
  return (state.mode === SelectionMode.Primary || state.mode === SelectionMode.Alternate) &&
    (state.phase !== Phase.Running || state.checking || state.alternate === (state.mode === SelectionMode.Alternate));
}

function validate(state: TunnelSnapshot, instance: string, previous?: TunnelSnapshot): TunnelSnapshot {
  if (!state || Object.keys(state).length !== (state.traffic === undefined ? 12 : 13) || !validSelection(state) ||
    (state.phase === Phase.Running ? !validDelay(state.delayMs) : state.delayMs !== 0) ||
    (state.traffic !== undefined && (state.phase !== Phase.Running || !validTraffic(state.traffic, previous?.traffic))) ||
    (previous?.traffic && state.phase === Phase.Running && !state.traffic) ||
    !uuid(state.instance) || (instance !== '' && state.instance !== instance) || state.revision !== LOCAL_REVISION ||
    state.scope !== 'app-local' || !count(state.generation) || !count(state.seq) || !count(state.checks) ||
    !phases.includes(state.phase) || !faults.includes(state.errorCode) ||
    (state.phase === Phase.Running && (state.checks < 1 || state.errorCode !== Fault.None)) ||
    (state.phase === Phase.Unknown) !== (state.errorCode === Fault.Cleanup) ||
    (state.generation === 0 && (state.phase !== Phase.Idle || state.seq !== 0 || state.checks !== 0 ||
    state.errorCode !== Fault.None)) || state.generation > 1 || state.seq < state.generation ||
    (previous && (state.instance !== previous.instance || state.generation < previous.generation ||
      state.checks < previous.checks || state.seq < previous.seq ||
      (state.checks === previous.checks && (state.alternate !== previous.alternate ||
        (state.phase === Phase.Running && state.delayMs !== previous.delayMs))) ||
      (previous.phase === Phase.Stopping && state.mode !== previous.mode) ||
      (state.seq === previous.seq && JSON.stringify(previous) !== JSON.stringify(state))))) {
    throw new Error('Invalid snapshot');
  }
  return state;
}

export class ControlProtocol {
  private readonly coordinator: TunnelCoordinator;
  private readonly seen: string[] = [];
  private ticket: string;

  constructor(coordinator: TunnelCoordinator, ticket: string) {
    this.coordinator = coordinator;
    this.ticket = ticket;
  }

  handle(raw: string, observe?: (id: string) => void): string {
    if (!raw || raw.length > 1024) {
      return 'invalid';
    }
    try {
      const data = JSON.parse(raw) as Request;
      if (!uuid(data.id) || this.seen.includes(data.id) ||
        raw !== request(data.id, data.op, data.instance, data.generation, data.ticket)) {
        return 'invalid';
      }
      const state = this.coordinator.snapshot();
      if (data.op === Operation.Attach) {
        if (data.instance !== '' || data.generation !== 0 || data.ticket !== '') {
          return 'invalid';
        }
      } else if (data.instance !== state.instance || data.generation !== state.generation) {
        return 'stale';
      } else if (data.op === Operation.Start) {
        if (!uuid(this.ticket) || data.ticket !== this.ticket || state.generation !== 0) {
          return 'stale';
        }
        this.ticket = '';
        this.coordinator.start();
      } else if (data.ticket !== '') {
        return 'invalid';
      } else if (data.op === Operation.Stop) {
        this.ticket = '';
        this.coordinator.stop();
      } else if (data.op === Operation.UseAuto || data.op === Operation.UsePrimary ||
        data.op === Operation.UseAlternate) {
        const mode = data.op === Operation.UseAuto ? SelectionMode.Auto :
          (data.op === Operation.UsePrimary ? SelectionMode.Primary : SelectionMode.Alternate);
        if (!this.coordinator.choose(mode)) {
          return 'stale';
        }
      } else if (data.op === Operation.Observe) {
        if (!observe || state.generation !== 1 || state.phase !== Phase.Running || state.checks < 1) {
          return 'stale';
        }
      } else if (data.op === Operation.Snapshot) {
        this.coordinator.requestTraffic();
      } else {
        return 'invalid';
      }
      if (this.seen.length === 256) {
        this.seen.shift();
      }
      this.seen.push(data.id);
      if (data.op === Operation.Observe && observe) {
        observe(data.id);
        return '';
      }
      const reply: Response = { v: 1, id: data.id, state: this.coordinator.snapshot() };
      return JSON.stringify(reply);
    } catch {
      return 'invalid';
    }
  }
}
