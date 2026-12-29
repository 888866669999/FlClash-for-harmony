import 'dart:ffi';

import 'package:ffi/ffi.dart';

final class _ConcordOhosHost extends Struct {
  external Pointer<Void> context;
  external Pointer<NativeFunction<Bool Function(Pointer<Void>, Int32)>> protect;
  external Pointer<NativeFunction<Void Function(Pointer<Void>)>> release;
}

void installResourceHost(DynamicLibrary library) {
  final install = library
      .lookupFunction<
        Int32 Function(Pointer<_ConcordOhosHost>),
        int Function(Pointer<_ConcordOhosHost>)
      >('concord_set_platform_host');
  // Concord copies this zeroed host. A null pointer would disable sockets instead.
  final host = calloc<_ConcordOhosHost>();
  try {
    if (install(host) != 0) {
      throw StateError('Concord resource host registration failed');
    }
  } finally {
    calloc.free(host);
  }
}
