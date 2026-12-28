<#
.SYNOPSIS
  Unified local dev, test, install, and deploy helper for RoomRelay.

.EXAMPLE
  .\dev.ps1 worker-dev
  .\dev.ps1 worker-test
  .\dev.ps1 worker-deploy
  .\dev.ps1 sts2-install
  .\dev.ps1 sts2-pack
  .\dev.ps1 sts2-pack -IncludeInstalledMods
  .\dev.ps1 na-install
  .\dev.ps1 na-pack
  .\dev.ps1 smoke
  .\dev.ps1 smoke -WorkerUrl http://localhost:8787
#>
param(
    [Parameter(Position = 0)]
    [ValidateSet(
        "worker-dev",
        "worker-test",
        "worker-deploy",
        "client-test",
        "sts2-install",
        "sts2-run",
        "sts2-pack",
        "sts2-publish",
        "na-install",
        "na-run",
        "na-pack",
        "na-publish",
        "bombanana-install",
        "bombanana-run",
        "bombanana-pack",
        "bombanana-publish",
        "crack-install",
        "crack-run",
        "crack-pack",
        "crack-publish",
        "smoke",
        "help"
    )]
    [string]$Task = "help",

    [string]$WorkerUrl = "https://room-relay.disaac1.workers.dev",
    [string]$Sts2Dir = $(if ($env:STS2_DIR) { $env:STS2_DIR } else { "C:\Program Files (x86)\Steam\steamapps\common\Slay the Spire 2" }),
    [string]$NoAsteroidsDir = $(if ($env:NO_ASTEROIDS_DIR) { $env:NO_ASTEROIDS_DIR } else { "C:\Users\disaa\Downloads\No.Asteroids.v1.0.15.ZeiRexaGames.com" }),
    [string]$BombananaDir = $(if ($env:BOMBANANA_DIR) { $env:BOMBANANA_DIR } else { "C:\Users\disaa\Downloads\BOMBANANA!" }),
    [string]$CrackDir = $(if ($env:CRACK_DIR) { $env:CRACK_DIR } else { "C:\Users\disaac1\Downloads\Crack" }),
    [switch]$IncludeInstalledMods,
    [switch]$Mod,
    [switch]$Pack,
    [string]$Version = "",
    [string]$MinVersion = "",
    [string]$Notes = ""
)

$ErrorActionPreference = "Stop"
$repoRoot = $PSScriptRoot
$workerDir = Join-Path $repoRoot "Worker"
$sts2DirRepo = Join-Path $repoRoot "games\sts2"
$naDirRepo = Join-Path $repoRoot "games\no-asteroids"
$bombananaDirRepo = Join-Path $repoRoot "games\bombanana"
$crackDirRepo = Join-Path $repoRoot "games\crack"
$sharedClientTestsProj = Join-Path $repoRoot "shared\csharp\RoomRelay.Client.Tests\RoomRelay.Client.Tests.csproj"

function Invoke-SmokeCheck([string]$BaseUrl) {
    $base = $BaseUrl.TrimEnd("/")
    Write-Host "Running smoke check against $base ..."
    $health = Invoke-RestMethod -Uri "$base/health" -Method Get -TimeoutSec 10
    if (-not $health.ok) { throw "Health check failed: $($health | ConvertTo-Json -Compress)" }
    Write-Host "  /health OK (service=$($health.service), version=$($health.version))"

    $turn = Invoke-RestMethod -Uri "$base/api/v2/turn/status" -Method Get -TimeoutSec 10
    Write-Host "  /api/v2/turn/status OK (configured=$($turn.turnConfigured), enabled=$($turn.turnEnabled), paused=$($turn.turnPaused))"
}

function Invoke-WorkerTest {
    Push-Location $workerDir
    try {
        npm.cmd run typecheck
        if ($LASTEXITCODE -ne 0) { throw "Worker typecheck failed." }
        npm.cmd test
        if ($LASTEXITCODE -ne 0) { throw "Worker tests failed." }
    }
    finally {
        Pop-Location
    }
}

