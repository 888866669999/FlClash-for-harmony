import { HvigorNode, HvigorPlugin } from '@ohos/hvigor';
import { hapTasks, OhosHapContext, OhosPluginId } from '@ohos/hvigor-ohos-plugin';

const serviceNetwork: HvigorPlugin = {
  pluginId: 'flclash.service.network',
  apply(node: HvigorNode) {
    const context = node.getContext(OhosPluginId.OHOS_HAP_PLUGIN) as OhosHapContext;
    const manifest = context.getModuleJsonOpt();
    const permissions = manifest.module.requestPermissions ?? [];
    const name = 'ohos.permission.GET_NETWORK_INFO';
    if (!permissions.some(permission => permission.name === name)) {
      permissions.push({ name });
      manifest.module.requestPermissions = permissions;
      context.setModuleJsonOpt(manifest);
    }
  }
};

export default {
  system: hapTasks,
  plugins: process.env.FLCLASH_SERVICE_LAB === '1' ? [serviceNetwork] : []
};
