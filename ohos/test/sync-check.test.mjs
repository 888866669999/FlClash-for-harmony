import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { projectionPaths } from '../flutter/projection-sources.mjs';

const CLI = fileURLToPath(new URL('../sync-check.mjs', import.meta.url));
const AUTHOR = 'Sync Fixture';
const EMAIL = 'fixture@example.test';
const PRISM = 'plugins/prism_ui';
const PINS = {
  concord: { base: 'c0'.repeat(20), candidate: 'c1'.repeat(20) },
  prism: { base: 'd0'.repeat(20), candidate: 'd1'.repeat(20) },
};
const GIT_ENV = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))),
  GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
  GIT_AUTHOR_NAME: AUTHOR, GIT_AUTHOR_EMAIL: EMAIL,
  GIT_COMMITTER_NAME: AUTHOR, GIT_COMMITTER_EMAIL: EMAIL,
};
const GITMODULES = [
  '[submodule "concord"]', '\tpath = concord', '\turl = https://example.test/concord.git',
  `[submodule "${PRISM}"]`, `\tpath = ${PRISM}`, '\turl = https://example.test/prism_ui.git', '',
].join('\n');

function git(repo, args, input = '', extraEnv = {}) {
  return execFileSync('git', args, {
    cwd: repo, env: { ...GIT_ENV, ...extraEnv }, encoding: 'utf8', input,
  }).trim();
}

function setGitlink(repo, path, sha, env = {}) {
  git(repo, ['update-index', '--add', '--cacheinfo', `160000,${sha},${path}`], '', env);
}

function setFile(repo, path, content, env = {}) {
  const blob = git(repo, ['hash-object', '-w', '--stdin'], content, env);
  git(repo, ['update-index', '--add', '--cacheinfo', `100644,${blob},${path}`], '', env);
}

function candidateCommit(repo, base, name, mutate) {
  const env = { GIT_INDEX_FILE: join(repo, '.git', `fixture-${name}.index`) };
  git(repo, ['read-tree', base], '', env);
  mutate(env);
  const tree = git(repo, ['write-tree'], '', env);
  return git(repo, ['commit-tree', tree, '-p', base, '-m', `fixture: ${name}`]);
}

function commitHead(repo, message) {
  git(repo, ['commit', '--quiet', '--no-verify', '-m', message]);
  return git(repo, ['rev-parse', 'HEAD']);
}

async function buildFixture(repo) {
  git(repo, ['init', '--quiet', '--initial-branch=main', '--object-format=sha1', '--template=']);
  await writeFile(join(repo, '.gitmodules'), GITMODULES, 'utf8');
  git(repo, ['add', '--', '.gitmodules']);
  setGitlink(repo, 'concord', PINS.concord.base);
  setGitlink(repo, PRISM, PINS.prism.base);
  const base = commitHead(repo, 'fixture: base');
  for (const path of ['concord', PRISM]) await mkdir(join(repo, ...path.split('/')), { recursive: true });
  git(repo, ['switch', '--quiet', '-c', 'harmony/next']);
  await mkdir(join(repo, 'ohos'));
  await writeFile(join(repo, 'ohos', 'README.md'), 'maintenance\n', 'utf8');
  git(repo, ['add', '--', 'ohos/README.md']);
  const local = commitHead(repo, 'fixture: maintenance');
  const core = candidateCommit(repo, base, 'core', env => {
    setGitlink(repo, 'concord', PINS.concord.candidate, env);
  });
  const ui = candidateCommit(repo, base, 'ui', env => {
    setFile(repo, 'lib/views/profiles/profiles.dart', 'candidate\n', env);
    setGitlink(repo, PRISM, PINS.prism.candidate, env);
  });
  const classified = candidateCommit(repo, base, 'classified', env => {
    setFile(repo, 'arb/intl_en.arb', '{"title":"candidate"}\n', env);
    setFile(repo, 'test/sync/example_test.dart', 'test\n', env);
    setFile(repo, '文档/同步 说明.md', 'candidate\n', env);
  });
  const common = candidateCommit(repo, base, 'common', env => {
    for (const path of ['lib/common/javascript.dart', 'lib/common/mitm_network.dart', 'lib/common/dialog.dart']) {
      setFile(repo, path, 'changed\n', env);
    }
  });
  const gitmodules = candidateCommit(repo, base, 'gitmodules', env => {
    setFile(repo, '.gitmodules', `${GITMODULES}# changed\n`, env);
  });
  const ohos = candidateCommit(repo, base, 'ohos', env => {
    setFile(repo, 'ohos/新增.md', 'candidate\n', env);
  });
  const extraGitlink = candidateCommit(repo, base, 'extra-gitlink', env => {
    setGitlink(repo, 'third_party/extra', 'e0'.repeat(20), env);
  });
  const invalidGitlinks = [
    ['concord', 'missing'], [PRISM, 'missing'],
    ['concord', 'file'], [PRISM, 'file'],
  ].map(([path, kind]) => candidateCommit(repo, base, `${kind}-${path.replaceAll('/', '-')}`, env => {
    if (kind === 'missing') git(repo, ['update-index', '--force-remove', path], '', env);
    else setFile(repo, path, 'not a gitlink\n', env);
  }));
  const tree = git(repo, ['rev-parse', `${base}^{tree}`]);
  const unrelated = git(repo, ['commit-tree', tree, '-m', 'fixture: unrelated']);
  return { base, local, core, ui, classified, common, gitmodules, ohos, extraGitlink, invalidGitlinks, unrelated };
}

