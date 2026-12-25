# Downloads the Silero VAD ONNX model used by electron/audio/vad.ts.
# Source: snakers4/silero-vad (master) -> src/silero_vad/data/silero_vad_16k_sequence.onnx
#
# Why the sequence export and not the streaming silero_vad.onnx: the streaming
# graph produces degenerate probabilities under onnxruntime-node (speech and
# tones both score ~0.04). The sequence export is the same computation batched
# and detects reliably.
# Contract validated against onnxruntime-node: inputs input[N,576] f32
# (64 context + 512 frame samples per row), h[1,1,128] f32, c[1,1,128] f32;
# outputs speech_probs[N], hn[1,1,128], cn[1,1,128].
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$outDir = Join-Path $root 'resources\models'
$out = Join-Path $outDir 'silero_vad_16k_sequence.onnx'

New-Item -ItemType Directory -Force -Path $outDir | Out-Null
# -sS: silent progress (curl writes the progress bar to stderr, which PS 5.1
# turns into a terminating NativeCommandError when output is redirected).
$ErrorActionPreference = 'Continue'
curl.exe -sS -L --connect-timeout 20 -o $out `
  'https://raw.githubusercontent.com/snakers4/silero-vad/master/src/silero_vad/data/silero_vad_16k_sequence.onnx'
$curlExit = $LASTEXITCODE
$ErrorActionPreference = 'Stop'
if ($curlExit -ne 0) { throw "curl failed ($curlExit)" }

$size = (Get-Item $out).Length
if ($size -lt 1000000) {
  throw "downloaded file too small ($size bytes) - likely an HTML error page"
}
Write-Host "silero_vad_16k_sequence.onnx -> $out ($size bytes)"
