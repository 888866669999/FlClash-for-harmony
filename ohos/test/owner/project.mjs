import { projectOwnerClient } from '../../flutter/owner-projection.mjs';

export function ownerHost(copy, write, dependencies, vpn = false) {
  projectOwnerClient(copy, write, dependencies);
  const dest = 'entry/src/main/ets';
  const launcher = vpn ? 'ohos/flutter/vpn/VpnOwnerLauncher.ets' : 'ohos/test/owner/ChildLauncher.ets';
  copy(launcher, dest + '/entryability/OwnerLauncher.ets');
  if (vpn) copy('ohos/flutter/vpn/VpnOwnerAbility.ets', dest + '/extension/CoreVpnExtensionAbility.ets');
  const child = vpn ? [] : ['CoreOwner', 'LoopbackOwner'];
  for (const name of ['EntryAbility', ...child]) {
    copy('ohos/test/owner/' + name + '.ets', dest + '/entryability/' + name + '.ets');
  }
  const network = vpn ? ['NetworkMonitor', 'NetworkSnapshot'] : ['UnavailableNetwork'];
  for (const name of ['LocalService', 'EngineCheck', 'CoreClient', 'Configuration', 'ConnectionProof',
    'LabSelector', 'ProxyGroups', 'ServiceClient', 'SystemTunnel', 'PlatformHost', 'ProbeConfig', ...network]) {
    const file = dest + '/extension/' + name + '.ets';
    copy('ohos/' + file, file);
  }
  write(dest + '/extension/ServiceNetwork.ets', "export { NetworkMonitor } from './" + network[0] + "';\n");
  copy('ohos/flutter/vpn/CoreObservation.ets', dest + '/extension/CoreObservation.ets');
  const bridge = 'libflclash_bridge.so';
  copy('ohos/native/types/libflclash_bridge', 'native/' + bridge);
  dependencies[bridge] = 'file:../native/' + bridge;
}
