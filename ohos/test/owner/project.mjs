export function ownerHost(copy, write, dependencies) {
  const dest = 'entry/src/main/ets';
  for (const name of ['EntryAbility', 'OwnerLink', 'CoreOwner', 'LoopbackOwner']) {
    copy('ohos/test/owner/' + name + '.ets', dest + '/entryability/' + name + '.ets');
  }
  for (const name of ['ControlProtocol', 'TunnelCoordinator', 'TunnelSnapshot']) {
    const file = dest + '/service/' + name + '.ets';
    copy('ohos/' + file, file);
  }
  for (const name of ['LocalService', 'EngineCheck', 'CoreClient', 'Configuration', 'ConnectionProof',
    'LabSelector', 'ProxyGroups', 'ServiceClient', 'SystemTunnel', 'PlatformHost', 'ProbeConfig', 'UnavailableNetwork']) {
    const file = dest + '/extension/' + name + '.ets';
    copy('ohos/' + file, file);
  }
  write(dest + '/extension/ServiceNetwork.ets', "export { NetworkMonitor } from './UnavailableNetwork';\n");
  const bridge = 'libflclash_bridge.so';
  copy('ohos/native/types/libflclash_bridge', 'native/' + bridge);
  dependencies[bridge] = 'file:../native/' + bridge;
  const name = 'libflclash_client.so';
  const dir = 'native/' + name;
  copy('ohos/test/owner/types/index.d.ts', dir + '/index.d.ts');
  write(dir + '/oh-package.json5', JSON.stringify({ name, version: '1.0.0', types: './index.d.ts' }));
  dependencies[name] = 'file:../' + dir;
}
