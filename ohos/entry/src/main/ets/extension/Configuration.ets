import { CoreClient, EngineStatus } from './CoreClient';

export interface Profile {
  path: string;
}

interface ValidateParams {
  profile: Profile;
}

interface InitParams {
  home: string;
}

interface StateParams {
  credit: number;
}

interface WholeSource {
  whole: Profile;
}

interface ApplyParams {
  source: WholeSource;
}

interface Validation {
  issues: Object[];
}

interface Applied {
  warnings: Object[];
  digest?: string;
  compose?: Object;
}

interface Tun {
  enable: boolean;
}

interface General {
  fellBack?: boolean;
  port: number;
  socksPort: number;
  redirPort: number;
  tproxyPort: number;
  mixedPort: number;
  allowLan: boolean;
  mode: string;
  geoAutoUpdate: boolean;
  tun: Tun;
  geoxUrl: Record<string, string>;
  selections: Record<string, string>;
}

interface Rule {
  type: string;
  payload?: string;
  disabled?: boolean;
  target: string;
}

interface RuleList {
  rules: Rule[];
}

interface StateReply {
  snapshot: EngineStatus;
}

export function healthy(engine: EngineStatus, states: string[]): boolean {
  return !!engine && states.includes(engine.state) && (engine.faults === undefined ||
    (Array.isArray(engine.faults) && engine.faults.length === 0));
}

function verifyGeneral(value: General): void {
  if ((value.fellBack !== undefined && value.fellBack !== false) || value.port !== 0 || value.socksPort !== 0 ||
    value.redirPort !== 0 || value.tproxyPort !== 0 || value.mixedPort !== 0 || value.allowLan !== false ||
    value.mode !== 'rule' || value.geoAutoUpdate !== false || value.tun?.enable !== false) {
    throw new Error('Unexpected active profile');
  }
}

let checking: boolean = false;

export function claimEngine(): void {
  if (checking) {
    throw new Error('Engine unavailable');
  }
  checking = true;
}

export function releaseEngine(): void {
  checking = false;
}

export async function initialize(client: CoreClient, home: string): Promise<void> {
  const init: InitParams = { home };
  await client.call('core.init', init);
}

export async function verifyState(client: CoreClient, state: string): Promise<void> {
  const params: StateParams = { credit: 0 };
  const result = await client.call('engine.state', params) as StateReply;
  if (!healthy(result.snapshot, [state])) {
    throw new Error('Unexpected engine state or service faults');
  }
}

function enabled(rule: Rule): boolean {
  return rule.disabled === undefined || rule.disabled === false;
}

export async function applyChecked(client: CoreClient, profile: Profile, enter: (stage: string) => void,
  target: string = '', expected: string = ''): Promise<void> {
  enter('validate');
  const validate: ValidateParams = { profile };
  const validation = await client.call('config.validate', validate) as Validation;
  if (!Array.isArray(validation.issues) || validation.issues.length !== 0) {
    throw new Error('Invalid diagnostic profile');
  }
  enter('apply');
  const apply: ApplyParams = { source: { whole: profile } };
  const result = await client.call('config.apply', apply) as Applied;
  enter('receipt');
  if (!Array.isArray(result.warnings) || result.warnings.length !== 0 || result.compose !== undefined) {
    throw new Error('Profile was not applied cleanly');
  }
  if (expected) {
    enter('digest');
    if (result.digest !== expected) {
      throw new Error('Unexpected applied profile');
    }
  }
  enter('general');
  const general = await client.call('config.general') as General;
  verifyGeneral(general);
  if (expected && (general.geoxUrl?.['mmdb'] !== '' || general.geoxUrl?.['asn'] !== '' ||
    general.geoxUrl?.['geosite'] !== '' || Object.keys(general.geoxUrl).length !== 3 ||
    !general.selections || typeof general.selections !== 'object' || Array.isArray(general.selections) ||
    Object.keys(general.selections).length !== 0)) {
    throw new Error('Unexpected geodata or selection');
  }
  enter('rules');
  const list = await client.call('rule.list') as RuleList;
  const last = target ? 1 : 0;
  if (!Array.isArray(list.rules) || list.rules.length !== last + 1 || list.rules[last]?.type !== 'Match' ||
    list.rules[last].target !== 'REJECT' || !enabled(list.rules[last]) ||
    (list.rules[last].payload !== undefined && list.rules[last].payload !== '') ||
    (target && (list.rules[0]?.type !== 'IPCIDR' || list.rules[0].payload !== '192.0.2.2/32' ||
    list.rules[0].target !== target || !enabled(list.rules[0])))) {
    throw new Error('Unexpected routing rule');
  }
  enter('configured');
  await verifyState(client, 'configured');
}
