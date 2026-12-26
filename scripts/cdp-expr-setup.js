// Setup-window DOM probe (read by scripts/cdp-eval.mjs --file).
JSON.stringify({
  root: !!document.querySelector('.setup-root'),
  nav: Array.from(document.querySelectorAll('.setup-navbtn')).map((b) => b.textContent),
  header: (document.querySelector('.setup-header h1') || {}).textContent || null,
  empty: (document.querySelector('.setup-empty') || {}).textContent || null,
  docs: Array.from(document.querySelectorAll('.setup-nav-doc-title')).map((e) => e.textContent),
  local: (document.querySelector('.setup-local') || {}).textContent || null,
  error: (document.querySelector('.setup-error') || {}).textContent || null,
  progress: (document.querySelector('.setup-progress') || {}).textContent || null,
})