import { execFileSync } from 'node:child_process';
import { projectionPaths } from './flutter/projection-sources.mjs';

const links = ['concord', 'plugins/prism_ui'];
const profileLinks = /^lib\/common\/(link|protocol)\.dart$/;
const preferences = /^lib\/common\/preferences(_store)?\.dart$/;
const nativeLinks = /^plugins\/native\/(lib\/(src\/rust\/api\/)?link\.dart|rust\/src\/(api|window)\/link\.rs)$/;
const windowInputs = /^lib\/(common\/(app_ports|tray|window)|models\/(common|config))\.dart$/;
const nativeWindow = /^plugins\/native\/(lib\/(src\/rust\/api\/)?window\.dart|rust\/src\/(api\/window|window\/(mod|linux|unsupported|(macos|windows)\/mod))\.rs)$/;
const appUpdate = /^lib\/common\/app_update\.dart$/;
const labels = /^lib\/common\/(app_localizations|l10n_labels)\.dart$/;
const editorPlugin = /^plugins\/(code_forge\/|native\/(lib\/(src\/rust\/api\/)?editor\.dart$|rust\/src\/(editor\/|api\/editor\.rs$)))/;
const rules = [
  ['core', /^(concord$|lib\/(core\/|manager\/core_manager\.dart$|models\/(generated\/)?core[.]))/],
  ['core', /^lib\/providers\/(core|actions\/(common|proxies))\.dart$/],
  ['profiles', /^(concord$|lib\/(database\/|models\/|providers\/|views\/profiles\/|features\/(editor|form)\/))/],
  ['profiles', /^lib\/(common\/(cidr|common|javascript|recipe|path|picker|proxy(_index)?|yaml(_writer)?)|manager\/core_manager|enum\/enum|state)\.dart$/],
  ['profiles', /^lib\/pages\/editor(_\w+)?\.dart$/],
  ['profiles', preferences],
  ['profiles', profileLinks],
  ['profiles', nativeLinks],
  ['profiles', editorPlugin],
  ['lifecycle', /^(concord$|android\/|lib\/(core\/|manager\/|providers\/|(application|bootstrap|main|state)\.dart$))/],
  ['lifecycle', /^lib\/common\/(boot_guard|mitm_network|network|system(_dns)?|task(_mesh|_pool)?)\.dart$/],
  ['lifecycle', preferences],
  ['lifecycle', profileLinks],
  ['lifecycle', nativeLinks],
  ['lifecycle', windowInputs],
  ['lifecycle', nativeWindow],
  ['lifecycle', appUpdate],
  ['lifecycle', /^lib\/(pages\/(home|scan)|plugins\/app|views\/config\/general)\.dart$/],
  ['lifecycle', /^lib\/(features\/connection\/tracker_clock|views\/dashboard\/widgets\/memory_trend|widgets\/active_polling)\.dart$/],
  ['resources', /^(pubspec\.yaml$|arb\/|assets\/|lib\/(common\/constant\.dart$|l10n\/))/],
  ['resources', /^(l10n\.yaml|shaders\/flag_globe\.frag)$/],
  ['resources', labels],
  ['ui', /^(plugins\/prism_ui$|lib\/(views|widgets|providers|features|pages|ui)\/)/],
  ['ui', /^lib\/(common\/(dialog|keyboard|layout|num|picker|recipe|system_fonts)|enum\/enum|models\/profile|state)\.dart$/],
  ['ui', /^lib\/(application|bootstrap|main|manager\/((app|hotkey|theme|window)_manager|held_escape_guard))\.dart$/],
  ['ui', /^plugins\/dynamic_color\/lib\//],
  ['ui', windowInputs],
  ['ui', nativeWindow],
  ['ui', appUpdate],
  ['ui', labels],
  ['ui', editorPlugin],
  ['ui', /^plugins\/native\/(lib\/src\/rust\/api\/fonts\.dart$|rust\/src\/(fonts\/|api\/fonts\.rs$))/],
  ['build', /^(concord$|plugins\/|pubspec\.(yaml|lock)$|l10n\.yaml$|\.github\/|tool\/|setup\.dart$|\.fvmrc$)/],
  ['tests', /^test\//],
];

function git(...args) {
  const bytes = execFileSync('git', [
    '--no-lazy-fetch', '--no-replace-objects', '--no-optional-locks', ...args,
  ], { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024 });
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
}

function snapshot(commit, upstream) {
  const pins = {};
  let modules;
  for (const entry of git('ls-tree', '-rtz', '--full-tree', commit).split('\0')) {
    if (!entry) continue;
    const split = entry.indexOf('\t');
    const path = entry.slice(split + 1);
    const [mode, type, oid] = entry.slice(0, split).split(' ');
    if (upstream && /^ohos$/i.test(path)) throw new Error('upstream owns ohos');
    if (upstream && projectionPaths.has(path.toLowerCase())) throw new Error('upstream owns ' + path);
    if (path === '.gitmodules' && mode === '100644') modules = oid;
    if (mode === '160000') {
      if (type !== 'commit' || !links.includes(path)) throw new Error('unexpected gitlink');
      pins[path] = oid;
    }
  }
  if (!modules || links.some(path => !pins[path])) throw new Error('incomplete submodule layout');
  return { pins, modules };
}

function inspect([base, candidate, local]) {
  local ??= git('rev-parse', '--verify', 'HEAD').trim();
  const trees = new Map();
  for (const id of new Set([base, candidate, local])) {
    if (!/^[0-9a-f]{40}$/.test(id) || git('cat-file', '-t', id).trim() !== 'commit') {
      throw new Error('expected a full commit ID');
    }
    if (id !== base) git('merge-base', '--is-ancestor', base, id);
    trees.set(id, snapshot(id, id === base || id === candidate));
  }
  const start = trees.get(base);
  const next = trees.get(candidate);
  const host = trees.get(local);
  if (start.modules !== next.modules || start.modules !== host.modules) {
    throw new Error('review .gitmodules before integrating');
  }
  const pins = {};
  for (const path of links) {
    if (host.pins[path] !== start.pins[path]) throw new Error('maintenance gitlink differs from baseline');
    pins[path] = { base: start.pins[path], candidate: next.pins[path], local: host.pins[path] };
  }
  const changed = git('diff', '--name-only', '-z', '--no-renames', '--no-relative', '--no-ext-diff',
    '--no-textconv', '--no-color', '--ignore-submodules=none', base, candidate, '--').split('\0').filter(Boolean);
  const checks = new Set();
  const unmapped = [];
  for (const path of changed) {
    const matches = rules.filter(([, pattern]) => pattern.test(path));
    if (!matches.length) unmapped.push(path);
    for (const [key] of matches) checks.add(key);
  }
  return {
    base, candidate, local, status: base === candidate ? 'current' : 'review',
    pins, checks: [...checks], changed, unmapped,
  };
}

try {
  const args = process.argv.slice(2);
  if (args.length < 2 || args.length > 3) throw new Error('usage: node ohos/sync-check.mjs BASE CANDIDATE [LOCAL]');
  process.stdout.write(JSON.stringify(inspect(args), null, 2) + '\n');
} catch (error) {
  const reason = error.code !== undefined || error.status !== undefined || error instanceof TypeError
    ? 'Git could not verify both histories or read their trees. Check Git, commit IDs and clone depth.'
    : error.message;
  process.stderr.write(`Sync check stopped: ${reason}\n`);
  process.exitCode = 1;
}
