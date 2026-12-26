# Restores the Electron-ABI native binding for better-sqlite3.
#
# Why this exists:
#  - better-sqlite3 v13+ ships only Node-ABI bundled prebuilds (no Electron
#    assets on its releases), and this machine has no C++ toolchain for
#    source builds.
#  - npm install-scripts are policy-gated in this environment, so the
#    package postinstall never runs anyway.
#  - better-sqlite3 v12.x publishes per-Electron-ABI prebuilds on GitHub
#    releases; its loader prefers build/Release over any bundled prebuild.
#
# Run after any npm install/reinstall that touches better-sqlite3:
#   pwsh -File scripts\fix-sqlite-electron.ps1
#
# -Abi is NODE_MODULE_VERSION (Electron 31.x = 125).
param(
  [int]$Abi = 125
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$pkgDir = Join-Path $root 'node_modules\better-sqlite3'
if (-not (Test-Path $pkgDir)) { throw 'better-sqlite3 not installed - run npm install first' }

$version = (Get-Content (Join-Path $pkgDir 'package.json') -Raw | ConvertFrom-Json).version
$asset = "better-sqlite3-v$version-electron-v$Abi-win32-x64.tar.gz"
$url = "https://github.com/WiseLibs/better-sqlite3/releases/download/v$version/$asset"
$tgz = Join-Path ([System.IO.Path]::GetTempPath()) $asset

Write-Host "fetching $asset ..."
$ErrorActionPreference = 'Continue'
curl.exe -sS -L -o $tgz $url
$curlExit = $LASTEXITCODE
$ErrorActionPreference = 'Stop'
if ($curlExit -ne 0) { throw "download failed ($curlExit)" }
if ((Get-Item $tgz).Length -lt 100000) {
  throw "asset too small - no prebuild published for v$version / ABI $Abi (pin an older better-sqlite3 or raise -Abi)"
}

$rel = Join-Path $pkgDir 'build\Release'
New-Item -ItemType Directory -Force -Path $rel | Out-Null
tar -xzf $tgz -C $rel --strip-components=2
Remove-Item $tgz -ErrorAction SilentlyContinue

if (-not (Test-Path (Join-Path $rel 'better_sqlite3.node'))) { throw 'binding not found after extract' }
Write-Host "better-sqlite3 v$version Electron binding installed -> $rel\better_sqlite3.node"