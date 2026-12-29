const shortcuts = `class HarmonyInputShortcuts extends ConsumerWidget {
  const HarmonyInputShortcuts({super.key, required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final desktop = ref.watch(harmonyDesktopProvider);
    return Shortcuts(
      shortcuts: desktop
          ? const {
              SingleActivator(
                LogicalKeyboardKey.keyW,
                control: true,
                includeRepeats: false,
              ): CloseWindowIntent(),
              SingleActivator(
                LogicalKeyboardKey.escape,
                includeRepeats: false,
              ): EscapeBackIntent(),
            }
          : const {},
      child: Actions(
        actions: desktop
            ? {
                CloseWindowIntent: CallbackAction<CloseWindowIntent>(
                  onInvoke: (_) =>
                      ref.read(systemActionProvider.notifier).handleClose(false),
                ),
                EscapeBackIntent: CallbackAction<EscapeBackIntent>(
                  onInvoke: (_) =>
                      globalState.navigatorKey.currentState?.maybePop(),
                ),
              }
            : const {},
        child: child,
      ),
    );
  }
}`;

function splitOnce(source, anchor, label) {
  const parts = source.split(anchor);
  if (parts.length !== 2) {
    throw new Error('lib/application.dart: expected one ' + label + ' anchor, found ' + (parts.length - 1));
  }
  return parts;
}

export function projectHarmonyInput(source, { ordinary = false } = {}) {
  if (!ordinary) return source;
  if (source.includes('HarmonyInputShortcuts')) {
    throw new Error('lib/application.dart: Harmony input projection is already applied');
  }
  const network = "import 'package:fl_clash/common/ohos_network.dart';";
  const manager = 'Widget buildManagerStack({';
  const start = '  if (system.isOhos) {\n    return AppEnvManager(';
  const end = '  final platformApp = isDesktop';
  const [prefix, branch] = splitOnce(source, start, 'OHOS manager');
  const [stack, rest] = splitOnce(branch, end, 'platform manager');
  const imports = splitOnce(prefix, network, 'OHOS network import').join(network + `
import 'package:fl_clash/common/ohos_window.dart' show harmonyDesktopProvider;
import 'package:fl_clash/models/common.dart' show CloseWindowIntent, EscapeBackIntent;`);
  const header = splitOnce(imports, manager, 'manager declaration').join(shortcuts + '\n\n' + manager);
  const child = '          onConnectivityChanged: onConnectivityChanged,\n          child: ';
  const wrapped = splitOnce(stack, child + 'child,', 'OHOS connectivity child')
    .join(child + 'HarmonyInputShortcuts(child: child),');
  return header + start + wrapped + end + rest;
}
