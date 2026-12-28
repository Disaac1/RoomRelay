param(
    [string]$GameDir = $(if ($env:BOMBANANA_DIR) { $env:BOMBANANA_DIR } else { "C:\Users\disaa\Downloads\BOMBANANA!" }),
    [string]$ModZip = "$PSScriptRoot\BombananaRoomRelay-Mod.zip",
    [string]$PackZip = "$PSScriptRoot\BombananaRoomRelay-Pack.zip",
    [switch]$Mod = $false,
    [switch]$Pack = $false,
    [switch]$Install = $false
)

$ErrorActionPreference = "Stop"

# If neither -Mod nor -Pack is explicitly passed, build both.
if (-not $Mod -and -not $Pack) {
    $Mod = $true
    $Pack = $true
}

$modProj = Join-Path $PSScriptRoot "mod"
$updaterProj = Join-Path $PSScriptRoot "updater"
$dllPath = Join-Path $modProj "bin\Release\BombananaRoomRelay.dll"
$updaterDllPath = Join-Path $updaterProj "bin\Release\BombananaRoomRelayUpdater.dll"

# 1. Build plugin and updater preloader in Release mode against the game's BepInEx DLLs.
Write-Host "Building BombananaRoomRelay..."
Push-Location $modProj
try {
    dotnet build -c Release -p:BombananaDir="$GameDir" --nologo
    if ($LASTEXITCODE -ne 0) { throw "dotnet build (mod) failed." }
}
finally {
    Pop-Location
}

Push-Location $updaterProj
try {
    dotnet build -c Release -p:BombananaDir="$GameDir" --nologo
    if ($LASTEXITCODE -ne 0) { throw "dotnet build (updater) failed." }
}
finally {
    Pop-Location
}

# 2. Optionally install directly into BepInEx\plugins\BombananaRoomRelay\.
if ($Install) {
    $pluginDir = Join-Path $GameDir "BepInEx\plugins\BombananaRoomRelay"
    New-Item -ItemType Directory -Force -Path $pluginDir | Out-Null
    Copy-Item -Force $dllPath $pluginDir
    Write-Host "Installed BombananaRoomRelay.dll to: $pluginDir"
}

Add-Type -AssemblyName System.IO.Compression.FileSystem

# 3. Mod-only zip (for updating existing BepInEx installs).
if ($Mod) {
    $staging = Join-Path $env:TEMP ("bombanana-mod-" + [Guid]::NewGuid().ToString("N"))
    try {
        $pluginOut = Join-Path $staging "BepInEx\plugins\BombananaRoomRelay"
        New-Item -ItemType Directory -Force -Path $pluginOut | Out-Null
        Copy-Item -Force $dllPath $pluginOut
        $patcherOut = Join-Path $staging "BepInEx\patchers\BombananaRoomRelayUpdater"
        New-Item -ItemType Directory -Force -Path $patcherOut | Out-Null
        Copy-Item -Force $updaterDllPath $patcherOut

        if (Test-Path $ModZip) { Remove-Item -Force $ModZip }
        [System.IO.Compression.ZipFile]::CreateFromDirectory($staging, $ModZip, [System.IO.Compression.CompressionLevel]::Optimal, $false)
        $sizeKb = [math]::Round((Get-Item $ModZip).Length / 1KB, 1)
        Write-Host "Created mod-only zip: $ModZip ($sizeKb KB)"
    }
    finally {
        if (Test-Path $staging) { Remove-Item -Recurse -Force $staging }
    }
}

# 4. Full pack zip (BepInEx 6 IL2CPP + BombananaRoomRelay.dll, excluding interop & logs/personal config).
if ($Pack) {
    $staging = Join-Path $env:TEMP ("bombanana-pack-" + [Guid]::NewGuid().ToString("N"))
    try {
        New-Item -ItemType Directory -Force -Path (Join-Path $staging "BepInEx\plugins\BombananaRoomRelay") | Out-Null
        Copy-Item -Force $dllPath (Join-Path $staging "BepInEx\plugins\BombananaRoomRelay")
        New-Item -ItemType Directory -Force -Path (Join-Path $staging "BepInEx\patchers\BombananaRoomRelayUpdater") | Out-Null
        Copy-Item -Force $updaterDllPath (Join-Path $staging "BepInEx\patchers\BombananaRoomRelayUpdater")

        foreach ($rootFile in @("winhttp.dll", "doorstop_config.ini", ".doorstop_version")) {
            $srcFile = Join-Path $GameDir $rootFile
            if (Test-Path $srcFile) {
                Copy-Item -Force $srcFile $staging
            }
        }

        $coreDir = Join-Path $GameDir "BepInEx\core"
        if (-not (Test-Path $coreDir)) {
            throw "BepInEx\core not found in: $GameDir"
        }
        Copy-Item -Recurse -Force $coreDir (Join-Path $staging "BepInEx\core")

        $unityLibsDir = Join-Path $GameDir "BepInEx\unity-libs"
        if (Test-Path $unityLibsDir) {
            Copy-Item -Recurse -Force $unityLibsDir (Join-Path $staging "BepInEx\unity-libs")
        }

        $dotnetDir = Join-Path $GameDir "dotnet"
        if (Test-Path $dotnetDir) {
            Copy-Item -Recurse -Force $dotnetDir (Join-Path $staging "dotnet")
        }

        if (Test-Path $PackZip) { Remove-Item -Force $PackZip }
        [System.IO.Compression.ZipFile]::CreateFromDirectory($staging, $PackZip, [System.IO.Compression.CompressionLevel]::Optimal, $false)
        $sizeMb = [math]::Round((Get-Item $PackZip).Length / 1MB, 1)
        Write-Host "Created full pack zip (with BepInEx): $PackZip ($sizeMb MB)"
    }
    finally {
        if (Test-Path $staging) { Remove-Item -Recurse -Force $staging }
    }
}
