export const windowSources = {
  'plugins/prism_ui/lib/ohos_input.dart': 'ohos/flutter/ohos_input.dart',
  'lib/common/ohos_input.dart': () => "export 'package:prism_ui/ohos_input.dart';\n",
  'lib/common/ohos_window.dart': 'ohos/flutter/ohos_window.dart',
};

const sharedSources = {
  ...windowSources,
  'lib/common/ohos_picker.dart': 'ohos/flutter/ohos_picker.dart',
  'lib/core/ohos_backend.dart': 'ohos/flutter/ohos_backend.dart',
  'lib/core/ohos_tunnel.dart': 'ohos/flutter/ohos_tunnel.dart',
};

const ordinarySources = {
  'lib/core/ohos_resource_host.dart': 'ohos/flutter/ohos_resource_host.dart',
  'lib/common/ohos_network.dart': 'ohos/flutter/ohos_network.dart',
  'lib/common/ohos_profile_qr.dart': 'ohos/flutter/ohos_profile_qr.dart.in',
  'lib/common/ohos_public_links.dart': 'ohos/flutter/ohos_public_links.dart.in',
  'plugins/native/rust/ohos_fonts.rs': 'ohos/flutter/ohos_fonts.rs',
};

const ownerSources = {
  'lib/owner_lab.dart': 'ohos/test/owner/main.dart.in',
  'lib/owner_manager.dart': 'ohos/test/owner/manager.dart.in',
  'lib/core/ohos_observation.dart': 'ohos/flutter/ohos_observation.dart',
  'lib/core/ohos_dashboard.dart': 'ohos/flutter/ohos_dashboard.dart',
};

export const vpnCheckPaths = new Set(['lib/core/system_check.dart', 'lib/core/vpn/vpn_port.dart']);

const modeSources = {
  '': ordinarySources,
  'tunnel-lab': { 'lib/tunnel_lab.dart': 'ohos/test/tunnel/main.dart.in' },
  'owner-lab': ownerSources,
  'vpn-owner': { ...ownerSources, 'lib/vpn_owner.dart': 'ohos/test/owner/vpn.dart.in' },
  'vpn-check': {},
};

export const projectionPaths = new Set([
  ...Object.keys(sharedSources), ...Object.values(modeSources).flatMap(Object.keys), ...vpnCheckPaths,
]);

export function projectionSources(mode = '') {
  if (!Object.hasOwn(modeSources, mode)) throw new Error('Unknown projection mode: ' + mode);
  return { ...sharedSources, ...modeSources[mode] };
}
