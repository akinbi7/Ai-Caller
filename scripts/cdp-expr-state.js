// Overlay state probe (read by scripts/cdp-eval.mjs --file).
JSON.stringify({
  vadbar: !!document.querySelector('.vadbar'),
  pipetag: (document.querySelector('.pipetag') || {}).textContent || null,
  pipetagClass: (document.querySelector('.pipetag') || {}).className || null,
  them: (document.querySelector('.vadind.them') || {}).className || null,
  me: (document.querySelector('.vadind.me') || {}).className || null,
  sidecarWarn: (document.querySelector('.warn') || {}).textContent || null,
})