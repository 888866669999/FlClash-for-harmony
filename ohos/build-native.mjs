import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { abi, arch } from './abi.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const core = join(root, 'concord');
const target = arch + '-unknown-linux-ohos';
const clangTarget = arch + '-linux-ohos';
const machine = arch === 'aarch64' ? 'AArch64' : 'Advanced Micro Devices X86-64';
const out = join(root, 'build', 'ohos', abi);
const lab = process.env.FLCLASH_SERVICE_LAB === '1';
const aot = process.env.FLCLASH_OHOS_AOT === '1';
if (aot && (lab || arch !== 'aarch64' || process.env.FLCLASH_CONCORD_ONLY !== '1' ||
    process.env.FLCLASH_FLUTTER_NATIVE !== '1')) throw new Error('AOT requires the ordinary ARM64 Developer app.');
const labSources = lab ? ['ohos/native/service_stream.cpp', 'ohos/native/control_socket.cpp',
  'ohos/native/control_bridge.cpp', 'ohos/native/observation_port.cpp', 'ohos/native/service_socket_guard.cpp', 'ohos/native/service_probe.cpp',
  'ohos/native/network_socket.cpp', 'ohos/native/dns_address.cpp'] : [];
const library = 'libconcord.so';
const bridge = 'libflclash_bridge.so';
const exportsNeeded = [
  'concord_open', 'concord_init_dart_api',
  'concord_start', 'concord_set_platform_host', 'concord_open_callback', 'concord_send',
  'concord_close', 'concord_adopt_fd', 'concord_listen', 'concord_listen_stop',
];

function readPin(file, pattern) {
  const value = readFileSync(join(root, file), 'utf8').match(pattern)?.[1];
  if (!value) throw new Error('Could not read version from ' + file);
  return value;
}

function checkElf(readelf, file, soname, dependencies, { exports = [], imports = [], exact = false }) {
  const bytes = readFileSync(file);
  if (soname === bridge) {
    if (!bytes.includes('exportProfile\0')) throw new Error('Missing profile export for ' + abi);
    for (const method of ['listenControl', 'exchangeControl', 'readControlResult', 'openServiceStream',
      'openObservationStream', 'profileTrial',
      'openSocketGuard', 'closeSocketGuard', 'socketGuardDrained', 'checkSocketBatch', 'prepareAlternateProxy',
      'checkServiceProxy', 'checkServiceDelay', 'dnsAddress', 'replyObservation']) {
      if (bytes.includes(method + '\0') !== lab) {
        throw new Error('Unexpected ServiceLab variant for ' + abi + ': ' + method);
      }
    }
  }
  for (const directory of [homedir(), resolve(root), resolve(process.env.OHOS_SDK_NATIVE)]) {
    if (bytes.includes(directory) || bytes.includes(directory.replaceAll('\\', '/'))) {
      throw new Error(soname + ' contains a local build path.');
    }
  }
  const text = execFileSync(readelf, ['-h', '-d', '-W', '--dyn-syms', file], { encoding: 'utf8' });
  const needed = new Set(Array.from(text.matchAll(/\(NEEDED\).*?\[([^\]]+)\]/g), m => m[1]));
  const defined = new Set();
  const imported = new Set();
  for (const [, index, name] of text.matchAll(/\bFUNC\s+GLOBAL\s+DEFAULT\s+(UND|\d+)\s+(\w+)$/gm)) {
    (index === 'UND' ? imported : defined).add(name);
  }
  if (!/Class:\s+ELF64\b/.test(text) || text.match(/Machine:\s+([^\r\n]+)/)?.[1].trim() !== machine ||
      !/Type:\s+DYN\b/.test(text) || text.match(/\(SONAME\).*?\[([^\]]+)\]/)?.[1] !== soname) {
    throw new Error('Expected a shared library for ' + abi + ' named ' + soname);
  }
  for (const dependency of dependencies) {
    if (!needed.has(dependency)) throw new Error(soname + ' does not link ' + dependency);
  }
  if (exact && needed.size !== dependencies.length) throw new Error(soname + ' links unexpected libraries: ' + [...needed]);
  for (const symbol of exports) {
    if (!defined.has(symbol)) throw new Error(soname + ' does not export ' + symbol);
  }
  for (const symbol of imports) {
    if (!imported.has(symbol)) throw new Error(soname + ' does not import ' + symbol);
  }
  console.log(soname + ': ELF64 ' + arch + '; needs ' + [...needed].join(', '));
}

