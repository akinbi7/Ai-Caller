# Downloads the local embedding model (all-MiniLM-L6-v2: ONNX + BERT vocab)
# used by electron/audio/../library/embedder.ts. Gitignored like the other
# model binaries; nothing here needs an API key or network at runtime.
#
# Layout: resources\models\embeddings\<name>\{model.onnx, vocab.txt}
# Swapping models later = drop another <name> folder there and point the
# embeddingModel setting (or EMBEDDING_MODEL env) at it.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$dir = Join-Path $root 'resources\models\embeddings\all-MiniLM-L6-v2'
New-Item -ItemType Directory -Force -Path $dir | Out-Null

# ONNX candidates, tried in order (first success wins).
$onnxUrls = @(
  'https://huggingface.co/onnx-community/all-MiniLM-L6-v2/resolve/main/onnx/model.onnx',
  'https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2/resolve/main/onnx/model.onnx'
)
$vocabUrl = 'https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2/resolve/main/vocab.txt'

$ErrorActionPreference = 'Continue'
$ok = $false
foreach ($u in $onnxUrls) {
  Write-Host "trying ONNX: $u"
  curl.exe -sS -f -L --connect-timeout 30 --retry 5 --retry-delay 5 --retry-all-errors --speed-time 120 --speed-limit 500 -o (Join-Path $dir 'model.onnx') $u
  if ($LASTEXITCODE -eq 0 -and (Test-Path (Join-Path $dir 'model.onnx')) -and (Get-Item (Join-Path $dir 'model.onnx')).Length -gt 10000000) {
    $ok = $true
    break
  }
  Remove-Item (Join-Path $dir 'model.onnx') -ErrorAction SilentlyContinue
}
$ErrorActionPreference = 'Stop'
if (-not $ok) { throw 'could not download the ONNX model from any candidate URL' }

Write-Host 'downloading vocab.txt ...'
curl.exe -sS -f -L --connect-timeout 30 --retry 5 --retry-delay 5 --retry-all-errors --speed-time 120 --speed-limit 500 -o (Join-Path $dir 'vocab.txt') $vocabUrl
if ($LASTEXITCODE -ne 0) { throw 'vocab.txt download failed' }

$onnxMb = [math]::Round((Get-Item (Join-Path $dir 'model.onnx')).Length / 1MB, 1)
$vocabKb = [math]::Round((Get-Item (Join-Path $dir 'vocab.txt')).Length / 1KB, 1)
Write-Host "all-MiniLM-L6-v2 -> $dir (model $onnxMb MB, vocab $vocabKb KB)"
