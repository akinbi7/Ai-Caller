// Reset the first capability routing select back to "local".
(() => {
  const sel = document.querySelector('.cloud-cap select')
  if (!sel) return 'no-select'
  const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set
  setter.call(sel, 'local')
  sel.dispatchEvent(new Event('change', { bubbles: true }))
  return 'set-local'
})()