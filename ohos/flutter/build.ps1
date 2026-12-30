[CmdletBinding()]
param(
    [string]$Tools = $env:HARMONY_CLI_HOME,
    [string]$Flutter = $env:CPF_FLUTTER_ROOT,
    [ValidateSet('arm64-v8a', 'x86_64')][string]$Abi = 'arm64-v8a',
    [switch]$Offline,
    [switch]$Aot,
    [switch]$OwnerLab,
    [switch]$VpnOwnerCheck,
    [switch]$TunnelLab,
    [switch]$VpnCheck,
    [switch]$KeepWork
)

$ErrorActionPreference = 'Stop'
if (!$Tools -or !$Flutter) { throw 'Pass -Tools <command-line-tools> and -Flutter <CPF SDK>.' }
$cli = (Resolve-Path -LiteralPath $Tools).Path
$cpf = (Resolve-Path -LiteralPath $Flutter).Path
$node = "$cli/tool/node/node.exe"
$repo = Split-Path (Split-Path $PSScriptRoot)
$Abi = $Abi.ToLowerInvariant()
$target = if ($Abi -eq 'x86_64') { 'x64' } else { 'arm64' }
$arch = if ($Abi -eq 'x86_64') { 'x86_64' } else { 'aarch64' }
$mode = @()
$bundle = 'org.flclash.harmony.flutterlab'
$devices = '2in1,phone,tablet'
$permissions = if ($OwnerLab -or $TunnelLab -or $VpnCheck) {
    'ohos.permission.INTERNET'
} else {
    'ohos.permission.GET_NETWORK_INFO,ohos.permission.INTERNET'
}
$libraries = @('libflutter.so', 'libconcord.so', 'libflclash_sqlite3.so')
$entry = 'lib/main.dart'
$artifactName = "FlClash-Flutter-$Abi-unsigned.hap"
$isolated = $OwnerLab -or $VpnOwnerCheck
$hasExtension = $VpnOwnerCheck -or $VpnCheck
$buildMode = 'debug'
$engine = "ohos-$target"
$assemble = 'debug_ohos_application'
if ($Aot) {
    if ($target -ne 'arm64' -or $isolated -or $TunnelLab -or $VpnCheck) {
        throw 'AOT requires the ordinary ARM64 Developer app.'
    }
    $buildMode = 'release'
    $engine = 'ohos-arm64-release'
    $assemble = 'ohos_aot_bundle_release_ohos-arm64'
    $libraries += 'libapp.so'
    $artifactName = "FlClash-Flutter-AOT-$Abi-unsigned.hap"
}
if ([int]$VpnOwnerCheck.IsPresent + [int]$OwnerLab.IsPresent + [int]$VpnCheck.IsPresent + [int]$TunnelLab.IsPresent -gt 1) {
    throw 'Select only one test package.'
}
if ($isolated) { $libraries += @('libflclash_bridge.so', 'libflclash_client.so') }
if ($VpnOwnerCheck) {
    if ($target -ne 'arm64') { throw 'The VPN owner check requires an ARM64 device.' }
    $mode += 'vpn-owner'
    $bundle = 'org.flclash.harmony.vpncheck'
    $entry = 'lib/vpn_owner.dart'
    $artifactName = 'FlClash-VpnOwnerCheck-arm64-v8a-unsigned.hap'
}
if ($OwnerLab) {
    if ($target -ne 'x64') { throw 'Use the x86_64 simulator alone for the owner lab.' }
    $mode += 'owner-lab'
    $bundle = 'org.flclash.harmony.ownerlab'
    $devices = '2in1'
    $entry = 'lib/owner_lab.dart'
    $artifactName = 'FlClash-OwnerLab-x86_64-unsigned.hap'
}
if ($TunnelLab) {
    if ($target -ne 'x64') { throw 'The tunnel lab requires the x86_64 simulator.' }
    $mode += 'tunnel-lab'
    $bundle = 'org.flclash.harmony.tunnellab'
    $devices = '2in1'
    $libraries += 'libflclash_peer.so'
    $entry = 'lib/tunnel_lab.dart'
    $artifactName = 'FlClash-TunnelLab-x86_64-unsigned.hap'
}
if ($VpnCheck) {
    if ($target -ne 'arm64') { throw 'Use the ARM64 device build alone for VPN checks.' }
    $mode += 'vpn-check'
    $bundle = 'org.flclash.harmony.vpncheck'
    $libraries += 'libflclash_vpn.so'
    $artifactName = 'FlClash-VpnCheck-arm64-v8a-unsigned.hap'
}
if (!$mode.Count) { $libraries += 'libnative.so' }
$output = "$repo/build/ohos-flutter"
$work = "$output/$target"
$sdk = (Get-Content -LiteralPath "$cli/sdk/default/sdk-pkg.json" -Raw | ConvertFrom-Json).data
if ($sdk.platformVersion -ne '26.0.1' -or $sdk.apiVersion -ne '26') { throw 'Expected HarmonyOS API 26.' }
if ((Get-Content -LiteralPath "$repo/ohos/build-profile.json5" -Raw | ConvertFrom-Json).app.signingConfigs.Count) {
    throw 'Use an unsigned build profile.'
}
if ((& git -C $cpf rev-parse HEAD) -cne '6a06546f5753d1f8f8e30b7d59e3a8a376b5e0a9') {
    throw 'Expected CPF-Flutter 3.50.0+ohos-0.0.1-pre.'
}
foreach ($file in 'engine.ohos.version', 'engine.ohos.har.version') {
    if ((Get-Content -LiteralPath "$cpf/bin/internal/$file" -Raw).Trim() -cne 'd55dc4bdf08dd31de6cb88fd8e56c8bccea7656b') {
        throw "Unexpected CPF pin: $file"
    }
}

