[CmdletBinding()]
param(
    [string]$Tools = $env:HARMONY_CLI_HOME,
    [ValidateSet('arm64-v8a', 'x86_64')][string]$Abi = 'arm64-v8a',
    [switch]$ServiceLab
)

$Abi = $Abi.ToLowerInvariant()

$ErrorActionPreference = 'Stop'
if (!$Tools) { throw 'Pass -Tools <command-line-tools> or set HARMONY_CLI_HOME.' }
$cli = (Resolve-Path -LiteralPath $Tools).Path
$node = Join-Path $cli 'tool/node/node.exe'
$repo = Split-Path $PSScriptRoot -Parent
$output = Join-Path $repo 'build/ohos'
$sdk = Get-Content -LiteralPath "$cli/sdk/default/sdk-pkg.json" -Raw | ConvertFrom-Json
if ($sdk.data.platformVersion -ne '26.0.1' -or $sdk.data.apiVersion -ne '26') {
    throw 'This Developer project requires HarmonyOS SDK 26.0.1 (API 26).'
}

if ((Get-Content -LiteralPath "$PSScriptRoot/build-profile.json5" -Raw | ConvertFrom-Json).app.signingConfigs.Count) {
    throw 'Use an unsigned build profile for the Developer HAP.'
}

function Read-Entry($archive, $name) {
    $reader = [IO.StreamReader]::new($archive.GetEntry($name).Open())
    try { $reader.ReadToEnd() | ConvertFrom-Json } finally { $reader.Dispose() }
}

function Test-DeveloperHap($path) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = [IO.Compression.ZipFile]::OpenRead($path)
    try {
        $manifest = Read-Entry $archive 'module.json'
        $pack = Read-Entry $archive 'pack.info'
        $context = Read-Entry $archive 'pkgContextInfo.json'
        $app = (Get-Content -LiteralPath 'AppScope/app.json5' -Raw | ConvertFrom-Json).app
        $module = $manifest.module
        $extension = $module.extensionAbilities
        $permissions = @('ohos.permission.INTERNET')
        if ($ServiceLab) { $permissions += 'ohos.permission.GET_NETWORK_INFO' }
        if ($pack.summary.modules.Count -ne 1 -or $pack.summary.modules[0].apiVersion.compatible -ne 26 -or
            $pack.summary.modules[0].apiVersion.target -ne 26 -or $pack.summary.app.bundleName -cne $app.bundleName -or
            $manifest.app.bundleName -cne $app.bundleName -or $manifest.app.debug -ne $true -or
            $manifest.app.versionCode -ne $app.versionCode -or $manifest.app.versionName -cne $app.versionName -or
            $manifest.app.compileSdkVersion -ne $sdk.data.version -or $module.mainElement -cne 'EntryAbility' -or
            $module.abilities.Count -ne 1 -or $module.abilities[0].name -cne 'EntryAbility' -or
            $extension.Count -ne 1 -or $extension[0].type -cne 'vpn' -or $extension[0].exported -ne $false -or
            $extension[0].name -cne 'CoreVpnExtensionAbility' -or $module.requestPermissions.Count -ne $permissions.Count -or
            (($module.requestPermissions.name | Sort-Object) -join ',') -cne (($permissions | Sort-Object) -join ',')) {
            throw 'Unexpected Developer HAP manifest.'
        }
        $ability = $module.abilities[0]
        $configuration = Read-Entry $archive 'resources/base/profile/configuration.json'
        if ((($module.deviceTypes | Sort-Object) -join ',') -cne '2in1,phone,tablet' -or
            (($pack.summary.modules[0].deviceType | Sort-Object) -join ',') -cne '2in1,phone,tablet' -or
            (($ability.supportWindowMode | Sort-Object) -join ',') -cne 'floating,fullscreen,split' -or
            $ability.minWindowWidth -ne 320 -or $ability.minWindowHeight -ne 240 -or
            $ability.orientation -cne 'auto_rotation_restricted' -or
            $manifest.app.configuration -cne '$profile:configuration' -or
            $configuration.configuration.fontSizeScale -cne 'followSystem' -or
            !($module.metadata | Where-Object { $_.name -ceq 'avoid_cutout' -and $_.value -ceq 'true' })) {
            throw 'Unexpected Developer HAP device or window configuration.'
        }
        foreach ($asset in 'ets/modules.abc', 'resources.index', 'resources/base/media/app_icon.png',
                'resources/base/media/glyph.png', 'resources/base/profile/main_pages.json') {
            if (!$archive.GetEntry($asset).Length) { throw "Missing HAP resource: $asset" }
        }
        $reader = [IO.StreamReader]::new($archive.GetEntry('ets/modules.abc').Open(), [Text.Encoding]::ASCII)
        try { $abc = $reader.ReadToEnd() } finally { $reader.Dispose() }
        foreach ($marker in 'extension.network_reported', 'netConnectionPropertiesChange') {
            if ($abc.Contains($marker) -ne [bool]$ServiceLab) { throw "Unexpected network observer variant: $marker" }
        }
        $libraries = @($archive.Entries | Where-Object { $_.FullName -like '*.so' })
        if ($libraries.Count -ne 2) { throw 'Expected exactly two native libraries.' }
        foreach ($name in 'libconcord.so', 'libflclash_bridge.so') {
            if ($context.$name.isSO -ne $true) { throw "HAP package context missing: $name" }
            $stream = $archive.GetEntry("libs/$Abi/$name").Open()
            try { $hash = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash } finally { $stream.Dispose() }
            if ($hash -ne (Get-FileHash -LiteralPath "$output/$Abi/$name" -Algorithm SHA256).Hash) {
                throw "HAP library mismatch: $name"
            }
            Write-Host "$name SHA256: $hash"
        }
    } finally {
        $archive.Dispose()
    }
}

