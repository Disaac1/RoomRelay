<#
.SYNOPSIS
  Builds, packages, and publishes a per-game GitHub Release for CRACK (tag: crack-v<version>).
  Requires GitHub CLI (`gh`): winget install GitHub.cli && gh auth login
#>
param(
    [string]$Version = "",
    [string]$MinVersion = "",
    [string]$Notes = "Room Relay update for CRACK.",
    [string]$GameDir = $(if ($env:CRACK_DIR) { $env:CRACK_DIR } else { "C:\Users\disaac1\Downloads\Crack" }),
    [string]$Repo = "Disaac1/RoomRelay"
)

$ErrorActionPreference = "Stop"

if (-not $Version) {
    $pluginCs = Get-Content -Raw (Join-Path $PSScriptRoot "mod\Plugin.cs")
    if ($pluginCs -match 'PluginVersion\s*=\s*"([^"]+)"') {
        $Version = $Matches[1]
    } else {
        throw "Could not read PluginVersion from mod\Plugin.cs; pass -Version explicitly."
    }
}
if (-not $MinVersion) { $MinVersion = $Version }

$tag = "crack-v$Version"
& (Join-Path $PSScriptRoot "package.ps1") -GameDir $GameDir

$modZip = Join-Path $PSScriptRoot "dist\CrackRoomRelay-Mod.zip"
$packZip = Join-Path $PSScriptRoot "dist\CrackRoomRelay-Pack.zip"

if (-not (Get-Command gh -ErrorAction SilentlyContinue)) {
    throw "GitHub CLI (gh) not found. Install with: winget install GitHub.cli  then run: gh auth login"
}

Write-Host "Publishing GitHub Release $tag to $Repo ..."
gh release view $tag --repo $Repo *> $null
if ($LASTEXITCODE -eq 0) {
    gh release upload $tag $modZip $packZip --repo $Repo --clobber
} else {
    gh release create $tag $modZip $packZip --repo $Repo --title "CRACK RoomRelay v$Version" --notes $Notes
}
if ($LASTEXITCODE -ne 0) { throw "gh release failed." }

$modUrl = "https://github.com/$Repo/releases/download/$tag/CrackRoomRelay-Mod.zip"
$packUrl = "https://github.com/$Repo/releases/download/$tag/CrackRoomRelay-Pack.zip"

Write-Host ""
Write-Host "Published!"
Write-Host "  Mod zip : $modUrl"
Write-Host "  Pack zip: $packUrl"
Write-Host ""
Write-Host "Worker /api/v2/crack/version values:"
Write-Host "  latestVersion: $Version"
Write-Host "  minVersion   : $MinVersion"
Write-Host "  downloadUrl  : $modUrl"
Write-Host "  releaseNotes : $Notes"
