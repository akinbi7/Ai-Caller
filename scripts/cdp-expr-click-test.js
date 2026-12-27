// Click the "Test" button on the first provider row.
(() => {
  const row = document.querySelector('.cloud-provider')
  if (!row) return 'no-row'
  const btn = Array.from(row.querySelectorAll('button')).find((b) => b.textContent === 'Test')
  if (!btn) return 'no-btn'
  btn.click()
  return 'clicked'
})()