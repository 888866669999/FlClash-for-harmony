import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { test } from 'node:test';
import { stripVTControlCharacters } from 'node:util';

const rejection = 'AOT requires the ordinary ARM64 Developer app.';
const pwsh = process.platform === 'win32' && (process.env.PATH ?? '').split(delimiter)
  .map(dir => dir.replaceAll('"', '')).filter(dir => isAbsolute(dir) && dir[1] === ':')
  .map(dir => join(dir, 'pwsh.exe')).find(existsSync);

function checkRejection(t, files, executable, args, flags = {}, expected = rejection) {
  const root = mkdtempSync(join(tmpdir(), 'flclash-aot-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const cwd = join(root, 'work');
  const cli = join(cwd, 'cli');
  const flutter = join(cwd, 'cpf');
  // Both entry points derive output paths from the script location, not just cwd.
  mkdirSync(join(cwd, 'ohos/flutter'), { recursive: true });
  mkdirSync(join(cli, 'sdk/default'), { recursive: true });
  writeFileSync(join(cli, 'sdk/default/sdk-pkg.json'), '{"data":{"apiVersion":"25"}}');
  mkdirSync(flutter);
  for (const file of files) {
    copyFileSync(new URL('../' + file, import.meta.url), join(cwd, 'ohos', file));
  }
  const before = readdirSync(cwd, { recursive: true }).sort();
  const result = spawnSync(executable, args, {
    cwd, encoding: 'utf8', windowsHide: true, timeout: 15000,
    env: {
      SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
      TEMP: root, TMP: root, USERPROFILE: root, HOME: root, PATH: cli,
      POWERSHELL_TELEMETRY_OPTOUT: '1', POWERSHELL_UPDATECHECK: 'Off', NO_COLOR: '1',
      HARMONY_CLI_HOME: cli, CPF_FLUTTER_ROOT: flutter, OHOS_SDK_NATIVE: cli,
      CARGO_NET_OFFLINE: 'true', ...flags,
    },
  });
  assert.ifError(result.error);
  assert.deepEqual(readdirSync(cwd, { recursive: true }).sort(), before);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout, '');
  // A diagnostic can also quote a source line containing the same message.
  const lines = stripVTControlCharacters(result.stderr).split(/\r?\n/);
  assert.ok(lines.some(line => line.trimEnd().endsWith(expected)), result.stderr);
}

test('the default ABI accepts ordinary AOT and reaches the SDK gate', { skip: !pwsh }, t => {
  checkRejection(t, ['flutter/build.ps1'], pwsh, [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-File', 'ohos/flutter/build.ps1',
    '-Tools', 'cli', '-Flutter', 'cpf', '-Offline', '-Aot',
  ], {}, 'Expected HarmonyOS API 26.');
});

for (const options of [
  ['-VpnOwnerCheck'],
  ['-Abi', 'x86_64'],
  ['-Abi', 'x86_64', '-OwnerLab'],
  ['-Abi', 'x86_64', '-TunnelLab'],
  ['-Abi', 'arm64-v8a', '-OwnerLab'],
  ['-Abi', 'arm64-v8a', '-TunnelLab'],
  ['-Abi', 'arm64-v8a', '-VpnCheck'],
  ['-Abi', 'arm64-v8a', '-VpnOwnerCheck'],
]) {
  const label = options.join(' ');
  test('build.ps1 rejects -Aot with ' + label, { skip: pwsh ? false : 'requires Windows with pwsh' }, t => {
    checkRejection(t, ['flutter/build.ps1'], pwsh, [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-File', 'ohos/flutter/build.ps1',
      '-Tools', 'cli', '-Flutter', 'cpf', '-Offline', '-Aot', ...options,
    ]);
  });
}

for (const [abi, flags] of [
  ['x86_64', {}],
  ['arm64-v8a', { FLCLASH_SERVICE_LAB: '1' }],
  ['arm64-v8a', { FLCLASH_CONCORD_ONLY: '0' }],
  ['arm64-v8a', { FLCLASH_FLUTTER_NATIVE: '0' }],
]) {
  const label = [abi, ...Object.entries(flags).map(pair => pair.join('='))].join(' with ');
  test('build-native rejects AOT for ' + label, t => {
    checkRejection(t, ['build-native.mjs', 'abi.mjs'], process.execPath, ['ohos/build-native.mjs', abi], {
      FLCLASH_OHOS_AOT: '1', FLCLASH_SERVICE_LAB: '0', FLCLASH_CONCORD_ONLY: '1', FLCLASH_FLUTTER_NATIVE: '1',
      ...flags,
    });
  });
}