function invoke(repo, args) {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    cwd: repo, env: GIT_ENV, encoding: 'utf8',
  });
  assert.equal(result.error, undefined, result.error?.message);
  return result;
}

function succeed(repo, args) {
  const result = invoke(repo, args);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout);
}

function denied(repo, args) {
  const result = invoke(repo, args);
  assert.equal(result.status, 1, `unexpected result: ${args.join(' ')}`);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^Sync check stopped:/);
  return result.stderr.trim();
}

function expectedPins(concord = PINS.concord.base, prism = PINS.prism.base) {
  return {
    concord: { base: PINS.concord.base, candidate: concord, local: PINS.concord.base },
    [PRISM]: { base: PINS.prism.base, candidate: prism, local: PINS.prism.base },
  };
}

function expectResult(result, expected) {
  assert.deepEqual(
    Object.keys(result).sort(),
    ['base', 'candidate', 'changed', 'checks', 'local', 'pins', 'status', 'unmapped'],
  );
  assert.equal(result.base, expected.base);
  assert.equal(result.candidate, expected.candidate);
  assert.equal(result.local, expected.local);
  assert.equal(result.status, expected.status);
  assert(Array.isArray(result.changed) && result.changed.every(item => typeof item === 'string'));
  assert.deepEqual([...result.changed].sort(), [...expected.changed].sort());
  assert(Array.isArray(result.checks) && result.checks.every(item => typeof item === 'string'));
  assert.deepEqual([...result.checks].sort(), [...expected.checks].sort());
  assert(Array.isArray(result.unmapped) && result.unmapped.every(item => typeof item === 'string'));
  assert.deepEqual([...result.unmapped].sort(), [...expected.unmapped].sort());
  assert.deepEqual(result.pins, expected.pins);
}

function snapshot(repo) {
  return [
    git(repo, ['symbolic-ref', 'HEAD']),
    git(repo, ['for-each-ref', '--format=%(refname) %(objectname)']),
    git(repo, ['ls-files', '--stage']),
    git(repo, ['status', '--porcelain=v1', '--untracked-files=all']),
  ].join('\n--\n');
}

let repo;
let fx;
test.before(async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flclash-sync-check-'));
  try {
    GIT_ENV.GIT_CONFIG_GLOBAL = join(dir, '.git', 'empty-config');
    fx = await buildFixture(dir);
    repo = dir;
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
});
test.after(async () => {
  if (repo) await rm(repo, { recursive: true, force: true });
});

test('base equal candidate is current and defaults local to maintenance HEAD', () => {
  const result = succeed(repo, [fx.base, fx.base]);
  expectResult(result, {
    base: fx.base, candidate: fx.base, local: fx.local, status: 'current',
    changed: [], checks: [], unmapped: [], pins: expectedPins(),
  });
});

test('concord gitlink change is exact, read-only, and keeps local at baseline', () => {
  const before = snapshot(repo);
  const result = succeed(repo, [fx.base, fx.core, fx.local]);
  assert.equal(snapshot(repo), before);
  expectResult(result, {
    base: fx.base, candidate: fx.core, local: fx.local, status: 'review', changed: ['concord'],
    checks: ['core', 'profiles', 'lifecycle', 'build'], unmapped: [],
    pins: expectedPins(PINS.concord.candidate),
  });
});

test('profile UI and prism gitlink changes report exact checks with default local', () => {
  const result = succeed(repo, [fx.base, fx.ui]);
  expectResult(result, {
    base: fx.base, candidate: fx.ui, local: fx.local, status: 'review',
    changed: ['lib/views/profiles/profiles.dart', PRISM],
    checks: ['profiles', 'ui', 'build'], unmapped: [],
    pins: expectedPins(PINS.concord.base, PINS.prism.candidate),
  });
});

test('resources, tests, and unmapped files report exact fields and preserve names', () => {
  const result = succeed(repo, [fx.base, fx.classified, fx.local]);
  expectResult(result, {
    base: fx.base, candidate: fx.classified, local: fx.local, status: 'review',
    changed: ['arb/intl_en.arb', 'test/sync/example_test.dart', '文档/同步 说明.md'],
    checks: ['resources', 'tests'], unmapped: ['文档/同步 说明.md'], pins: expectedPins(),
  });
});

