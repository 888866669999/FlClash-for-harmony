import 'package:file_picker/file_picker.dart';
import 'package:fl_clash/models/profile.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import '../flutter/ohos_picker.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  final messenger =
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
  const documents = MethodChannel('org.flclash.harmony/documents');
  final bytes = Uint8List.fromList([0, 10, 13, 255]);
  late List<MethodCall> calls;
  Object? response;

  setUp(() {
    final previous = FilePickerPlatform.instance;
    calls = [];
    response = null;
    registerHarmonyPicker();
    messenger.setMockMethodCallHandler(documents, (call) async {
      calls.add(call);
      final result = response;
      if (result is PlatformException) throw result;
      return result;
    });
    addTearDown(() {
      messenger.setMockMethodCallHandler(documents, null);
      FilePickerPlatform.instance = previous;
    });
  });

  test(
    'open exposes the selected bytes without inventing a file path',
    () async {
      const name = '规则 #1.yaml';
      response = {'name': name, 'bytes': bytes};
      final file = (await FilePicker.pickFile())!;
      expect(calls.single.method, 'open');
      expect(file.name, name);
      expect(file.path, isNull);
      expect(file.uri.pathSegments, [name]);
      expect(file.lengthSync(), bytes.length);
      expect(await file.length(), bytes.length);
      expect(await file.readAsBytes(), bytes);
      expect(await file.xFile.readAsBytes(), bytes);
      expect(await file.readAsByteStream().single, bytes);
    },
  );

  test('save delegates the entire write to the selected document', () async {
    const name = 'config.yaml';
    const uri = 'file://docs/Documents/config.yaml';
    response = uri;
    expect(
      await FilePicker.saveFile(fileName: name, bytes: bytes),
      Uri.parse(uri),
    );
    expect(calls.single.method, 'save');
    expect(calls.single.arguments, {'name': name, 'bytes': bytes});
  });

  test('only the suggested profile name changes on export', () async {
    const cases = {
      '本地/工作': '本地_工作.yaml',
      r'订阅\备用.YmL': '订阅_备用.YmL',
      'a:b*c?d"e<f>g|h.YAML': 'a_b_c_d_e_f_g_h.YAML',
      'a\x00\n\t\x7fb': 'a_b.yaml',
      '../目录/配置.yml': '_.._目录_配置.yml',
      '***': '_.yaml',
      'NUL': '_NUL.yaml',
      'com1.yaml': '_com1.yaml',
      'COM10 #1 👨‍👩‍👧‍👦 cafe\u0301.YML': 'COM10 #1 👨‍👩‍👧‍👦 cafe\u0301.YML',
    };
    const uri = 'file://docs/Documents/selected.yaml';
    response = uri;
    for (final entry in cases.entries) {
      final profile = Profile(
        id: 7,
        label: entry.key,
        autoUpdateDuration: const Duration(hours: 1),
      );
      final name = harmonyProfileExportName(profile.exportFileName);
      expect(
        await FilePicker.saveFile(fileName: name, bytes: bytes),
        Uri.parse(uri),
      );
      expect(calls.last.method, 'save');
      expect(calls.last.arguments, {'name': entry.value, 'bytes': bytes});
      expect(profile.realLabel, entry.key);
      expect(profile.fileName, '7.yaml');
    }
    expect(calls, hasLength(cases.length));
  });

  test('cancel does not create a document or retry', () async {
    expect(await FilePicker.pickFile(), isNull);
    expect(
      await FilePicker.saveFile(fileName: 'test.yaml', bytes: bytes),
      isNull,
    );
    expect(calls.map((call) => call.method), ['open', 'save']);
  });

  test(
    'preserves native errors instead of treating a failure as cancel',
    () async {
      response = PlatformException(code: 'busy');
      await expectLater(
        FilePicker.pickFile(),
        throwsA(isA<PlatformException>().having((e) => e.code, 'code', 'busy')),
      );
    },
  );

  test('rejects malformed names in both directions', () async {
    for (final name in [
      '',
      ' ',
      '.',
      '..',
      'a/b',
      r'a\b',
      'a\x00',
      'a\n',
      'a/b.yaml',
      r'a\b.YmL',
      'a\x00b.yaml',
      '../backup.zip',
    ]) {
      response = {'name': name, 'bytes': bytes};
      await expectLater(FilePicker.pickFile(), throwsFormatException);
      await expectLater(
        FilePicker.saveFile(fileName: name, bytes: bytes),
        throwsArgumentError,
      );
    }
    expect(calls.every((call) => call.method == 'open'), isTrue);
  });

  test(
    'rejects invalid data and never opens unsupported filtered pickers',
    () async {
      response = {'name': 'a', 'bytes': 'not bytes'};
      await expectLater(FilePicker.pickFile(), throwsFormatException);
      await expectLater(
        FilePicker.pickFile(type: FileType.image),
        throwsUnsupportedError,
      );
      expect(calls, hasLength(1));
    },
  );
}
