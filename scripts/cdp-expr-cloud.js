// Cloud/API settings probe (read by scripts/cdp-eval.mjs --file).
JSON.stringify({
  cloudBlock: !!document.querySelector('.cloud-settings'),
  caps: Array.from(document.querySelectorAll('.cloud-cap-label')).map((e) => e.textContent),
  modeSelects: Array.from(document.querySelectorAll('.cloud-cap select option')).map((o) => o.value),
  providers: Array.from(document.querySelectorAll('.cloud-provider-label')).map((e) => e.textContent),
  keyDots: Array.from(document.querySelectorAll('.cloud-keydot')).map((e) => e.textContent),
  addBtn: Array.from(document.querySelectorAll('.cloud-block-title button')).some((b) =>
    b.textContent.includes('Add provider'),
  ),
  error: (document.querySelector('.setup-error') || {}).textContent || null,
})