test('shared Flutter code can change profile, lifecycle and UI behavior', () => {
  expectResult(succeed(repo, [fx.base, fx.common]), {
    base: fx.base, candidate: fx.common, local: fx.local, status: 'review',
    changed: ['lib/common/javascript.dart', 'lib/common/mitm_network.dart', 'lib/common/dialog.dart'],
    checks: ['profiles', 'lifecycle', 'ui'], unmapped: [], pins: expectedPins(),
  });
});

const editorChecks = ['profiles', 'ui', 'build'];
const fontChecks = ['ui', 'build'];
for (const [index, [path, checks]] of [
  ['lib/pages/editor.dart', ['profiles', 'ui']],
  ['lib/pages/editor_find_panel.dart', ['profiles', 'ui']],
  ['plugins/code_forge/lib/code_forge/code_area/renderer.dart', editorChecks],
  ['plugins/native/lib/editor.dart', editorChecks],
  ['plugins/native/lib/src/rust/api/editor.dart', editorChecks],
  ['plugins/native/rust/src/api/editor.rs', editorChecks],
  ['plugins/native/rust/src/editor/folds.rs', editorChecks],
  ['lib/common/system_fonts.dart', ['ui']],
  ['lib/manager/app_manager.dart', ['lifecycle', 'ui']],
  ['lib/manager/theme_manager.dart', ['lifecycle', 'ui']],
  ['lib/manager/core_manager.dart', ['core', 'profiles', 'lifecycle']],
  ['plugins/native/lib/src/rust/api/fonts.dart', fontChecks],
  ['plugins/native/rust/src/api/fonts.rs', fontChecks],
  ['plugins/native/rust/src/fonts/mod.rs', fontChecks],
  ['plugins/native/rust/src/api/editorial.rs', ['build']],
  ['plugins/native/rust/src/fonts_backup/mod.rs', ['build']],
].entries()) {
  test(`a single upstream change selects the right checks: ${path}`, () => {
    const candidate = candidateCommit(repo, fx.base, `path-${index}`, env => {
      setFile(repo, path, 'candidate\n', env);
    });
    expectResult(succeed(repo, [fx.base, candidate]), {
      base: fx.base, candidate, local: fx.local, status: 'review', changed: [path],
      checks, unmapped: [], pins: expectedPins(),
    });
  });
}

test('upstream cannot claim injected sources, including case variants and directory entries', () => {
  const before = snapshot(repo);
  const paths = [...projectionPaths].filter(path => !path.startsWith(PRISM + '/'));
  paths.push('Lib/Common/OHOS_Picker.dart', 'lib/core/ohos_observation.dart/child');
  for (const [i, path] of paths.entries()) {
    const commit = candidateCommit(repo, fx.base, 'collision-' + i, env => setFile(repo, path, 'candidate\n', env));
    const conflict = path.replace(/\/child$/, '');
    assert.equal(denied(repo, [fx.base, commit]), 'Sync check stopped: upstream owns ' + conflict);
    if (i === 0) assert.equal(denied(repo, [commit, commit, commit]), 'Sync check stopped: upstream owns ' + conflict);
  }
  assert.equal(snapshot(repo), before);
});

test('framework edits and similarly named files still follow the normal review rules', () => {
  const changed = ['lib/core/controller.dart', 'lib/providers/actions/setup.dart', 'lib/providers/actions/common.dart',
    'lib/common/ohos_picker_helpers.dart', 'lib/core/vpn/vpn_port_test.dart', 'plugins/native/rust/src/ohos_fonts.rs'];
  const candidate = candidateCommit(repo, fx.base, 'neighbors', env => {
    for (const path of changed) setFile(repo, path, 'candidate\n', env);
  });
  expectResult(succeed(repo, [fx.base, candidate]), {
    base: fx.base, candidate, local: fx.local, status: 'review', changed,
    checks: ['core', 'lifecycle', 'profiles', 'ui', 'build'], unmapped: ['lib/common/ohos_picker_helpers.dart'],
    pins: expectedPins(),
  });
});

test('rejects ohos, .gitmodules, unexpected gitlinks, and invalid expected pins', () => {
  const before = snapshot(repo);
  denied(repo, [fx.base, fx.ohos, fx.local]);
  denied(repo, [fx.base, fx.gitmodules, fx.local]);
  denied(repo, [fx.base, fx.extraGitlink, fx.local]);
  for (const candidate of fx.invalidGitlinks) denied(repo, [fx.base, candidate, fx.local]);
  assert.equal(snapshot(repo), before);
});

test('rejects short, non-canonical, non-ancestor, and diverged-local commits', () => {
  const cases = [
    [fx.base.slice(0, 12), fx.core, fx.local],
    [fx.base, fx.core.slice(0, 12), fx.local],
    [fx.base, fx.core, fx.local.slice(0, 12)],
    [fx.base, fx.core.toUpperCase(), fx.local],
    [fx.base, 'main', fx.local],
    [fx.core, fx.base, fx.local],
    [fx.ui, fx.classified, fx.local],
    [fx.base, fx.unrelated, fx.local],
    [fx.base, fx.core, fx.core],
    [fx.base, fx.ui, fx.ui],
  ];
  for (const args of cases) denied(repo, args);
});
