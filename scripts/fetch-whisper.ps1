# Downloads the whisper.cpp Windows CPU binary + a Whisper model into
# resources\whisper\ (gitignored - binaries never enter the repo).
#
# Swapping models later: re-run with -Model <file>, e.g.
#   pwsh -File scripts\fetch-whisper.ps1 -Model ggml-small.en.bin
# or point the app at any model via WHISPER_MODEL / whisper-config.json
# (see docs/architecture.md, M3 notes). Nothing in the code changes.
param(
  [string]$Model = 'ggml-tiny.en.bin'
)
$ErrorActionPreference = 'Stop'

# Pinned binary build: version-tagged releases (v1.9.x) ship source only;
# the commit-tagged releases carry the prebuilt Windows zips.
$Tag = 'b5907'
$Asset = 'whisper-bin-x64.zip'
$ZipUrl = "https://github.com/ggml-org/whisper.cpp/releases/download/$Tag/$Asset"
$ModelUrl = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/$Model"

$root = Split-Path $PSScriptRoot -Parent
$dir = Join-Path $root 'resources\whisper'
$modelDir = Join-Path $dir 'models'
$modelPath = Join-Path $modelDir $Model
# NOTE: use the full temp path - $env:TEMP can be an 8.3 short name that
# Remove-Item rejects on some systems.
$zip = Join-Path ([System.IO.Path]::GetTempPath()) "whisper-bin-$Tag.zip"

New-Item -ItemType Directory -Force -Path $dir, $modelDir | Out-Null

Write-Host "downloading $Asset ($Tag)..."
# -sS: silent progress (curl writes the progress bar to stderr, which PS 5.1
# turns into a terminating NativeCommandError when output is redirected).
# Retries + stall-detection: CI egress to release/CDN hosts is transient-flaky
# on large files; -f makes HTTP errors retryable instead of saving a bad page.
$ErrorActionPreference = 'Continue'
curl.exe -sS -f -L --connect-timeout 30 --retry 5 --retry-delay 5 --retry-all-errors --speed-time 120 --speed-limit 500 -o $zip $ZipUrl
$curlExit = $LASTEXITCODE
$ErrorActionPreference = 'Stop'
if ($curlExit -ne 0) { throw "curl failed ($curlExit)" }
if ((Get-Item $zip).Length -lt 1000000) { throw 'zip too small - likely an error page' }

Write-Host 'extracting...'
New-Item -ItemType Directory -Force -Path $dir | Out-Null; & "$env:SystemRoot\System32\tar.exe" -xf $zip -C $dir; if ($LASTEXITCODE -ne 0) { throw "extraction failed" }
Remove-Item $zip -ErrorAction SilentlyContinue

# Current release zips nest everything under Release\ and ship the CLI as
# whisper-cli.exe; flatten so the app can resolve resources\whisper\whisper-cli.exe.
$releaseDir = Join-Path $dir 'Release'
if (Test-Path (Join-Path $releaseDir 'whisper-cli.exe')) {
  Get-ChildItem $releaseDir | Move-Item -Destination $dir -Force
  Remove-Item $releaseDir -Recurse -Force
}

$cli = Join-Path $dir 'whisper-cli.exe'
if (-not (Test-Path $cli)) { throw 'whisper-cli.exe not found after extract' }

if (-not (Test-Path $modelPath) -or (Get-Item $modelPath).Length -lt 5000000) {
  Write-Host "downloading model $Model..."
  $ErrorActionPreference = 'Continue'
  curl.exe -sS -f -L --connect-timeout 30 --retry 5 --retry-delay 5 --retry-all-errors --speed-time 120 --speed-limit 500 -o $modelPath $ModelUrl
  $curlExit = $LASTEXITCODE
  $ErrorActionPreference = 'Stop'
  if ($curlExit -ne 0) { throw "model curl failed ($curlExit)" }
}

$exeMb = [math]::Round((Get-Item $cli).Length / 1MB, 1)
$modMb = [math]::Round((Get-Item $modelPath).Length / 1MB, 1)
Write-Host "whisper-cli.exe -> $dir ($exeMb MB)"
Write-Host "model        -> $modelPath ($modMb MB)"
Write-Host 'done. Run: whisper-cli.exe -h to inspect CLI flags.'
