# Runs the M4 library integration probe inside Electron.
# better-sqlite3 only loads with the Electron ABI, so plain node cannot run
# this probe. Compiles dist-electron first, then executes scripts/probe-library.cjs
# in a throwaway Electron app.
# Usage: pwsh -File scripts\run-probe-library.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent

Write-Host 'compiling electron TS...'
& (Join-Path $root 'node_modules\.bin\tsc.cmd') -p (Join-Path $root 'tsconfig.electron.json')
if ($LASTEXITCODE -ne 0) { throw "tsc failed ($LASTEXITCODE)" }

$dir = Join-Path ([System.IO.Path]::GetTempPath()) 'probe-library-app'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
Set-Content -Path (Join-Path $dir 'package.json') -Value '{"name":"probe-library","version":"1.0.0","main":"main.js"}' -Encoding ASCII

$probePath = ($root -replace '\\', '/') + '/scripts/probe-library.cjs'
$main = @"
const { app } = require('electron')
app.whenReady().then(async () => {
  try {
    const probe = require('$probePath')
    const code = await probe()
    app.exit(code)
  } catch (e) {
    console.log('PROBE_FAIL ' + (e && e.stack ? e.stack.split('\n').slice(0, 5).join(' | ') : String(e)))
    app.exit(1)
  }
})
"@
Set-Content -Path (Join-Path $dir 'main.js') -Value $main -Encoding ASCII

Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
Remove-Item Env:ELECTRON_PATH -ErrorAction SilentlyContinue
$env:PROBE_PROJECT = $root
$exe = Join-Path $root 'node_modules\electron\dist\electron.exe'

# Electron writes diagnostics to stderr; keep EAP permissive so stderr does
# not become a terminating error (PS 5.1 NativeCommandError trap).
$ErrorActionPreference = 'Continue'
& $exe $dir 2>&1 | Out-String | Write-Host
$code = $LASTEXITCODE
$ErrorActionPreference = 'Stop'
Write-Host "probe exit: $code"
exit $code