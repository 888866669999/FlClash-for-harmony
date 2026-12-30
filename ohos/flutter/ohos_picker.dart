import 'package:file_picker/file_picker.dart';
import 'package:flutter/services.dart';
import 'package:image_picker/image_picker.dart' show XFile;

const _channel = MethodChannel('org.flclash.harmony/documents');
const _maxBytes = 32 * 1024 * 1024;

String harmonyProfileExportName(String suggestion) {
  final name = suggestion.replaceAll(
    RegExp(r'[<>:"/\\|?*\x00-\x1f\x7f-\x9f\u2028\u2029]+'),
    '_',
  );
  final reserved = RegExp(
    r'^(con|prn|aux|nul|com[1-9]|lpt[1-9])( *\.|$)',
    caseSensitive: false,
  );
  return name.startsWith('.') || reserved.hasMatch(name) ? '_$name' : name;
}

bool _validName(String name) =>
    name.trim().isNotEmpty &&
    name != '.' &&
    name != '..' &&
    !name.contains(RegExp(r'[/\\\x00-\x1f]'));

void registerHarmonyPicker() {
  FilePickerPlatform.instance = _HarmonyPicker();
}

final class _PickedDocument extends PlatformFile {
  _PickedDocument(this.name, this._bytes);

  @override
  final String name;
  final Uint8List _bytes;

  @override
  Uri get uri => Uri(scheme: 'document', pathSegments: [name]);

  @override
  XFile get xFile => XFile.fromData(_bytes, name: name);

  @override
  int lengthSync() => _bytes.length;

  @override
  Future<int> length() async => _bytes.length;

  @override
  Future<Uint8List> readAsBytes() async => _bytes;

  @override
  Stream<Uint8List> readAsByteStream() => Stream.value(_bytes);
}

final class _HarmonyPicker extends FilePickerPlatform {
  @override
  Future<PlatformFile?> pickFile({
    String? dialogTitle,
    String? initialDirectory,
    FileType type = FileType.any,
    List<String>? allowedExtensions,
    Function(FilePickerStatus)? onFileLoading,
    int compressionQuality = 0,
    AndroidOptions androidOptions = const AndroidOptions(),
    DarwinOptions darwinOptions = const DarwinOptions(),
    WindowsOptions windowsOptions = const WindowsOptions(),
    LinuxOptions linuxOptions = const LinuxOptions(),
    WebOptions webOptions = const WebOptions(),
  }) async {
    if (type != FileType.any || allowedExtensions != null) {
      throw UnsupportedError('Filtered document selection');
    }
    final result = await _channel.invokeMapMethod<String, Object?>('open');
    if (result == null) return null;
    final name = result['name'];
    final bytes = result['bytes'];
    if (name is! String ||
        !_validName(name) ||
        bytes is! Uint8List ||
        bytes.length > _maxBytes) {
      throw const FormatException('Invalid document');
    }
    return _PickedDocument(name, bytes);
  }

  @override
  Future<Uri?> saveFile({
    required String fileName,
    required Uint8List bytes,
    required String mimeType,
    String? dialogTitle,
    String? initialDirectory,
    List<String>? allowedExtensions,
    Function(FilePickerStatus)? onFileSaving,
    WindowsOptions windowsOptions = const WindowsOptions(),
    LinuxOptions linuxOptions = const LinuxOptions(),
    WebOptions webOptions = const WebOptions(),
  }) async {
    if (!_validName(fileName)) throw ArgumentError('Invalid file name');
    if (bytes.length > _maxBytes) throw ArgumentError('Document too large');
    if (allowedExtensions != null) throw UnsupportedError('Filtered save');
    final uri = await _channel.invokeMethod<String>('save', {
      'name': fileName,
      'bytes': bytes,
    });
    return uri == null ? null : Uri.parse(uri);
  }
}
