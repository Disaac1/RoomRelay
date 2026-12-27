param(
    [string]$GameDir = $(if ($env:STS2_DIR) { $env:STS2_DIR } else { "C:\Program Files (x86)\Steam\steamapps\common\Slay the Spire 2" }),
    [string]$OutputZip = "$PSScriptRoot\Sts2RoomRelay-Modpack.zip",
    [switch]$IncludeInstalledMods = $false,
    [switch]$Install = $false
)

$ErrorActionPreference = "Stop"

$gameRoot = $GameDir
$modsDir = Join-Path $gameRoot "mods"
$workshopDir = Join-Path (Split-Path -Parent (Split-Path -Parent $gameRoot)) "workshop\content\2868840"
$staging = Join-Path $env:TEMP ("sts2-modpack-" + [Guid]::NewGuid().ToString("N"))

try {
    New-Item -ItemType Directory -Force -Path (Join-Path $staging "mods") | Out-Null

    # 1. Build Sts2RoomRelay in Release mode.
    Write-Host "Building Sts2RoomRelay..."
    $modProj = Join-Path $PSScriptRoot "mod"
    Push-Location $modProj
    dotnet build -c Release -p:Sts2GameDir="$gameRoot\data_sts2_windows_x86_64" --nologo
    if ($LASTEXITCODE -ne 0) { throw "dotnet build failed." }
    Pop-Location

    if ($Install) {
        $installDir = Join-Path $modsDir "Sts2RoomRelay"
        New-Item -ItemType Directory -Force -Path $installDir | Out-Null
        Copy-Item -Force (Join-Path $modProj "bin\Release\Sts2RoomRelay.dll") $installDir
        Copy-Item -Force (Join-Path $modProj "Sts2RoomRelay.json") $installDir
        Write-Host "Installed Sts2RoomRelay to: $installDir"
    }

    # 2. Bundle Sts2RoomRelay with pre-configured Worker URL.
    $relayOut = Join-Path $staging "mods\Sts2RoomRelay"
    New-Item -ItemType Directory -Force -Path $relayOut | Out-Null
    Copy-Item -Force (Join-Path $modProj "bin\Release\Sts2RoomRelay.dll") $relayOut
    Copy-Item -Force (Join-Path $modProj "Sts2RoomRelay.json") $relayOut

    $liveConfig = Join-Path $modsDir "Sts2RoomRelay\config.json"
    if (Test-Path $liveConfig) {
        $cfg = Get-Content $liveConfig -Raw | ConvertFrom-Json
        # Keep Worker URL, STUN servers, port & timeout; strip personal PlayerName & RecentRooms.
        $cleanCfg = [ordered]@{
            RelayServerUrl     = $cfg.RelayServerUrl
            StunServers        = $cfg.StunServers
            LocalEnetPort      = $cfg.LocalEnetPort
            HolePunchTimeoutMs = $cfg.HolePunchTimeoutMs
            UseRoomRelay       = $true
        }
        $cleanCfg | ConvertTo-Json -Depth 4 | Set-Content (Join-Path $relayOut "config.json") -Encoding UTF8
    }

    # 3. Optionally bundle other local mods found in <GameDir>/mods.
    if ($IncludeInstalledMods -and (Test-Path $modsDir)) {
        Get-ChildItem $modsDir -Directory | Where-Object { $_.Name -ne "Sts2RoomRelay" } | ForEach-Object {
            Write-Host "Bundling local mod: $($_.Name)"
            Copy-Item -Recurse -Force $_.FullName (Join-Path $staging "mods\$($_.Name)")
        }
    }

    # 4. Generate README_FRIENDS.txt and optionally bundle installed Steam Workshop mods.
    $links = New-Object System.Collections.Generic.List[string]
    if ($IncludeInstalledMods) {
        $links.Add("Slay the Spire 2 Modpack — Included Mods & Steam Workshop Links")
        $links.Add("===============================================================")
    } else {
        $links.Add("Slay the Spire 2 — Sts2RoomRelay Mod")
        $links.Add("====================================")
    }
    $links.Add("")
    $links.Add("HOW TO INSTALL:")
    $links.Add("1. Extract the 'mods' folder from this zip into your Slay the Spire 2 folder:")
    $links.Add("   ...\steamapps\common\Slay the Spire 2\mods\")
    $links.Add("2. Launch the game normally. All mods load automatically.")
    $links.Add("3. In Multiplayer, you can toggle between Room Relay / Direct IP and Steam Lobbies.")

    if ($IncludeInstalledMods -and (Test-Path $workshopDir)) {
        $links.Add("")
        $links.Add("WORKSHOP MODS INCLUDED (optional Steam subscribe links for auto-updates):")
        Get-ChildItem $workshopDir -Directory | ForEach-Object {
            $wid = $_.Name
            $manifestFile = Get-ChildItem $_.FullName -Filter "*.json" -Recurse | Select-Object -First 1
            if ($null -eq $manifestFile) { return }
            $manifest = Get-Content $manifestFile.FullName -Raw | ConvertFrom-Json
            $modId = if ($manifest.id) { $manifest.id } else { $wid }
            $modName = if ($manifest.name) { $manifest.name } else { $modId }
            $modVer = if ($manifest.version) { $manifest.version } else { "?" }

            Write-Host "Bundling Workshop mod: $modName ($modId v$modVer)"
            $dest = Join-Path $staging "mods\$modId"
            Copy-Item -Recurse -Force $manifestFile.Directory.FullName $dest
            $links.Add("- $modName (v$modVer): https://steamcommunity.com/sharedfiles/filedetails/?id=$wid")
        }
    }

    $links | Set-Content (Join-Path $staging "README_FRIENDS.txt") -Encoding UTF8

    # 5. Zip everything using .NET ZipFile (fast, no console progress bar quirk).
    if (Test-Path $OutputZip) { Remove-Item -Force $OutputZip }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [System.IO.Compression.ZipFile]::CreateFromDirectory($staging, $OutputZip, [System.IO.Compression.CompressionLevel]::Optimal, $false)
    Write-Host "Created modpack: $OutputZip"
}
finally {
    if (Test-Path $staging) { Remove-Item -Recurse -Force $staging }
}
