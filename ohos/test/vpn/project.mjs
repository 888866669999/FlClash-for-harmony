const core = 'lib/core/controller.dart';
const setup = 'lib/providers/actions/setup.dart';
const common = 'lib/providers/actions/common.dart';

export function prepareDevice(read, write, adapt) {
  const insert = (source, anchor, code) => {
    const parts = source.split(anchor);
    if (parts.length !== 2) throw new Error('Review upstream manual VPN entry: ' + anchor);
    return parts[0] + code + anchor + parts[1];
  };
  const controller = insert(adapt(core, read(core)), "import 'ohos_backend.dart';",
    "import 'system_check.dart' as device;\n");
  write(core, insert(controller, '  static Future<void> ensureHomeDir()',
    '  Future<void> checkSystemVpn(bool Function() valid, Future<bool> Function() restore) =>\n      device.checkSystemVpn(_backend as HarmonyBackend, valid, restore);\n\n'));
  write(setup, insert(adapt(setup, read(setup)), '  void observeService() {', read('ohos/test/vpn/manual.dart.in') + '\n'));
  write(common, insert(adapt(common, read(common)), '    final running = !ref.read(isStartProvider);',
    `    if (system.isOhos) {
      unawaited(globalState.safeRun(ref.read(setupActionProvider.notifier).checkSystemTunnel));
      return;
    }
`));
  write('lib/core/system_check.dart', read('ohos/test/vpn/system_check.dart').replaceAll("'../../flutter/", "'"));
  write('lib/core/vpn/vpn_port.dart', read('ohos/flutter/vpn/vpn_port.dart'));
}

export function deviceHost(copy, write, dependencies) {
  const dest = 'entry/src/main/ets';
  copy('ohos/flutter/EntryAbility.ets', dest + '/entryability/SharedEntry.ets');
  copy('ohos/flutter/vpn/EntryAbility.ets', dest + '/entryability/EntryAbility.ets');
  copy('ohos/flutter/Documents.ets', dest + '/entryability/Documents.ets');
  for (const name of ['CoreVpnExtensionAbility', 'SystemEndpoint']) {
    copy('ohos/flutter/vpn/' + name + '.ets', dest + '/extension/' + name + '.ets');
  }
  copy('ohos/entry/src/main/ets/extension/ProbeConfig.ets', dest + '/extension/ProbeConfig.ets');
  const name = 'libflclash_vpn.so';
  const dir = 'native/' + name;
  copy('ohos/flutter/vpn/index.d.ts', dir + '/index.d.ts');
  write(dir + '/oh-package.json5', JSON.stringify({ name, version: '1.0.0', types: './index.d.ts' }));
  dependencies[name] = 'file:../' + dir;
}
