import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { backupEdits, backupView } from '../flutter/backup-projection.mjs';

const action = 'lib/providers/actions/backup.dart';
const database = 'lib/database/backup.dart';
const source = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8').replaceAll('\r\n', '\n');

function render(path, ordinary) {
  let dart = source(path);
  for (const [before, after, count = 1] of backupEdits[path]) {
    const parts = dart.split(before);
    assert.equal(count, 1);
    assert.equal(parts.length, 2, path + ': expected one occurrence of ' + before);
    dart = parts.join(after(ordinary));
  }
  return dart;
}

function section(text, start, end) {
  const first = text.indexOf(start);
  const last = end ? text.indexOf(end, first + start.length) : text.length;
  assert.ok(first >= 0 && last > first, start);
  return text.slice(first, last);
}

test('only ordinary packages change the three upstream restore sources', () => {
  assert.equal(backupView, 'lib/views/backup_and_restore.dart');
  assert.deepEqual(Object.keys(backupEdits).sort(), [database, action, backupView]);
  for (const path of Object.keys(backupEdits)) {
    assert.equal(render(path, false), source(path));
    assert.notEqual(render(path, true), source(path));
  }
});

test('local restore guards the picker once before dispatching a path or bytes', () => {
  assert.match(source('ohos/flutter/ohos_picker.dart'), /Future<Uint8List> readAsBytes\(\) async => _bytes;/);
  assert.match(source('lib/common/picker.dart'), /Future<Uint8List> readBytes\(\) \{\s*return readAsBytes\(\);/);
  const original = source(backupView);
  const view = render(backupView, true);
  const local = section(view, '  Future<void> _restoreOnLocal()', '  void _handleChange');
  assert.match(local, /await _pickRestoreOption\(\);\s*if \(option == null \|\| !mounted\) return;\s*final file = await globalState\.safeRun\(picker\.pickerFile\);\s*if \(file == null \|\| !mounted\) return;/);
  assert.equal(local.match(/picker\.pickerFile/g).length, 1);
  assert.match(local, /final path = file\.path;\s*if \(path == null\) \{\s*await _runRestore\(\(action\) => action\.restoreBytes\(option, file\.readBytes\)\);\s*return;\s*\}\s*await _restore\(option, \(_\) async => path\);/);
  assert.equal(section(view, '  void _handleChange'), section(original, '  void _handleChange'));
  assert.doesNotMatch(local, /dialogs\.|\bFile\(|writeAsBytes|\.uri|\.xFile|\.name/);
});

test('local and WebDAV use one loading and success path; all exports and WebDAV callbacks stay upstream', () => {
  const view = render(backupView, true);
  const original = source(backupView);
  const shared = text => [
    section(text, "import 'dart:async';", '  Future<void> _restore('),
    section(text, '  Future<RestoreOption?> _pickRestoreOption()', '  Future<void> _restoreOnLocal()'),
  ];
  assert.deepEqual(shared(view), shared(original));
  assert.match(view, /return _runRestore\(\(action\) => action\.restore\(option, fetch\)\);/);
  assert.match(view, /return _run\(\s*title: appLocalizations\.restore,\s*successMessage: appLocalizations\.restoreSuccess,\s*task: \(\) => task\(ref\.read\(backupActionProvider\.notifier\)\),/);
});

test('path cancellation and byte reads converge before restoreTask with identical apply, consent and cleanup', () => {
  const original = source(action);
  const provider = render(action, true);
  assert.match(provider, /final path = await fetch\(join\(workDir, 'download\.zip'\)\);\s*return path == null \? null : RestoreSource\.file\(path\);/);
  assert.match(provider, /return _restore\(option, \(_\) async => RestoreSource\.memory\(await readBytes\(\)\)\);/);
  assert.match(provider, /return _withWorkDir\(\(workDir\) async \{\s*final source = await fetch\(workDir\);\s*if \(source == null\) \{\s*return false;/);
  assert.equal(provider.match(/await restoreTask\(/g).length, 1);
  assert.match(provider, /await restoreTask\(\(\s*source: source,\s*stagingDirPath: stagingDirPath,\s*includeIconSets: option == RestoreOption\.all,/);
  const rest = text => section(text, '      final stagingDirPath =');
  assert.equal(rest(provider), rest(original).replace('          archivePath: archivePath,', '          source: source,'));
  assert.doesNotMatch(section(provider, '  Future<bool> restore(', '  Future<bool> _withWorkDir('), /write|File\(|ZipDecoder/);
});

test('the isolate switches only the input stream, retaining every validation and staged write', () => {
  const original = source(database);
  const db = render(database, true);
  assert.match(db, /RestoreSource\.memory\(Uint8List bytes\) : _path = null, _bytes = bytes;/);
  assert.match(db, /return bytes == null \? InputFileStream\(_path!\) : InputMemoryStream\(bytes\);/);
  assert.match(db, /return compute\(_restoreTask, request\);/);
  assert.match(db, /return _readBackupArchive\(\s*source: RestoreSource\.file\(archivePath\),/);
  assert.match(db, /return _readBackupArchive\(\s*source: request\.source,\s*stagingDirPath: request\.stagingDirPath,\s*includeIconSets: request\.includeIconSets,/);
  assert.match(db, /await _extract\(source, stagingDirPath\);/);
  assert.equal(db.match(/ZipDecoder\(\)/g).length, 1);
  assert.match(db, /final input = source\.open\(\);\s*try \{\s*final Archive archive;\s*try \{\s*archive = ZipDecoder\(\)\.decodeStream\(input\);/);
  const unchanged = text => [
    section(text, 'Future<void> backupTask(', 'Future<MigrationData> restoreTask('),
    section(text, 'Future<void> writeBackupArchive(', '  bool includeIconSets = true,'),
    section(text, '  final configFile =', 'Future<void> _extract('),
    section(text, '    final Archive archive;'),
  ];
  assert.deepEqual(unchanged(db), unchanged(original));
  assert.doesNotMatch(db, /writeAsBytes|decodeBytes|extractArchiveToDisk/);
});
