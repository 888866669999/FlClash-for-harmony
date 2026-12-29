import { systemDateTime } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import bridge from 'libflclash_bridge.so';
import { verifyState } from '../extension/Configuration';
import { CoreObservation } from '../extension/CoreObservation';
import { CoreClient } from '../extension/CoreClient';
import { EngineCheck } from '../extension/EngineCheck';
import { LocalService } from '../extension/LocalService';
import { Lease } from '../service/TunnelCoordinator';

interface StatsParams {
  view: string;
}

interface Counters {
  icmpEcho: number;
  rxPackets: number;
  rxDropped: number;
  txErrors: number;
}

interface Stats {
  tun: Counters;
}

const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function counters(client: CoreClient, lease: Lease): Promise<Counters> {
  const params: StatsParams = { view: 'detail' };
  const result = await client.call('core.stats', params) as Stats;
  const tun = result.tun;
  if (!lease.active() || !tun || !Number.isSafeInteger(tun.rxPackets) || tun.rxPackets < 0 ||
    !Number.isSafeInteger(tun.icmpEcho) || tun.icmpEcho < 0 || tun.rxDropped !== 0 || tun.txErrors !== 0) {
    throw new Error('Invalid loopback counters');
  }
  return tun;
}

async function echo(client: CoreClient, lease: Lease): Promise<number> {
  const before = await counters(client, lease);
  const start = systemDateTime.getUptime(systemDateTime.TimeType.STARTUP, true);
  await client.checkLoopback();
  const elapsed = systemDateTime.getUptime(systemDateTime.TimeType.STARTUP, true) - start;
  if (!lease.active() || elapsed <= 0) {
    throw new Error('Interrupted echo');
  }
  const after = await counters(client, lease);
  if (after.rxPackets !== before.rxPackets + 1 || after.icmpEcho !== before.icmpEcho + 1) {
    throw new Error('Missing loopback packet');
  }
  hilog.info(0, 'OwnerLab', 'owner.echo');
  return Math.ceil(elapsed / 1000000);
}

async function hold(client: CoreClient, lease: Lease): Promise<void> {
  const first = await echo(client, lease);
  await verifyState(client, 'running');
  await lease.hold(first, () => echo(client, lease));
}

export function serve(params: string, exit: (ok: boolean) => void): void {
  const parts = params.split('|');
  const directory = parts[0];
  if (!bridge.serviceLab || !bridge.emulatorBuild || parts.length !== 3 || !directory.startsWith('/') ||
    !directory.endsWith('/files') || directory.includes('/../') || !idPattern.test(parts[1]) ||
    !idPattern.test(parts[2]) || parts[1] === parts[2]) {
    throw new Error('Invalid owner launch');
  }
  const service: LocalService = new LocalService(directory, parts[1], parts[2], () => {
    service.close().then(exit);
  }, (lease: Lease) => new EngineCheck(lease.active, lease, hold).run(directory), false, new CoreObservation());
  hilog.info(0, 'OwnerLab', 'owner.ready');
}