function buildFlutterNative(env, readelf) {
  const rust = readPin('plugins/native/rust/rust-toolchain.toml', /^channel\s*=\s*"(\d+\.\d+\.\d+)"/m);
  const work = join(root, 'build/ohos-flutter', arch === 'aarch64' ? 'arm64' : 'x64');
  const targetDir = join(work, 'build/native');
  const library = 'libnative.so';
  const flags = [env.CARGO_ENCODED_RUSTFLAGS, '-Clink-arg=-Wl,-soname,' + library,
    '-Clink-arg=-Wl,-z,defs', '-Clink-arg=-Wl,-z,max-page-size=16384'];
  execFileSync('cargo.exe', ['+' + rust, 'rustc', '--locked', '--lib', '--release', '--crate-type', 'cdylib',
    '--target', target, '--target-dir', targetDir], {
    cwd: join(work, 'plugins/native/rust'), stdio: 'inherit',
    env: { ...env, RUSTUP_TOOLCHAIN: rust, CARGO_ENCODED_RUSTFLAGS: flags.join('\x1f') },
  });
  const symbols = ['frb_get_rust_content_hash', 'frb_init_frb_dart_api_dl', 'store_dart_post_cobject',
    'frb_pde_ffi_dispatcher_primary', 'frb_pde_ffi_dispatcher_sync'];
  for (const operation of ['increment', 'decrement']) {
    for (const type of ['RopeBridge', 'RopeUpload']) {
      symbols.push('frbgen_native_rust_arc_' + operation +
        '_strong_count_RustOpaque_flutter_rust_bridgefor_generatedRustAutoOpaqueInner' + type);
    }
  }
  const fonts = ['Create', 'Destroy', 'GetFamilyCount', 'GetFamilyName', 'DestroyFamilyName'];
  checkElf(readelf, join(targetDir, target, 'release', library), library, ['libc.so', 'libnative_drawing.so'], {
    exports: symbols, imports: fonts.map(name => 'OH_Drawing_FontMgr' + name), exact: true,
  });
}

