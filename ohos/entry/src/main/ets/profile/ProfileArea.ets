import { common, contextConstant } from '@kit.AbilityKit';

export function protectedProfileRoot(context: common.Context | undefined): string {
  if (!context || context.area !== contextConstant.AreaMode.EL2) {
    throw new Error('Missing application context');
  }
  const initial = context.filesDir;
  const protectedContext = context.createAreaModeContext(contextConstant.AreaMode.EL4);
  const root = protectedContext.filesDir;
  if (protectedContext.area !== contextConstant.AreaMode.EL4 || context.area !== contextConstant.AreaMode.EL2 ||
    context.filesDir !== initial || !initial || root === initial || !root.startsWith('/') || !root.endsWith('/files')) {
    throw new Error('Protected profile storage unavailable');
  }
  return root;
}
