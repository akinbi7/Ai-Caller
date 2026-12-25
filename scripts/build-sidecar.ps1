# Builds AudioTap.exe (self-contained, x64, trimmed) into resources\AudioTap\
# which electron-builder ships via extraResources.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$proj = Join-Path $root 'sidecar\AudioTap\AudioTap.csproj'
$out  = Join-Path $root 'resources\AudioTap'

if (Test-Path $out) { Remove-Item $out -Recurse -Force }

# TrimMode=partial: NAudio's Core Audio COM interop breaks under TrimMode=full.
dotnet publish $proj -c Release -r win-x64 --self-contained true `
  -p:PublishTrimmed=true -p:TrimMode=partial -p:PublishSingleFile=true `
  -p:EnableCompressionInSingleFile=true `
  -o $out

if ($LASTEXITCODE -ne 0) { throw "dotnet publish failed ($LASTEXITCODE)" }

# Smoke test: device enumeration must work (exercises COM + NAudio under trimming).
$p = Start-Process -FilePath (Join-Path $out 'AudioTap.exe') -ArgumentList '--devices' `
  -RedirectStandardOutput (Join-Path $root 'devices.out.txt') `
  -RedirectStandardError (Join-Path $root 'devices.err.txt') -PassThru -Wait
if ($p.ExitCode -ne 0) {
  Get-Content (Join-Path $root 'devices.err.txt') -ErrorAction SilentlyContinue
  throw "AudioTap --devices smoke test failed (exit $($p.ExitCode))"
}
Get-Content (Join-Path $root 'devices.out.txt')

Write-Host "AudioTap built -> $out"