function build() {
  if (process.platform !== 'win32') throw new Error('This build targets the Windows OHOS SDK.');
  if (!process.env.OHOS_SDK_NATIVE) throw new Error('Set OHOS_SDK_NATIVE to the SDK native directory.');
  if (!existsSync(join(core, 'bins/ohos/Cargo.toml'))) throw new Error('Initialize the concord submodule first.');
  const sdk = resolve(process.env.OHOS_SDK_NATIVE).replaceAll('\\', '/');
  const bin = sdk + '/llvm/bin';
  const cmake = sdk + '/build-tools/cmake/bin';
  const sysroot = sdk + '/sysroot';
  const toolchain = sdk + '/build/cmake/ohos.toolchain.cmake';
  const clang = bin + '/clang.exe';
  const readelf = bin + '/llvm-readelf.exe';
  const strip = bin + '/llvm-strip.exe';
  for (const file of [clang, readelf, strip, toolchain, bin + '/libclang.dll', bin + '/clang++.exe',
    bin + '/llvm-ar.exe', cmake + '/cmake.exe', cmake + '/ninja.exe',
    sysroot + '/usr/include/napi/native_api.h', sysroot + '/usr/include/asset/asset_api.h']) {
    if (!existsSync(file)) throw new Error('Missing SDK file: ' + file);
  }
  const rust = readPin('concord/rust-toolchain.toml', /^channel\s*=\s*"(\d+\.\d+\.\d+)"/m);
  const version = readPin('pubspec.yaml', /^version:\s*([0-9A-Za-z.-]+)(?:\+\S+)?\s*$/m);
  const prefix = target.replaceAll('-', '_');
  const flags = ['--target=' + clangTarget, '--sysroot=' + sysroot];
  const locations = [
    [homedir(), '/home'], [process.env.CARGO_HOME || join(homedir(), '.cargo'), '/cargo'],
    [resolve(root), '/src'], [resolve(sdk), '/sdk'],
  ];
  const remaps = locations.map(([dir, alias]) => '--remap-path-prefix=' + dir + '=' + alias);
  const nativeMaps = locations.map(([dir, alias]) => '-ffile-prefix-map=' + dir.replaceAll('\\', '/') + '=' + alias);
  const quoted = flag => /\s/.test(flag) ? '"' + flag + '"' : flag;
  const cflags = [...flags, '-D__MUSL__', ...nativeMaps].map(quoted).join(' ');
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(PATH|RUSTFLAGS|OHOS_NDK_HOME)$/i.test(key)) delete env[key];
  }
  env.PATH = [bin, cmake, process.env.PATH].join(';');
  try {
    execFileSync('perl.exe', ['-v'], { env, stdio: 'ignore' });
  } catch {
    const git = execFileSync('git.exe', ['--exec-path'], { encoding: 'utf8' }).trim();
    env.PATH += ';' + resolve(git, '../../../usr/bin');
    execFileSync('perl.exe', ['-v'], { env, stdio: 'ignore' });
  }
  Object.assign(env, {
    OHOS_SDK_NATIVE: sdk,
    RUSTUP_TOOLCHAIN: rust,
    CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS || '6',
    CARGO_INCREMENTAL: '0',
    CARGO_PROFILE_DEV_DEBUG: 'line-tables-only',
    CONCORD_PRODUCT_NAME: 'FlClash',
    LIBCLANG_PATH: bin,
    BORING_BSSL_RUST_CPPLIB: 'c++_static',
    ['CARGO_TARGET_' + prefix.toUpperCase() + '_LINKER']: clang,
    CARGO_ENCODED_RUSTFLAGS: [...flags.map(flag => '-Clink-arg=' + flag), ...remaps].join('\x1f'),
    ['CC_' + prefix]: clang,
    ['CXX_' + prefix]: bin + '/clang++.exe',
    ['AR_' + prefix]: bin + '/llvm-ar.exe',
    ['CFLAGS_' + prefix]: cflags,
    ['CXXFLAGS_' + prefix]: cflags,
    ['BINDGEN_EXTRA_CLANG_ARGS_' + prefix]: cflags,
    ['CMAKE_TOOLCHAIN_FILE_' + prefix]: toolchain,
    ['CMAKE_GENERATOR_' + prefix]: 'Ninja',
  });
  if (cflags.includes('"')) env.CC_SHELL_ESCAPED_FLAGS = '1';
  const targetDir = join(core, 'target');
  // In debug mode age's RustEmbed reads translations from the build machine instead of embedding them.
  execFileSync('cargo.exe', ['+' + rust, '--config', 'profile.dev.package.age.debug-assertions=false',
    '--config', 'profile.dev.package.rust-embed.debug-assertions=false',
    'build', '--locked', ...(aot ? ['--release'] : []), '--target', target,
    '--target-dir', targetDir, '-p', 'concord-ohos'], { cwd: core, env, stdio: 'inherit' });

  const raw = join(targetDir, target, aot ? 'release' : 'debug', 'libconcord_ohos.so');
  mkdirSync(out, { recursive: true });
  const staged = join(out, library + '.' + process.pid);
  const linked = join(out, bridge + '.' + process.pid);
  try {
    execFileSync(strip, ['--strip-unneeded', '-o', staged, raw], { stdio: 'inherit' });
    checkElf(readelf, staged, library, ['libhilog_ndk.z.so'], { exports: exportsNeeded });
    if (process.env.FLCLASH_CONCORD_ONLY === '1') {
      if (process.env.FLCLASH_FLUTTER_NATIVE === '1') buildFlutterNative(env, readelf);
      renameSync(staged, join(out, library));
      return;
    }
    const profileDir = join(root, 'build', 'ohos', 'profile');
    execFileSync('cargo.exe', ['+' + rust, 'build', '--release', '--locked', '--target', target,
      '--target-dir', profileDir, ...(lab ? ['--features', 'apply-lab'] : [])],
      { cwd: join(root, 'ohos/profile'), env, stdio: 'inherit' });
    const profile = join(profileDir, target, 'release', 'libflclash_profile.a');
    execFileSync(clang, [...flags, ...nativeMaps, '-D__MUSL__', '-DFLCLASH_VERSION="' + version + '"',
      '-DFLCLASH_SERVICE_LAB=' + Number(lab), ...labSources, '-std=c++17', '-fexceptions', '-fvisibility=hidden', '-Wall', '-Wextra', '-Werror',
      '-fPIC', '-shared', '-Wl,-z,defs', '-Wl,-soname,' + bridge, '-Wl,--strip-all',
      'ohos/native/session.cpp', 'ohos/native/packet_probe.cpp', 'ohos/native/tunnel_probe.cpp',
      'ohos/native/proxy_probe.cpp', 'ohos/native/socket_guard.cpp',
      'ohos/native/profile_bridge.cpp', 'ohos/native/profile_asset.cpp', profile, '-Wl,--exclude-libs,ALL', '-Wl,--gc-sections',
      staged, '-lace_napi.z', '-lasset_ndk.z', ...(lab ? ['-luv'] : []), '-lc++_static', '-lc++abi', '-o', linked],
    { cwd: root, env, stdio: 'inherit' });
    checkElf(readelf, linked, bridge, [library, 'libace_napi.z.so', 'libasset_ndk.z.so', ...(lab ? ['libuv.so'] : [])], {
      imports: ['napi_module_register', 'concord_start', 'concord_open_callback', 'concord_send', 'concord_close',
        'concord_adopt_fd', 'concord_set_platform_host', 'napi_call_threadsafe_function',
        'OH_Asset_Add', 'OH_Asset_Query', 'OH_Asset_Update', 'OH_Asset_ParseAttr', 'OH_Asset_FreeResultSet'],
    });
    renameSync(staged, join(out, library));
    renameSync(linked, join(out, bridge));
    console.log('Developer libraries: ' + out);
  } finally {
    rmSync(staged, { force: true });
    rmSync(linked, { force: true });
  }
}

try {
  build();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
