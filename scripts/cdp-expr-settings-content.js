// Settings-section content probe (read by scripts/cdp-eval.mjs --file).
JSON.stringify({
  header: (document.querySelector('.setup-header h1') || {}).textContent || null,
  fields: Array.from(document.querySelectorAll('.setup-field label')).map((l) => l.textContent),
  selects: Array.from(document.querySelectorAll('.setup-field select')).map((s) => ({
    value: s.value,
    options: Array.from(s.options).map((o) => o.value),
  })),
  notes: Array.from(document.querySelectorAll('.setup-field-note')).map((n) => n.textContent),
  path: (document.querySelector('.setup-path') || {}).textContent || null,
  error: (document.querySelector('.setup-error') || {}).textContent || null,
})