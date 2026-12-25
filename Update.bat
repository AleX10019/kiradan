@echo off
setlocal
chcp 65001 >nul
title KiraDan - Auto Updater
set "EXT_DIR=%~dp0"
set "SELF_BAT=%~f0"
(
  powershell -NoProfile -ExecutionPolicy Bypass -Command "$m = '#__' + 'PS_START__'; $parts = (Get-Content -LiteralPath $env:SELF_BAT -Raw -Encoding UTF8) -split $m, 2; if ($parts.Count -eq 2) { Invoke-Expression $parts[1] } else { Write-Host 'Updater script marker missing.' -ForegroundColor Red; exit 1 }"
  exit /b %ERRORLEVEL%
)
#__PS_START__
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$Repo = 'AleX10019/youtube-danmaku'
$ExtName = 'KiraDan'
$ExtDir = $env:EXT_DIR.TrimEnd('\', '/')

function Compare-Ver([string]$a, [string]$b) {
  $pa = ($a -replace '^v', '') -split '\.' | ForEach-Object { [int]($_ -replace '[^0-9]', '') }
  $pb = ($b -replace '^v', '') -split '\.' | ForEach-Object { [int]($_ -replace '[^0-9]', '') }
  $len = [Math]::Max($pa.Count, $pb.Count)
  for ($i = 0; $i -lt $len; $i++) {
    $va = if ($i -lt $pa.Count) { $pa[$i] } else { 0 }
    $vb = if ($i -lt $pb.Count) { $pb[$i] } else { 0 }
    if ($va -ne $vb) { return $va.CompareTo($vb) }
  }
  return 0
}

function Finish([int]$code) {
  if ($env:YT_UPDATER_NO_PAUSE -ne '1') {
    Write-Host ''
    Read-Host 'Press Enter to close (Nhan Enter de dong)' | Out-Null
  }
  exit $code
}

Write-Host ''
Write-Host "========================================" -ForegroundColor Cyan
Write-Host "  $ExtName - GitHub Auto Updater" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan
Write-Host "Folder : $ExtDir" -ForegroundColor DarkGray

$manifestPath = Join-Path $ExtDir 'manifest.json'
$localVer = '0.0.0'
if (Test-Path -LiteralPath $manifestPath) {
  try {
    $localVer = (Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json).version
  } catch { }
}
Write-Host "Current: v$localVer"

Write-Host 'Checking GitHub for the latest release...' -ForegroundColor Gray
$headers = @{
  'User-Agent' = 'KiraDan-Updater/1.0'
  'Accept'     = 'application/vnd.github+json'
}

try {
  $release = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/releases/latest" -Headers $headers -TimeoutSec 20
} catch {
  Write-Host ''
  Write-Host "Failed to connect to GitHub: $($_.Exception.Message)" -ForegroundColor Red
  Finish 1
}

$latestTag = [string]$release.tag_name
$latestVer = $latestTag -replace '^v', ''
$zipAsset = $release.assets | Where-Object { $_.name -like '*.zip' } | Select-Object -First 1
$shaAsset = $release.assets | Where-Object { $_.name -like '*.sha256' } | Select-Object -First 1
if (-not $zipAsset) {
  Write-Host "No .zip asset found in release $latestTag." -ForegroundColor Red
  Finish 1
}

Write-Host "Latest : v$latestVer" -ForegroundColor Green

$cmp = Compare-Ver $latestVer $localVer
if ($cmp -le 0) {
  Write-Host ''
  Write-Host "You are already on the latest version (v$localVer)!" -ForegroundColor Green
  if ($env:YT_UPDATER_NO_PAUSE -eq '1') { Finish 0 }
  $ans = Read-Host 'Reinstall anyway? (y/N)'
  if ($ans -notmatch '^[yY]') { Finish 0 }
} else {
  Write-Host ''
  Write-Host "Updating v$localVer -> v$latestVer..." -ForegroundColor Yellow
}

$tmpId = [Guid]::NewGuid().ToString('N').Substring(0, 8)
$tmpZip = Join-Path $env:TEMP "ytdm-update-$tmpId.zip"
$tmpSha = Join-Path $env:TEMP "ytdm-update-$tmpId.sha256"
$tmpDir = Join-Path $env:TEMP "ytdm-update-$tmpId"

try {
  Write-Host "Downloading $($zipAsset.name)..." -ForegroundColor Cyan
  Invoke-WebRequest -Uri $zipAsset.browser_download_url -OutFile $tmpZip -Headers $headers -UseBasicParsing -TimeoutSec 60

  if ($shaAsset) {
    Write-Host 'Verifying SHA-256 checksum...' -ForegroundColor Cyan
    Invoke-WebRequest -Uri $shaAsset.browser_download_url -OutFile $tmpSha -Headers $headers -UseBasicParsing -TimeoutSec 20
    $expectedHash = ((Get-Content -LiteralPath $tmpSha -Raw -Encoding UTF8).Trim() -split '\s+')[0].ToLowerInvariant()
    $actualHash = (Get-FileHash -LiteralPath $tmpZip -Algorithm SHA256).Hash.ToLowerInvariant()
    if (-not $expectedHash -or $expectedHash -ne $actualHash) {
      throw "SHA-256 verification failed! Expected $expectedHash, got $actualHash."
    }
    Write-Host "SHA-256 verified OK ($($actualHash.Substring(0, 12))...)" -ForegroundColor Green
  }

  Write-Host 'Extracting package...' -ForegroundColor Cyan
  Expand-Archive -LiteralPath $tmpZip -DestinationPath $tmpDir -Force

  $extractedManifest = Get-ChildItem -LiteralPath $tmpDir -Filter 'manifest.json' -Recurse -File | Select-Object -First 1
  if (-not $extractedManifest) {
    throw 'Downloaded archive does not contain manifest.json.'
  }
  $srcRoot = $extractedManifest.Directory.FullName

  Write-Host 'Installing files...' -ForegroundColor Cyan
  Get-ChildItem -LiteralPath $srcRoot -Force | ForEach-Object {
    if ($_.Name -eq '.git') { return }
    $dest = Join-Path $ExtDir $_.Name
    if ($_.PSIsContainer) {
      Copy-Item -LiteralPath $_.FullName -Destination $ExtDir -Recurse -Force
    } else {
      Copy-Item -LiteralPath $_.FullName -Destination $dest -Force
    }
  }

  Write-Host ''
  Write-Host "SUCCESS! $ExtName updated to v$latestVer." -ForegroundColor Green
  Write-Host 'Next step: Open chrome://extensions and click Reload on KiraDan.' -ForegroundColor Yellow
  Write-Host '(Buoc cuoi: Mo chrome://extensions va bam Reload cho KiraDan.)' -ForegroundColor Yellow
  Write-Host 'All your settings & profiles are safely preserved.' -ForegroundColor DarkGray
} catch {
  Write-Host ''
  Write-Host "Update failed: $($_.Exception.Message)" -ForegroundColor Red
  Finish 1
} finally {
  if (Test-Path -LiteralPath $tmpZip) { Remove-Item -LiteralPath $tmpZip -Force -ErrorAction SilentlyContinue }
  if (Test-Path -LiteralPath $tmpSha) { Remove-Item -LiteralPath $tmpSha -Force -ErrorAction SilentlyContinue }
  if (Test-Path -LiteralPath $tmpDir) { Remove-Item -LiteralPath $tmpDir -Recurse -Force -ErrorAction SilentlyContinue }
}

Finish 0
