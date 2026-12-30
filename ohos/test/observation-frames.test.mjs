import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const compiler = process.platform === 'win32' ? 'g++.exe' : process.platform === 'linux' ? 'c++' : null;
const probe = compiler && spawnSync(compiler, ['--version'], { encoding: 'utf8', windowsHide: true });
const source = fileURLToPath(new URL('./owner/observation_frames_test.cpp', import.meta.url));
const include = fileURLToPath(new URL('../native/', import.meta.url));
const skip = !compiler ? `requires Windows g++.exe or Linux c++, host is ${process.platform}` :
  probe.error?.code === 'ENOENT' ? `missing ${compiler}` : false;

test('Reader and Outbox host boundaries', { skip }, () => {
  assert(compiler);
  assert.ifError(probe.error);
  assert.equal(probe.status, 0, probe.stderr || probe.stdout);
  const directory = mkdtempSync(join(tmpdir(), 'flclash-observation-frames-'));
  try {
    const executable = join(directory, process.platform === 'win32' ? 'observation_frames_test.exe' : 'observation_frames_test');
    const compiled = spawnSync(compiler, [
      '-std=c++17', '-UNDEBUG', '-Wall', '-Wextra', '-Werror', '-I' + include, source, '-o', executable,
    ], { cwd: directory, encoding: 'utf8', windowsHide: true, timeout: 60000 });
    assert.ifError(compiled.error);
    assert.equal(compiled.status, 0, compiled.stderr || compiled.stdout);
    const run = spawnSync(executable, [], {
      cwd: directory, encoding: 'utf8', windowsHide: true, timeout: 30000,
    });
    assert.ifError(run.error);
    assert.equal(run.status, 0, run.stderr || run.stdout);
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
  }
});
