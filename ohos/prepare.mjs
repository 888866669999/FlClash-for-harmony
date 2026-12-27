import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { abi, targets } from './abi.mjs';

const project = fileURLToPath(new URL('.', import.meta.url));
const root = dirname(project);
const resources = 'entry/src/main/resources/';
const read = name => readFileSync(join(root, name), 'utf8');
const output = name => {
  const file = join(project, name);
  mkdirSync(dirname(file), { recursive: true });
  return file;
};
const app = JSON.parse(read('ohos/AppScope/app.json5')).app;
const version = read('pubspec.yaml').match(/^version:\s*(\S+)\s*$/m)?.[1];
if (version !== app.versionName + '+' + app.versionCode) {
  throw new Error('Update AppScope/app.json5 to match pubspec.yaml before building.');
}
const revision = Number(read('lib/common/constant.dart').match(/^const disclaimerVersion = (\d+);/m)?.[1]);
if (!Number.isSafeInteger(revision) || revision < 1) throw new Error('Missing disclaimer version');
const sections = ['Software', 'Usage', 'Responsibility', 'ThirdParty', 'Warranty',
  'Liability', 'Privacy', 'License', 'Changes', 'Accept'];
const actions = ['agree', 'exit', 'confirm', 'cancel', 'back', 'retry', 'rename', 'save'];
const keys = ['disclaimer', 'disclaimerDesc', 'disclaimerNoServiceStatement',
  'disclaimerRestateTitle', 'disclaimerRestateTip', 'disclaimerRestateHint', 'disclaimerRestateMismatch',
  ...sections.flatMap(s => ['disclaimer' + s + 'Title', 'disclaimer' + s + 'Content']), ...actions];
for (const [lang, dir] of [['en', 'base'], ['zh', 'zh']]) {
  const arb = JSON.parse(read('arb/intl_' + lang + '.arb'));
  const string = keys.map(name => {
    const value = arb[name];
    if (typeof value !== 'string' || !value.length) throw new Error(lang + ': missing ' + name);
    return { name, value };
  });
  writeFileSync(output(resources + dir + '/element/terms.json'), JSON.stringify({ string }, null, 2) + '\n');
}
const integer = [{ name: 'disclaimer_version', value: revision }];
writeFileSync(output(resources + 'base/element/revision.json'), JSON.stringify({ integer }, null, 2) + '\n');
copyFileSync(join(root, 'android/app/src/main/ic_launcher-playstore.png'),
  output('AppScope/resources/base/media/app_icon.png'));
copyFileSync(join(root, 'assets/images/icon.png'), output(resources + 'base/media/glyph.png'));
const observer = process.env.FLCLASH_SERVICE_LAB === '1' ? 'NetworkMonitor' : 'UnavailableNetwork';
writeFileSync(output('entry/src/main/ets/extension/ServiceNetwork.ets'),
  `export { NetworkMonitor } from './${observer}';\n`);
for (const name of ['libconcord.so', 'libflclash_bridge.so']) {
  copyFileSync(join(root, 'build/ohos', abi, name), output(join('entry/libs', abi, name)));
  for (const other of targets.keys()) {
    if (other !== abi) rmSync(join(project, 'entry/libs', other, name), { force: true });
  }
}
