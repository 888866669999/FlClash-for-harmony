import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const { HARMONY_CLI_HOME, DEVECO_SDK_HOME } = process.env;
assert(HARMONY_CLI_HOME || DEVECO_SDK_HOME, 'Set HARMONY_CLI_HOME or DEVECO_SDK_HOME');
const sdk = HARMONY_CLI_HOME ? resolve(HARMONY_CLI_HOME, 'sdk') : DEVECO_SDK_HOME;
const ts = createRequire(import.meta.url)(resolve(sdk,
  'default/openharmony/ets/build-tools/ets-loader/node_modules/typescript'));

export function compile(name) {
  const url = name instanceof URL ? name : new URL(`../entry/src/main/ets/${name}.ets`, import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(url, 'utf8'), {
    fileName: `${url.pathname}.ts`,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 },
  });
  return Function('exports', 'require', 'canIUse', 'setTimeout', 'clearTimeout', '$r', outputText);
}
