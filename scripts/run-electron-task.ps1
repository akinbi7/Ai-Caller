# Runs a CJS task module inside Electron (needed for better-sqlite3, which
# only loads with the Electron ABI). The task module exports an async function
# returning an exit code and receives PROBE_PROJECT (repo root) via env.
# Usage: pwsh -File scripts\run-electron-task.ps1 -Task scripts\seed-library.cjs
param(
  [Parameter(Mandatory = $true)]
  [string]$Task
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$taskPath = (Join-Path $root $Task) -replace '\\', '/'
if (-not (Test-Path (Join-Path $root $Task))) { throw "task not found: $Task" }

$dir = Join-Path ([System.IO.Path]::GetTempPath()) 'electron-task-app'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
Set-Content -Path (Join-Path $dir 'package.json') -Value '{"name":"electron-task","version":"1.0.0","main":"main.js"}' -Encoding ASCII

$main = @"
const { app } = require('electron')
app.whenReady().then(async () => {
  try {
    const task = require('$taskPath')
    const code = await task()
    app.exit(code)
  } catch (e) {
    console.log('TASK_FAIL ' + (e && e.stack ? e.stack.split('\n').slice(0, 5).join(' | ') : String(e)))
    app.exit(1)
  }
})
"@
Set-Content -Path (Join-Path $dir 'main.js') -Value $main -Encoding ASCII

Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
Remove-Item Env:ELECTRON_PATH -ErrorAction SilentlyContinue
$env:PROBE_PROJECT = $root
$exe = Join-Path $root 'node_modules\electron\dist\electron.exe'

$ErrorActionPreference = 'Continue'
& $exe $dir 2>&1 | Out-String | Write-Host
$code = $LASTEXITCODE
$ErrorActionPreference = 'Stop'
Write-Host "task exit: $code"
exit $code