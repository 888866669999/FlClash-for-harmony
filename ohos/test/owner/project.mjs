export function ownerHost(copy, write, dependencies, vpn = false) {
  const dest = 'entry/src/main/ets';
  const launcher = vpn ? 'ohos/flutter/vpn/VpnOwnerLauncher.ets' : 'ohos/test/owner/ChildLauncher.ets';
  copy(launcher, dest + '/entryability/OwnerLauncher.ets');
  if (vpn) copy('ohos/flutter/vpn/VpnOwnerAbility.ets', dest + '/extension/CoreVpnExtensionAbility.ets');
  const child = vpn ? [] : ['CoreOwner', 'LoopbackOwner'];
  for (const name of ['EntryAbility', 'OwnerLink', ...child]) {
    copy('ohos/test/owner/' + name + '.ets', dest + '/entryability/' + name + '.ets');
  }
  for (const name of ['ControlProtocol', 'TunnelCoordinator', 'TunnelSnapshot']) {
    const file = dest + '/service/' + name + '.ets';
    copy('ohos/' + file, file);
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
  const name = 'libflclash_client.so';
  const dir = 'native/' + name;
  copy('ohos/test/owner/types/index.d.ts', dir + '/index.d.ts');
  write(dir + '/oh-package.json5', JSON.stringify({ name, version: '1.0.0', types: './index.d.ts' }));
  dependencies[name] = 'file:../' + dir;
}
