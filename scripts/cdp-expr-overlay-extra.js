// Overlay extras probe (read by scripts/cdp-eval.mjs --file).
JSON.stringify({
  setupBtn: !!document.querySelector('button[title^="Open setup"]'),
  gapToggle: !!document.querySelector('.gaptoggle'),
  gapItems: document.querySelectorAll('.gapitem').length,
  vadbar: !!document.querySelector('.vadbar'),
})