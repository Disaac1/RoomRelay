param(
    [string]$GameDir = $(if ($env:CRACK_DIR) { $env:CRACK_DIR } else { "C:\Users\disaac1\Downloads\Crack" }),
    [string]$OutDir = $(Join-Path $PSScriptRoot "dist"),
    [switch]$Mod = $false,
    [switch]$Pack = $false
)

$ErrorActionPreference = "Stop"

# If neither -Mod nor -Pack is explicitly passed, build both.
if (-not $Mod -and -not $Pack) {
    $Mod = $true
    $Pack = $true
}

$modProj = Join-Path $PSScriptRoot "mod"
$updaterProj = Join-Path $PSScriptRoot "updater"
$dllPath = Join-Path $modProj "bin\Release\CrackRoomRelay.dll"
$updaterDllPath = Join-Path $updaterProj "bin\Release\RoomRelayUpdater.dll"
$modZip = Join-Path $OutDir "CrackRoomRelay-Mod.zip"
$packZip = Join-Path $OutDir "CrackRoomRelay-Pack.zip"

Push-Location $modProj
try {
    dotnet build -c Release -p:CrackDir="$GameDir" --nologo
    if ($LASTEXITCODE -ne 0) { throw "dotnet build (mod) failed." }
}
finally {
    Pop-Location
}

Push-Location $updaterProj
try {
    dotnet build -c Release -p:CrackDir="$GameDir" --nologo
    if ($LASTEXITCODE -ne 0) { throw "dotnet build (updater) failed." }
}
finally {
    Pop-Location
}

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
Add-Type -AssemblyName System.IO.Compression.FileSystem

$readme = @"
CRACK Room Relay Mod
====================

- Full Pack (CrackRoomRelay-Pack.zip):
  Extract directly into your CRACK game folder (next to CRACK.exe). Includes BepInEx 5.

- Mod Only (CrackRoomRelay-Mod.zip):
  For updating an existing BepInEx 5 install. Extract into your CRACK game folder so the DLL sits at:
  BepInEx\plugins\CrackRoomRelay\CrackRoomRelay.dll

How to Play:
1. Launch CRACK.exe.
2. To HOST: click Host, set your name, and click any Save Slot.
   Toggle "Public" to list your game in PUBLIC GAMES, or leave it off for code-only.
   In-game, press Escape to see/copy your Room Code (replaces INVITE FRIENDS).
3. To JOIN: click Join Game, enter the room code (or pick one from PUBLIC GAMES), set your name, and click JOIN.
4. Press F8 anytime to toggle the Room Relay overlay.
"@

# Mod-only zip (for updating existing BepInEx installs).
if ($Mod) {
    $staging = Join-Path $env:TEMP ("crack-mod-" + [Guid]::NewGuid().ToString("N"))
    try {
        $pluginOut = Join-Path $staging "BepInEx\plugins\CrackRoomRelay"
        New-Item -ItemType Directory -Force -Path $pluginOut | Out-Null
        Copy-Item -Force $dllPath $pluginOut
        $patcherOut = Join-Path $staging "BepInEx\patchers\RoomRelayUpdater"
        New-Item -ItemType Directory -Force -Path $patcherOut | Out-Null
        Copy-Item -Force $updaterDllPath $patcherOut
        Set-Content -Path (Join-Path $staging "README-RoomRelay.txt") -Value $readme -Encoding UTF8

        if (Test-Path $modZip) { Remove-Item -Force $modZip }
        [System.IO.Compression.ZipFile]::CreateFromDirectory($staging, $modZip, [System.IO.Compression.CompressionLevel]::Optimal, $false)
        $sizeKb = [math]::Round((Get-Item $modZip).Length / 1KB, 1)
        Write-Host "Created mod-only zip: $modZip ($sizeKb KB)"
    }
    finally {
        if (Test-Path $staging) { Remove-Item -Recurse -Force $staging }
    }
}

# Full pack zip (BepInEx 5 Mono + CrackRoomRelay.dll, excluding personal config & logs).
if ($Pack) {
    $staging = Join-Path $env:TEMP ("crack-pack-" + [Guid]::NewGuid().ToString("N"))
    try {
        $pluginOut = Join-Path $staging "BepInEx\plugins\CrackRoomRelay"
        New-Item -ItemType Directory -Force -Path $pluginOut | Out-Null
        Copy-Item -Force $dllPath $pluginOut
        $patcherOut = Join-Path $staging "BepInEx\patchers\RoomRelayUpdater"
        New-Item -ItemType Directory -Force -Path $patcherOut | Out-Null
        Copy-Item -Force $updaterDllPath $patcherOut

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

        Set-Content -Path (Join-Path $staging "README-RoomRelay.txt") -Value $readme -Encoding UTF8

        if (Test-Path $packZip) { Remove-Item -Force $packZip }
        [System.IO.Compression.ZipFile]::CreateFromDirectory($staging, $packZip, [System.IO.Compression.CompressionLevel]::Optimal, $false)
        $sizeMb = [math]::Round((Get-Item $packZip).Length / 1MB, 1)
        Write-Host "Created full pack zip (with BepInEx 5): $packZip ($sizeMb MB)"
    }
    finally {
        if (Test-Path $staging) { Remove-Item -Recurse -Force $staging }
    }
}
