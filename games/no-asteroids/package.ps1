param(
    [string]$GameDir = $env:NO_ASTEROIDS_DIR,
    [string]$OutputZip = "$PSScriptRoot\NoAsteroids-RoomRelay-Mod.zip",
    [switch]$Install = $false
)

$ErrorActionPreference = "Stop"

$staging = Join-Path $env:TEMP ("no-asteroids-mod-" + [Guid]::NewGuid().ToString("N"))

try {
    New-Item -ItemType Directory -Force -Path (Join-Path $staging "resources\app") | Out-Null

    # 1. Stage mod files from repo (no logs, test profiles, or zips).
    Copy-Item -Force (Join-Path $PSScriptRoot "resources\app\*") (Join-Path $staging "resources\app")
    Copy-Item -Force (Join-Path $PSScriptRoot "install.bat") $staging
    Copy-Item -Force (Join-Path $PSScriptRoot "uninstall.bat") $staging
    Copy-Item -Force (Join-Path $PSScriptRoot "room-relay.json") $staging

    $readme = Join-Path $PSScriptRoot "README.txt"
    if (Test-Path $readme) {
        Copy-Item -Force $readme $staging
    }

    # 2. Optionally install directly into a local No Asteroids folder.
    if ($Install) {
        if (-not $GameDir) {
            throw "Specify -GameDir or set NO_ASTEROIDS_DIR when using -Install."
        }
        if (-not (Test-Path (Join-Path $GameDir "No Asteroids.exe"))) {
            throw "No Asteroids.exe not found in: $GameDir"
        }
        New-Item -ItemType Directory -Force -Path (Join-Path $GameDir "resources\app") | Out-Null
        Copy-Item -Force (Join-Path $staging "resources\app\*") (Join-Path $GameDir "resources\app")
        Copy-Item -Force (Join-Path $staging "install.bat") $GameDir
        Copy-Item -Force (Join-Path $staging "uninstall.bat") $GameDir
        if (-not (Test-Path (Join-Path $GameDir "room-relay.json"))) {
            Copy-Item -Force (Join-Path $staging "room-relay.json") $GameDir
        }
        Write-Host "Installed No Asteroids Room Relay mod to: $GameDir"
    }

    # 3. Create distributable zip using .NET ZipFile.
    if (Test-Path $OutputZip) { Remove-Item -Force $OutputZip }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [System.IO.Compression.ZipFile]::CreateFromDirectory($staging, $OutputZip, [System.IO.Compression.CompressionLevel]::Optimal, $false)
    Write-Host "Created mod zip: $OutputZip"
}
finally {
    if (Test-Path $staging) { Remove-Item -Recurse -Force $staging }
}