$previous = @{}
foreach ($name in 'FLCLASH_SERVICE_LAB', 'OHOS_SDK_NATIVE', 'DEVECO_SDK_HOME', 'JAVA_HOME', 'DEVECO_NODE_HOME', 'PATH') {
    $previous[$name] = [Environment]::GetEnvironmentVariable($name)
}
Push-Location -LiteralPath $PSScriptRoot
try {
    $env:OHOS_SDK_NATIVE = "$cli/sdk/default/openharmony/native"
    $env:DEVECO_SDK_HOME = "$cli/sdk"
    $env:JAVA_HOME = "$cli/tool/jre"
    $env:DEVECO_NODE_HOME = "$cli/tool/node"
    $env:PATH = "$cli/bin;$cli/tool/node;$cli/tool/jre/bin;" + $env:PATH
    $env:FLCLASH_SERVICE_LAB = if ($ServiceLab) { '1' } else { '0' }
    & $node build-native.mjs $Abi
    if ($LASTEXITCODE) { throw 'Native build failed.' }
    & $node prepare.mjs $Abi
    if ($LASTEXITCODE) { throw 'Project preparation failed.' }
    & "$cli/bin/ohpm.bat" install
    if ($LASTEXITCODE) { throw 'Local module resolution failed.' }
    & "$cli/bin/hvigorw.bat" --mode module -p module=entry@default -p product=default -p buildMode=debug assembleHap --no-daemon
    if ($LASTEXITCODE) { throw 'HAP assembly failed.' }
    # The 26.0.1.450 codelinter.bat wrapper unconditionally exits with 1.
    & $node "$cli/codelinter/index.js" "$cli/sdk" -e 'error,warn' -f json -o "$output/lint.json" entry/src/main/ets
    if ($LASTEXITCODE -or (Get-Content -LiteralPath "$output/lint.json" -Raw) -notmatch '^\s*\[\s*\]\s*$') {
        throw 'ArkTS lint failed. See build/ohos/lint.json.'
    }
    $hap = Join-Path $PSScriptRoot 'entry/build/default/outputs/default/entry-default-unsigned.hap'
    Test-DeveloperHap $hap
    $label = if ($Abi -eq 'arm64-v8a') { 'arm64' } else { $Abi }
    if ($ServiceLab) { $label += '-service-lab' }
    $artifact = Join-Path $output "FlClash-Harmony-$label-unsigned.hap"
    Copy-Item -LiteralPath $hap -Destination $artifact -Force
    Write-Host "Unsigned Developer HAP: $artifact"
    Write-Host "SHA256: $((Get-FileHash -LiteralPath $artifact -Algorithm SHA256).Hash)"
} finally {
    Pop-Location
    foreach ($name in $previous.Keys) {
        [Environment]::SetEnvironmentVariable($name, $previous[$name])
    }
}
