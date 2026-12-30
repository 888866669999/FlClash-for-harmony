const ordinaryOnly = (before, after) => [before, ordinary => ordinary ? after : before];

export const backupView = 'lib/views/backup_and_restore.dart';

export const backupEdits = {
  [backupView]: [
    ordinaryOnly('  Future<void> _restore(RestoreOption option, BackupFetch fetch) {',
      `  Future<void> _restore(RestoreOption option, BackupFetch fetch) {
    return _runRestore((action) => action.restore(option, fetch));
  }

  Future<void> _runRestore(Future<bool> Function(BackupAction) task) {`),
    ordinaryOnly(`      task: () =>
          ref.read(backupActionProvider.notifier).restore(option, fetch),`,
      '      task: () => task(ref.read(backupActionProvider.notifier)),'),
    ordinaryOnly(`    final file = await picker.pickerFile();
    final path = file?.path;
    if (path == null || !mounted) return;
    await _restore(option, (_) async => path);`,
      `    final file = await globalState.safeRun(picker.pickerFile);
    if (file == null || !mounted) return;
    final path = file.path;
    if (path == null) {
      await _runRestore((action) => action.restoreBytes(option, file.readBytes));
      return;
    }
    await _restore(option, (_) async => path);`),
  ],
  'lib/providers/actions/backup.dart': [
    ordinaryOnly(`  Future<bool> restore(RestoreOption option, BackupFetch fetch) {
    return _withWorkDir((workDir) async {
      final archivePath = await fetch(join(workDir, 'download.zip'));
      if (archivePath == null) {`,
      `  Future<bool> restore(RestoreOption option, BackupFetch fetch) {
    return _restore(option, (workDir) async {
      final path = await fetch(join(workDir, 'download.zip'));
      return path == null ? null : RestoreSource.file(path);
    });
  }

  Future<bool> restoreBytes(
    RestoreOption option,
    Future<Uint8List> Function() readBytes,
  ) {
    return _restore(option, (_) async => RestoreSource.memory(await readBytes()));
  }

  Future<bool> _restore(
    RestoreOption option,
    Future<RestoreSource?> Function(String workDir) fetch,
  ) {
    return _withWorkDir((workDir) async {
      final source = await fetch(workDir);
      if (source == null) {`),
    ordinaryOnly(`        data = await restoreTask((
          archivePath: archivePath,`,
      `        data = await restoreTask((
          source: source,`),
  ],
  'lib/database/backup.dart': [
    ordinaryOnly(`typedef RestoreArchiveRequest = ({
  String archivePath,`,
      `final class RestoreSource {
  const RestoreSource.file(String path) : _path = path, _bytes = null;
  const RestoreSource.memory(Uint8List bytes) : _path = null, _bytes = bytes;

  final String? _path;
  final Uint8List? _bytes;

  InputStream open() {
    final bytes = _bytes;
    return bytes == null ? InputFileStream(_path!) : InputMemoryStream(bytes);
  }
}

typedef RestoreArchiveRequest = ({
  RestoreSource source,`),
    ordinaryOnly(`  return readBackupArchive(
    archivePath: request.archivePath,`,
      `  return _readBackupArchive(
    source: request.source,`),
    ordinaryOnly('  await _extract(archivePath, stagingDirPath);',
      `  return _readBackupArchive(
    source: RestoreSource.file(archivePath),
    stagingDirPath: stagingDirPath,
    includeIconSets: includeIconSets,
  );
}

Future<MigrationData> _readBackupArchive({
  required RestoreSource source,
  required String stagingDirPath,
  required bool includeIconSets,
}) async {
  await _extract(source, stagingDirPath);`),
    ordinaryOnly(`Future<void> _extract(String archivePath, String stagingDirPath) async {
  await Directory(stagingDirPath).create(recursive: true);
  final input = InputFileStream(archivePath);`,
      `Future<void> _extract(RestoreSource source, String stagingDirPath) async {
  await Directory(stagingDirPath).create(recursive: true);
  final input = source.open();`),
  ],
};
