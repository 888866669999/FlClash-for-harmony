import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { adapt } from '../flutter/project.mjs';

const source = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const general = 'lib/views/config/general.dart';
const ordinary = { ordinary: true };

test('ordinary startup skips auto-run and location checks and ignores suspend while stopped', () => {
  const setup = 'lib/providers/actions/setup.dart';
  const boot = 'lib/bootstrap.dart';
  const actions = adapt(setup, source(setup), ordinary);
  assert.match(actions, /autoRun = !system\.isOhos && ref\.read\(appSettingProvider\)\.autoRun;/);
  assert.match(actions, /void syncSuspend\(\) [^]*?if \(latest == null \|\| !latest\.running\) return;/);
  assert.match(adapt(boot, source(boot), ordinary),
    /if \(!system\.isOhos\)\s+unawaited\(_container\.read\(locationPermissionsProvider\.notifier\)\.refresh\(\)\);/);
  assert.match(source('lib/providers/state/system.dart'), /return excludeSSIDs\.contains\(currentSSID\);/);
});

test('only ordinary settings disable auto-run and on-demand without exposing system auto-launch', () => {
  const before = source(general);
  assert.equal(adapt(general, before), before);
  const after = adapt(general, before, ordinary);
  assert.match(after, /if \(system\.isDesktop \|\| system\.isAndroid\)\s+_appSettingToggle\(\s+title: \(l\) => l\.autoLaunch,/);
  assert.equal(after, before
    .replace(/_appSettingToggle\(\s+title: \(l\) => l\.autoRun,[^]*?\n      \),/,
      'ListItem.toggle(\n        title: Text(appLocalizations.autoRun),\n        value: false,\n      ),')
    .replace('widget: const OnDemandView(),', 'enabled: false,\n        widget: const OnDemandView(),')
    .replace('footer: appLocalizations.autoRunDesc,', `footer: appLocalizations.failedItem(
              '\${appLocalizations.autoRun} / \${appLocalizations.onDemand}',
              appLocalizations.serviceUnavailable,
            ),`));
});
