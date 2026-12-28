<#
.SYNOPSIS
  Publishes a per-game GitHub Release (<game>-v<version>) with packaged zip asset(s).
  The GitHub Action .github/workflows/sync-release.yml automatically updates the Worker's
  /api/v2/<game>/version config once the release is published.
#>
param(
    [Parameter(Mandatory = $true)]
    [string]$Game,

    [Parameter(Mandatory = $true)]
    [string]$Version,

    [Parameter(Mandatory = $true)]
    [string[]]$Assets,

    [string]$Title = "",
    [string]$MinVersion = "",
    [string]$Notes = "",
    [string]$Repo = "Disaac1/RoomRelay"
)

$ErrorActionPreference = "Stop"

$ghCmd = Get-Command gh -ErrorAction SilentlyContinue
$ghExe = if ($ghCmd) { $ghCmd.Source } elseif (Test-Path "C:\Program Files\GitHub CLI\gh.exe") { "C:\Program Files\GitHub CLI\gh.exe" } else { $null }
if (-not $ghExe) {
    throw "GitHub CLI (gh) not found. Install with: winget install GitHub.cli  then run: gh auth login"
}

foreach ($asset in $Assets) {
    if (-not (Test-Path $asset)) {
        throw "Release asset not found: $asset"
    }
}

$primaryAsset = $Assets | Where-Object { $_ -match '-Mod\.zip$' } | Select-Object -First 1
if (-not $primaryAsset) { $primaryAsset = $Assets[0] }
$sha256 = (Get-FileHash -Path $primaryAsset -Algorithm SHA256).Hash.ToLowerInvariant()

$tag = "$Game-v$Version"
if (-not $Title) { $Title = "$Game RoomRelay v$Version" }
$bodyLines = @()
if ($Notes) { $bodyLines += $Notes }
else { $bodyLines += "Room Relay update for $Game." }
if ($MinVersion) { $bodyLines += ""; $bodyLines += "minVersion: $MinVersion" }
$bodyLines += ""
$bodyLines += "sha256: $sha256"
$body = ($bodyLines -join "`n")

Write-Host "Publishing GitHub Release $tag to $Repo ..."
$prevPref = $ErrorActionPreference
$ErrorActionPreference = "Continue"
& $ghExe release view $tag --repo $Repo 2>&1 | Out-Null
$exists = ($LASTEXITCODE -eq 0)
$ErrorActionPreference = $prevPref
if ($exists) {
    & $ghExe release upload $tag @Assets --repo $Repo --clobber
    if ($LASTEXITCODE -ne 0) { throw "gh release upload failed." }
    & $ghExe release edit $tag --repo $Repo --title $Title --notes $body | Out-Null
} else {
    & $ghExe release create $tag @Assets --repo $Repo --title $Title --notes $body
    if ($LASTEXITCODE -ne 0) { throw "gh release create failed." }
}

Write-Host "Published $tag!"
foreach ($asset in $Assets) {
    $name = Split-Path -Leaf $asset
    Write-Host "  https://github.com/$Repo/releases/download/$tag/$name"
}
Write-Host "GitHub Actions (sync-release.yml) will automatically update /api/v2/$Game/version on the Worker."