function Build-Sqlite($destination) {
    $name = 'sqlite-amalgamation-3540000'
    $archive = "$output/$name.zip"
    if (!(Test-Path -LiteralPath $archive)) {
        if ($Offline) { throw "Cache $name.zip under build/ohos-flutter first." }
        Invoke-WebRequest -Uri "https://www.sqlite.org/2026/$name.zip" -OutFile $archive
    }
    if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -cne '68E913B0FE8EC6B4E5F391C594A28872884E80D6CD042A1E50C957BE46B5AA4D') {
        throw 'Unexpected SQLite amalgamation hash.'
    }
    Expand-Archive -LiteralPath $archive -DestinationPath "$work/build/sqlite"
    $ndk = $env:OHOS_SDK_NATIVE
    & "$ndk/llvm/bin/clang.exe" "--target=$arch-linux-ohos" "--sysroot=$ndk/sysroot" -O2 -shared -fPIC `
        -DSQLITE_ENABLE_FTS5 -DSQLITE_ENABLE_RTREE -DSQLITE_ENABLE_MATH_FUNCTIONS -DSQLITE_ENABLE_COLUMN_METADATA `
        -DSQLITE_OMIT_LOAD_EXTENSION -DSQLITE_TEMP_STORE=3 '-Wl,-soname,libflclash_sqlite3.so' `
        '-Wl,-z,max-page-size=16384' '-Wl,-z,defs' "$work/build/sqlite/$name/sqlite3.c" -o "$destination/libflclash_sqlite3.so" -lm
    if ($LASTEXITCODE) { throw 'SQLite cross compilation failed.' }
}

function Read-Entry($archive, $name) {
    $reader = [IO.StreamReader]::new($archive.GetEntry($name).Open())
    try { $reader.ReadToEnd() | ConvertFrom-Json } finally { $reader.Dispose() }
}

function Test-FlutterHap($path) {
    $zip = [IO.Compression.ZipFile]::OpenRead($path)
    try {
        $manifest = Read-Entry $zip 'module.json'
        $app = (Get-Content -LiteralPath "$repo/ohos/AppScope/app.json5" -Raw | ConvertFrom-Json).app
        $module = $manifest.module
        $api = (Read-Entry $zip 'pack.info').summary.modules[0].apiVersion
        $ability = $module.abilities[0]
        $declared = (Get-Content -LiteralPath "$work/ohos/entry/src/main/module.json5" -Raw | ConvertFrom-Json).module.abilities[0]
        if ($manifest.app.bundleName -cne $bundle -or $manifest.app.debug -ne (!$Aot) -or
            $manifest.app.versionName -cne $app.versionName -or $manifest.app.versionCode -ne $app.versionCode -or
            $manifest.app.compileSdkVersion -ne $sdk.version -or $api.compatible -ne 26 -or $api.target -ne 26 -or
            $module.abilities.Count -ne 1 -or $ability.name -cne 'EntryAbility' -or $module.extensionAbilities.Count -ne [int]$hasExtension -or
            (($module.requestPermissions.name | Sort-Object) -join ',') -cne $permissions -or
            (($module.deviceTypes | Sort-Object) -join ',') -cne $devices -or
            (($ability.supportWindowMode | Sort-Object) -join ',') -cne 'floating,fullscreen,split' -or
            $declared.minWindowWidth -le 0 -or $declared.minWindowHeight -le 0 -or
            $ability.minWindowWidth -ne $declared.minWindowWidth -or $ability.minWindowHeight -ne $declared.minWindowHeight) {
            throw 'Unexpected Developer app identity, permission, device or window contract.'
        }
        $launcher = @($ability.skills | Where-Object { $_.actions -ccontains 'ohos.want.action.home' })
        if ($launcher.Count -ne 1 -or ($launcher[0].actions -join ',') -cne 'ohos.want.action.home' -or
            ($launcher[0].entities -join ',') -cne 'entity.system.home' -or $launcher[0].PSObject.Properties['uris']) {
            throw 'Unexpected launcher skill.'
        }
        $links = @($ability.skills | Where-Object { $_.actions -ccontains 'ohos.want.action.viewData' })
        if ($mode.Count) {
            if ($ability.skills.Count -ne 1 -or $links.Count) { throw 'Unexpected test app link handler.' }
        } elseif ($ability.exported -ne $true -or $ability.skills.Count -ne 2 -or $links.Count -ne 1 -or
            $links[0].uris.Count -ne 3 -or
            ($links[0].entities -join ',') -cne 'entity.system.browsable' -or
            ($links[0].actions -join ',') -cne 'ohos.want.action.viewData' -or
            (($links[0].uris.scheme | Sort-Object) -join ',') -cne 'clash,clashmeta,flclash' -or
            ($links[0].uris.host -join ',') -cne 'install-config,install-config,install-config') {
            throw 'Incorrect profile link handlers.'
        }
        if ($hasExtension) {
            $vpn = $module.extensionAbilities[0]
            if ($vpn.type -cne 'vpn' -or $vpn.name -cne 'CoreVpnExtensionAbility' -or $vpn.exported -ne $false -or
                $vpn.srcEntry -cne './ets/extension/CoreVpnExtensionAbility.ets') { throw 'Incorrect device VPN extension.' }
        }
        $assets = 'resources/rawfile/flutter_assets'
        $native = (Read-Entry $zip "$assets/NativeAssetsManifest.json").'native-assets'."ohos_$target"
        if ($Aot) {
            foreach ($snapshot in 'kernel_blob.bin', 'vm_snapshot_data', 'isolate_snapshot_data') {
                if ($zip.GetEntry("$assets/$snapshot")) { throw "JIT asset in AOT app: $snapshot" }
            }
        } elseif (!$zip.GetEntry("$assets/kernel_blob.bin").Length) { throw 'Missing Flutter kernel.' }
        if (($native.'package:sqlite3/src/ffi/libsqlite3.g.dart' -join ',') -cne 'system,libflclash_sqlite3.so' -or
            !$zip.GetEntry('ets/modules.abc').Length -or
            @($zip.Entries | Where-Object { $_.Name -like '*.so' }).Count -ne $libraries.Count) { throw 'Invalid Flutter assets.' }
        foreach ($name in $libraries) {
            $entry = $zip.GetEntry("libs/$Abi/$name")
            if (!$entry.Length) { throw "Missing $Abi/$name" }
            $stream = $entry.Open()
            try {
                $header = [IO.BinaryReader]::new($stream).ReadBytes(20)
                $machine = if ($target -eq 'x64') { 62 } else { 183 }
                if ([BitConverter]::ToUInt32($header, 0) -ne 0x464c457f -or $header[4] -ne 2 -or
                    [BitConverter]::ToUInt16($header, 16) -ne 3 -or
                    [BitConverter]::ToUInt16($header, 18) -ne $machine) { throw "Wrong ELF: $name" }
            } finally { $stream.Dispose() }
            if ($Aot -or (($isolated -or !$mode.Count) -and $name -ne 'libflutter.so')) {
                $stream = $entry.Open()
                try {
                    $packed = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash
                    $expected = if ($name -eq 'libflutter.so') {
                        'EF0A97619EF4057E2D63F038E8BFEDBC651D7EABA7F0431AF3C4B350BD53E2AA'
                    } else { (Get-FileHash -LiteralPath "$libs/$name" -Algorithm SHA256).Hash }
                    if ($packed -cne $expected) {
                        throw "Replaced native library: $name"
                    }
                } finally { $stream.Dispose() }
            }
        }
    } finally { $zip.Dispose() }
}

$previous = @{}
foreach ($name in 'PATH', 'JAVA_HOME', 'DEVECO_TOOL_HOME', 'DEVECO_SDK_HOME', 'DEVECO_NODE_HOME', 'DEVECO_HVIGOR_HOME',
        'DEVECO_OHPM_HOME', 'OHOS_SDK_NATIVE', 'FLCLASH_SERVICE_LAB', 'FLCLASH_CONCORD_ONLY', 'FLCLASH_FLUTTER_NATIVE',
        'FLUTTER_GIT_URL', 'CARGO_NET_OFFLINE', 'FLCLASH_OHOS_AOT') {
    $previous[$name] = [Environment]::GetEnvironmentVariable($name)
}
$projected = $false
Push-Location -LiteralPath $repo
try {
    $env:DEVECO_TOOL_HOME = $cli
    $env:DEVECO_SDK_HOME = "$cli/sdk"
    $env:DEVECO_NODE_HOME = "$cli/tool/node"
    $env:DEVECO_HVIGOR_HOME = "$cli/hvigor"
    $env:DEVECO_OHPM_HOME = "$cli/ohpm"
    $env:JAVA_HOME = "$cli/tool/jre"
    $env:OHOS_SDK_NATIVE = "$cli/sdk/default/openharmony/native"
    $env:PATH = "$cpf/bin;$cli/bin;$cli/tool/node;$cli/tool/jre/bin;$cli/sdk/default/openharmony/toolchains;" + $env:PATH
    $env:FLUTTER_GIT_URL = 'https://gitcode.com/CPF-Flutter/flutter_flutter.git'
    $env:FLCLASH_OHOS_AOT = if ($Aot) { '1' } else { '0' }
    $env:FLCLASH_SERVICE_LAB = if ($isolated) { '1' } else { '0' }
    $env:FLCLASH_CONCORD_ONLY = if ($isolated) { '0' } else { '1' }
    $env:FLCLASH_FLUTTER_NATIVE = if ($mode.Count) { '0' } else { '1' }
    $pubArgs = @()
    if ($Offline) { $pubArgs += '--offline'; $env:CARGO_NET_OFFLINE = 'true' }
    & $node "$PSScriptRoot/project.mjs" project $target @mode
    if ($LASTEXITCODE) { throw 'Flutter projection failed.' }
    $projected = $true
    & $node "$repo/ohos/build-native.mjs" $Abi
    if ($LASTEXITCODE) { throw 'Native library build failed.' }
    Set-Location -LiteralPath $work
    & "$cpf/bin/flutter.bat" --no-version-check pub get @pubArgs
    if ($LASTEXITCODE) { throw 'Flutter dependencies failed.' }
    & $node "$PSScriptRoot/project.mjs" verify $target @mode
    if ($LASTEXITCODE) { throw 'Flutter projection verification failed.' }
    $defines = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('DEVELOPER=true'))
    & "$cpf/bin/flutter.bat" --no-version-check assemble "-dTargetPlatform=ohos-$target" "-dTargetFile=$entry" `
        "-dBuildMode=$buildMode" "-dDartDefines=$defines" --output=build/ohos $assemble
    if ($LASTEXITCODE) { throw 'Flutter assembly failed.' }
    & $node "$PSScriptRoot/project.mjs" host $target @mode
    if ($LASTEXITCODE) { throw 'Host staging failed.' }
    Copy-Item -LiteralPath "$cpf/bin/cache/artifacts/engine/$engine/flutter.har" -Destination 'ohos/flutter.har'
    $libs = "$work/ohos/entry/libs/$Abi"
    [void][IO.Directory]::CreateDirectory($libs)
    Copy-Item -LiteralPath "$repo/build/ohos/$Abi/libconcord.so" -Destination $libs
    if ($Aot) {
        $snapshot = "build/ohos/$Abi/app.so"
        $symbols = & "$env:OHOS_SDK_NATIVE/llvm/bin/llvm-readelf.exe" --dyn-syms -W $snapshot
        if ($LASTEXITCODE) { throw 'Cannot inspect Flutter AOT application.' }
        foreach ($symbol in 'SnapshotData', 'SnapshotText', 'SnapshotBuildId') {
            if (!($symbols -cmatch "\s[0-9]+\s+_kDart$symbol$")) { throw "Missing Dart snapshot: $symbol" }
        }
        Copy-Item -LiteralPath $snapshot -Destination "$libs/libapp.so"
    }
    if (!$mode.Count) {
        Copy-Item -LiteralPath "$work/build/native/$arch-unknown-linux-ohos/release/libnative.so" -Destination $libs
    }
    if ($mode.Count) {
        $bridge = $libraries[-1]
        $sources = if ($isolated) {
            Copy-Item -LiteralPath "$repo/build/ohos/$Abi/libflclash_bridge.so" -Destination $libs
            @("$repo/ohos/native/control_bridge.cpp", "$repo/ohos/native/observation_port.cpp",
              "$repo/ohos/native/owner_client.cpp", '-luv')
        } elseif ($VpnCheck) {
            @("$repo/ohos/native/network_socket.cpp", "$repo/ohos/native/tunnel_probe.cpp",
              "$repo/ohos/flutter/vpn/endpoint.cpp", "$repo/ohos/test/vpn/client.cpp")
        } else {
            @("$repo/ohos/native/packet_probe.cpp", "$repo/ohos/test/tunnel/peer.cpp",
              "$repo/ohos/test/tunnel/loopback_host.cpp", "$repo/ohos/test/tunnel/descriptors.cpp")
        }
        if (!$isolated) { $sources += "$repo/ohos/native/proxy_probe.cpp" }
        $ndk = $env:OHOS_SDK_NATIVE
        & "$ndk/llvm/bin/clang.exe" "--target=$arch-linux-ohos" "--sysroot=$ndk/sysroot" -D__MUSL__ -DFLCLASH_SERVICE_LAB=1 `
            -std=c++17 -fexceptions -fvisibility=hidden -Wall -Wextra -Werror -fPIC -O2 -shared `
            '-Wl,-z,defs' '-Wl,-z,max-page-size=16384' "-Wl,-soname,$bridge" '-Wl,--strip-all' "-I$repo/ohos/native" `
            -ffunction-sections -fdata-sections '-Wl,--gc-sections' "$repo/ohos/native/control_socket.cpp" @sources `
            '-lace_napi.z' -lc++_static -lc++abi -o "$libs/$bridge"
        if ($LASTEXITCODE) { throw 'Tunnel peer build failed.' }
        $dynamic = & "$ndk/llvm/bin/llvm-readelf.exe" -d -W --dyn-syms "$libs/$bridge"
        if ($LASTEXITCODE) { throw 'Cannot inspect tunnel peer.' }
        $needed = foreach ($line in $dynamic) {
            if ($line -match '\(NEEDED\).*?\[([^\]]+)\]') { $Matches[1] }
        }
        if ($isolated) {
            $bytes = [Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes("$libs/$bridge"))
            if (!($dynamic -match '\bnapi_module_register\b') -or !($dynamic -match '\bdl_iterate_phdr\b') -or
                !$bytes.Contains('exchangeControl') -or
                !$bytes.Contains('readControlResult') -or !$bytes.Contains('requestObservation') -or
                $bytes -match 'markPending|confirmCleanup|listenControl|replyObservation|concord_') {
                throw 'Unexpected owner client interface.'
            }
        }
        $dependencies = 'libace_napi.z.so,libc.so'
        if ($isolated) { $dependencies += ',libuv.so' }
        if ($dynamic -match '\bconcord_[A-Za-z0-9_]+' -or (($needed | Sort-Object) -join ',') -cne $dependencies) {
            throw 'The isolated tunnel peer must not load a second core.'
        }
    }
    Build-Sqlite $libs
    Set-Location -LiteralPath "$work/ohos"
    & "$cli/bin/ohpm.bat" install
    if ($LASTEXITCODE) { throw 'Local Flutter HAR installation failed.' }
    & "$cli/bin/hvigorw.bat" --mode module -p module=entry@default -p product=default -p "buildMode=$buildMode" assembleHap --no-daemon
    if ($LASTEXITCODE) { throw 'HAP assembly failed.' }
    & $node "$cli/codelinter/index.js" "$cli/sdk" -e 'error,warn' -f json -o "$work/lint.json" entry/src/main/ets
    if ($LASTEXITCODE -or (Get-Content -LiteralPath "$work/lint.json" -Raw) -notmatch '^\s*\[\s*\]\s*$') { throw 'ArkTS lint failed.' }
    $hap = 'entry/build/default/outputs/default/entry-default-unsigned.hap'
    Test-FlutterHap (Resolve-Path -LiteralPath $hap).Path
    $artifact = "$work/$artifactName"
    [IO.File]::Move((Resolve-Path -LiteralPath $hap).Path, $artifact, $true)
    Write-Host "Unsigned Flutter Developer HAP: $artifact"
    Write-Host "SHA256: $((Get-FileHash -LiteralPath $artifact -Algorithm SHA256).Hash)"
} finally {
    Pop-Location
    foreach ($name in $previous.Keys) { [Environment]::SetEnvironmentVariable($name, $previous[$name]) }
    if ($projected -and !$KeepWork) {
        & $node "$PSScriptRoot/project.mjs" clean $target
        if ($LASTEXITCODE) { throw 'Flutter work directory cleanup failed.' }
    }
}
