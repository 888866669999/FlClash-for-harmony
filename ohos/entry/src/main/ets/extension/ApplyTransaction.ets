import { hilog } from '@kit.PerformanceAnalysisKit';
import bridge from 'libflclash_bridge.so';
import { CoreClient } from './CoreClient';
import { applyChecked, claimEngine, healthy, initialize, Profile, releaseEngine } from './Configuration';

interface NodeInfo {
  name: string;
  type: string;
  provider?: string;
}

interface GroupInfo {
  name: string;
  type: string;
  now: string;
  all: string[];
  hidden: boolean;
  emptyFallback: string;
}

interface Groups {
  order: string[];
  groups: GroupInfo[];
  nodes: NodeInfo[];
}

function verifyGroups(value: Groups): void {
  if (!Array.isArray(value.order) || value.order.length !== 1 || value.order[0] !== 'GLOBAL' ||
    !Array.isArray(value.groups) || value.groups.length !== 1 || !Array.isArray(value.nodes)) {
    throw new Error('Unexpected group layout');
  }
  const group = value.groups[0];
  const builtins: string[] = ['DIRECT', 'REJECT', 'REJECT-DROP', 'COMPATIBLE', 'PASS', 'PASS-RULE'];
  const nodes = value.nodes.filter((node: NodeInfo) => !builtins.includes(node.name));
  if (group.name !== 'GLOBAL' || group.type !== 'Selector' || group.now !== 'TEST-NODE' ||
    !Array.isArray(group.all) || group.all.length !== 1 || group.all[0] !== 'TEST-NODE' ||
    group.hidden !== false || group.emptyFallback !== 'REJECT' || nodes.length !== 1 ||
    nodes[0].name !== 'TEST-NODE' || nodes[0].type !== 'Vmess' || nodes[0].provider !== undefined) {
    throw new Error('Unexpected selector or node');
  }
}

export class ApplyTransaction {
  private readonly active: () => boolean;
  private readonly ticket: string;
  private stage: string = 'open';

  constructor(active: () => boolean, ticket: string) {
    this.ticket = ticket;
    this.active = active;
  }

  private enter(stage: string): void {
    if (!this.active()) {
      throw new Error('Trial stopped');
    }
    this.stage = stage;
  }

  private journal(root: string, operation: string, revision: number, digest: string = ''): Promise<string> {
    const input = digest ? this.ticket + ':' + digest : this.ticket;
    return bridge.profileTrial(root, operation, revision, input);
  }

  private async apply(client: CoreClient, root: string, revision: number, restore: boolean,
    rejected: string = ''): Promise<string> {
    const operation = restore ? 'restore' : 'stage';
    this.enter(operation);
    const digest = await this.journal(root, operation, revision);
    if (!/^[a-f0-9]{64}$/.test(digest) || digest === rejected) {
      throw new Error('Invalid candidate identity');
    }
    const profile: Profile = { path: `${root}/profile-trial/sample-${revision}.yaml` };
    await applyChecked(client, profile, (stage: string) => this.enter(stage), 'GLOBAL', digest);
    this.enter('groups');
    verifyGroups(await client.call('proxy.groups') as Groups);
    this.enter('verified');
    return digest;
  }

  private async confirm(root: string, revision: number, digest: string): Promise<void> {
    this.enter('confirm');
    if (await this.journal(root, 'confirm', revision, digest) !== 'ok') {
      throw new Error('Unconfirmed profile');
    }
  }

  private async exercise(client: CoreClient, root: string, baseline: string): Promise<void> {
    const original = await this.apply(client, root, 1, baseline !== 'stage');
    await this.confirm(root, 1, original);
    hilog.info(0, 'CoreProbe', baseline === 'recover' ? 'trial.recovered' : 'trial.baseline');
    let failedAt = '';
    try {
      await this.apply(client, root, 2, false, original);
      // Inject a veto after Concord has accepted a different profile but before journal promotion.
      hilog.info(0, 'CoreProbe', 'trial.veto');
    } catch {
      failedAt = this.stage;
    }
    if (client.disconnected || !this.active()) {
      throw new Error('Uncertain application');
    }
    const restored = await this.apply(client, root, 1, true);
    if (restored !== original) {
      throw new Error('Changed baseline');
    }
    await this.confirm(root, 1, restored);
    hilog.info(0, 'CoreProbe', 'trial.restored');
    if (failedAt) {
      this.stage = failedAt;
      throw new Error('Candidate failed verification');
    }
    this.enter('done');
  }

  async run(root: string, revision: number): Promise<void> {
    if (!bridge.serviceLab || !root || !this.active()) {
      throw new Error('Trial unavailable');
    }
    claimEngine();
    let client: CoreClient | undefined;
    let opened = false;
    try {
      client = new CoreClient();
      this.enter('hello');
      if (!healthy(await client.hello(['proxy.groups']), ['created', 'initialized', 'configured'])) {
        throw new Error('Engine is not idle');
      }
      this.enter('journal');
      const baseline = await this.journal(root, 'open', revision);
      opened = true;
      if (baseline !== 'stage' && baseline !== 'restore' && baseline !== 'recover') {
        throw new Error('Invalid journal');
      }
      hilog.info(0, 'CoreProbe', 'trial.handoff');
      this.enter('init');
      await initialize(client, root + '/profile-runtime/trial');
      await this.exercise(client, root, baseline);
    } catch {
      hilog.error(0, 'CoreProbe', 'trial.failed.%{public}s', this.stage);
      throw new Error('Configuration trial failed');
    } finally {
      const uncertain = client?.disconnected;
      try {
        client?.close();
      } finally {
        if (opened && await this.journal(root, 'close', 0) !== 'ok') {
          throw new Error('Journal release failed');
        }
      }
      if (!uncertain) {
        releaseEngine();
      }
    }
  }
}