switch ($Task) {
    "worker-dev" {
        Push-Location $workerDir
        try {
            npm.cmd run dev
        }
        finally {
            Pop-Location
        }
    }

    "worker-test" {
        Invoke-WorkerTest
    }

    "client-test" {
        dotnet test $sharedClientTestsProj --nologo
        if ($LASTEXITCODE -ne 0) { throw "Shared C# client tests failed." }
    }

    "worker-deploy" {
        Invoke-WorkerTest
        Push-Location $workerDir
        try {
            npm.cmd run deploy
            if ($LASTEXITCODE -ne 0) { throw "wrangler deploy failed." }
        }
        finally {
            Pop-Location
        }
        Invoke-SmokeCheck -BaseUrl $WorkerUrl
    }

    "sts2-install" {
        $modProj = Join-Path $sts2DirRepo "mod"
        $installDir = Join-Path $Sts2Dir "mods\Sts2RoomRelay"
        Push-Location $modProj
        try {
            dotnet build -c Release -p:Sts2GameDir="$Sts2Dir\data_sts2_windows_x86_64" --nologo
            if ($LASTEXITCODE -ne 0) { throw "dotnet build failed." }
        }
        finally {
            Pop-Location
        }
        New-Item -ItemType Directory -Force -Path $installDir | Out-Null
        Copy-Item -Force (Join-Path $modProj "bin\Release\Sts2RoomRelay.dll") $installDir
        Copy-Item -Force (Join-Path $modProj "Sts2RoomRelay.json") $installDir
        Write-Host "Installed Sts2RoomRelay to: $installDir (existing config.json preserved)"
    }

    "sts2-run" {
        Get-Process -Name "SlayTheSpire2" -ErrorAction SilentlyContinue | Stop-Process -Force
        Start-Sleep -Milliseconds 500
        & $PSCommandPath sts2-install -Sts2Dir $Sts2Dir
        Start-Process -FilePath (Join-Path $Sts2Dir "SlayTheSpire2.exe") -WorkingDirectory $Sts2Dir
    }

    "sts2-pack" {
        $params = @{ GameDir = $Sts2Dir }
        if ($IncludeInstalledMods) { $params.IncludeInstalledMods = $true }
        & (Join-Path $sts2DirRepo "package-modpack.ps1") @params
    }

    "sts2-publish" {
        $params = @{ GameDir = $Sts2Dir }
        if ($IncludeInstalledMods) { $params.IncludeInstalledMods = $true }
        & (Join-Path $sts2DirRepo "package-modpack.ps1") @params
        $ver = $Version
        if (-not $ver) { $ver = (Get-Content -Raw (Join-Path $sts2DirRepo "mod\Sts2RoomRelay.json") | ConvertFrom-Json).version }
        & (Join-Path $repoRoot "scripts\publish-release.ps1") -Game "sts2" -Version $ver -MinVersion $MinVersion -Notes $Notes -Assets @((Join-Path $sts2DirRepo "Sts2RoomRelay-Modpack.zip"))
    }

    "na-install" {
        if (-not (Test-Path (Join-Path $NoAsteroidsDir "No Asteroids.exe"))) {
            throw "No Asteroids.exe not found in: $NoAsteroidsDir"
        }
        $targetApp = Join-Path $NoAsteroidsDir "resources\app"
        New-Item -ItemType Directory -Force -Path $targetApp | Out-Null
        Copy-Item -Force (Join-Path $naDirRepo "resources\app\*") $targetApp
        Copy-Item -Force (Join-Path $naDirRepo "install.bat") $NoAsteroidsDir
        Copy-Item -Force (Join-Path $naDirRepo "uninstall.bat") $NoAsteroidsDir
        if (-not (Test-Path (Join-Path $NoAsteroidsDir "room-relay.json"))) {
            Copy-Item -Force (Join-Path $naDirRepo "room-relay.json") $NoAsteroidsDir
        }
        Write-Host "Installed No Asteroids Room Relay mod to: $NoAsteroidsDir (existing room-relay.json preserved)"
    }

    "na-run" {
        Get-Process -Name "No Asteroids" -ErrorAction SilentlyContinue | Stop-Process -Force
        Start-Sleep -Milliseconds 500
        & $PSCommandPath na-install -NoAsteroidsDir $NoAsteroidsDir
        Start-Process -FilePath (Join-Path $NoAsteroidsDir "No Asteroids.exe") -WorkingDirectory $NoAsteroidsDir
    }

    "na-pack" {
        & (Join-Path $naDirRepo "package.ps1") -GameDir $NoAsteroidsDir
    }

    "na-publish" {
        & (Join-Path $naDirRepo "package.ps1") -GameDir $NoAsteroidsDir
        $ver = $Version
        if (-not $ver) { $ver = (Get-Content -Raw (Join-Path $naDirRepo "resources\app\package.json") | ConvertFrom-Json).version }
        & (Join-Path $repoRoot "scripts\publish-release.ps1") -Game "no-asteroids" -Version $ver -MinVersion $MinVersion -Notes $Notes -Assets @((Join-Path $naDirRepo "NoAsteroids-RoomRelay-Mod.zip"))
    }

    "bombanana-install" {
        $modProj = Join-Path $bombananaDirRepo "mod"
        $updaterProj = Join-Path $bombananaDirRepo "updater"
        $pluginDir = Join-Path $BombananaDir "BepInEx\plugins\BombananaRoomRelay"
        $patcherDir = Join-Path $BombananaDir "BepInEx\patchers\BombananaRoomRelayUpdater"
        Push-Location $modProj
        try {
            dotnet build -c Release -p:BombananaDir="$BombananaDir" --nologo
            if ($LASTEXITCODE -ne 0) { throw "dotnet build (mod) failed." }
        }
        finally {
            Pop-Location
        }
        Push-Location $updaterProj
        try {
            dotnet build -c Release -p:BombananaDir="$BombananaDir" --nologo
            if ($LASTEXITCODE -ne 0) { throw "dotnet build (updater) failed." }
        }
        finally {
            Pop-Location
        }
        New-Item -ItemType Directory -Force -Path $pluginDir | Out-Null
        Copy-Item -Force (Join-Path $modProj "bin\Release\BombananaRoomRelay.dll") $pluginDir
        New-Item -ItemType Directory -Force -Path $patcherDir | Out-Null
        Copy-Item -Force (Join-Path $updaterProj "bin\Release\BombananaRoomRelayUpdater.dll") $patcherDir
        Write-Host "Installed BombananaRoomRelay.dll and BombananaRoomRelayUpdater.dll to: $BombananaDir\BepInEx"
    }

    "bombanana-run" {
        Get-Process -Name "BOMBANANA" -ErrorAction SilentlyContinue | Stop-Process -Force
        Start-Sleep -Milliseconds 500
        & $PSCommandPath bombanana-install -BombananaDir $BombananaDir
        Start-Process -FilePath (Join-Path $BombananaDir "BOMBANANA.exe") -WorkingDirectory $BombananaDir
    }

    "bombanana-pack" {
        $params = @{ GameDir = $BombananaDir }
        if ($Mod) { $params.Mod = $true }
        if ($Pack) { $params.Pack = $true }
        & (Join-Path $bombananaDirRepo "package.ps1") @params
    }

    "bombanana-publish" {
        & (Join-Path $bombananaDirRepo "package.ps1") -GameDir $BombananaDir
        $ver = $Version
        if (-not $ver) {
            $pluginCs = Get-Content -Raw (Join-Path $bombananaDirRepo "mod\Plugin.cs")
            if ($pluginCs -match 'PluginVersion\s*=\s*"([^"]+)"') { $ver = $Matches[1] }
            else { throw "Could not read PluginVersion from bombanana mod\Plugin.cs; pass -Version." }
        }
        & (Join-Path $repoRoot "scripts\publish-release.ps1") -Game "bombanana" -Version $ver -MinVersion $MinVersion -Notes $Notes -Assets @(
            (Join-Path $bombananaDirRepo "BombananaRoomRelay-Mod.zip"),
            (Join-Path $bombananaDirRepo "BombananaRoomRelay-Pack.zip")
        )
    }

    "crack-install" {
        $modProj = Join-Path $crackDirRepo "mod"
        $updaterProj = Join-Path $crackDirRepo "updater"
        $pluginDir = Join-Path $CrackDir "BepInEx\plugins\CrackRoomRelay"
        $patcherDir = Join-Path $CrackDir "BepInEx\patchers\RoomRelayUpdater"
        Push-Location $modProj
        try {
            dotnet build -c Release -p:CrackDir="$CrackDir" --nologo
            if ($LASTEXITCODE -ne 0) { throw "dotnet build (mod) failed." }
        }
        finally {
            Pop-Location
        }
        Push-Location $updaterProj
        try {
            dotnet build -c Release -p:CrackDir="$CrackDir" --nologo
            if ($LASTEXITCODE -ne 0) { throw "dotnet build (updater) failed." }
        }
        finally {
            Pop-Location
        }
        New-Item -ItemType Directory -Force -Path $pluginDir | Out-Null
        Copy-Item -Force (Join-Path $modProj "bin\Release\CrackRoomRelay.dll") $pluginDir
        New-Item -ItemType Directory -Force -Path $patcherDir | Out-Null
        Copy-Item -Force (Join-Path $updaterProj "bin\Release\RoomRelayUpdater.dll") $patcherDir
        Write-Host "Installed CrackRoomRelay.dll and RoomRelayUpdater.dll to: $CrackDir\BepInEx"
    }

    "crack-run" {
        Get-Process -Name "CRACK" -ErrorAction SilentlyContinue | Stop-Process -Force
        Start-Sleep -Milliseconds 500
        & $PSCommandPath crack-install -CrackDir $CrackDir
        Start-Process -FilePath (Join-Path $CrackDir "CRACK.exe") -WorkingDirectory $CrackDir
    }

    "crack-pack" {
        $params = @{ GameDir = $CrackDir }
        if ($Mod) { $params.Mod = $true }
        if ($Pack) { $params.Pack = $true }
        & (Join-Path $crackDirRepo "package.ps1") @params
    }

    "crack-publish" {
        & (Join-Path $crackDirRepo "package.ps1") -GameDir $CrackDir
        $ver = $Version
        if (-not $ver) {
            $pluginCs = Get-Content -Raw (Join-Path $crackDirRepo "mod\Plugin.cs")
            if ($pluginCs -match 'PluginVersion\s*=\s*"([^"]+)"') { $ver = $Matches[1] }
            else { throw "Could not read PluginVersion from crack mod\Plugin.cs; pass -Version." }
        }
        & (Join-Path $repoRoot "scripts\publish-release.ps1") -Game "crack" -Version $ver -MinVersion $MinVersion -Notes $Notes -Assets @(
            (Join-Path $crackDirRepo "dist\CrackRoomRelay-Mod.zip"),
            (Join-Path $crackDirRepo "dist\CrackRoomRelay-Pack.zip")
        )
    }

    "smoke" {
        Invoke-SmokeCheck -BaseUrl $WorkerUrl
    }

    "help" {
        Get-Help $PSCommandPath -Examples
    }
}
