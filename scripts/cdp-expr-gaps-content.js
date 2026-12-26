// Skill-gaps section content probe (read by scripts/cdp-eval.mjs --file).
JSON.stringify({
  header: (document.querySelector('.setup-header h1') || {}).textContent || null,
  toolbar: !!document.querySelector('.setup-gaps-toolbar'),
  jdOptions: Array.from(document.querySelectorAll('.setup-gaps-toolbar select option')).map((o) => o.textContent),
  coverage: (document.querySelector('.setup-coverage-labels') || {}).textContent || null,
  rows: Array.from(document.querySelectorAll('.setup-gaprow')).map((r) => ({
    badge: (r.querySelector('.setup-gapbadge') || {}).textContent || null,
    req: (r.querySelector('.setup-gapreq') || {}).textContent || null,
    bridge: (r.querySelector('.setup-gapbridge') || {}).textContent || null,
  })),
  empty: (document.querySelector('.setup-empty') || {}).textContent || null,
  error: (document.querySelector('.setup-error') || {}).textContent || null,
})