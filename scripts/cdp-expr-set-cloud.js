// Set the first capability (STT) routing select to "cloud" via the native
// setter so React's onChange fires.
(() => {
  const sel = document.querySelector('.cloud-cap select')
  if (!sel) return 'no-select'
  const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set
  setter.call(sel, 'cloud')
  sel.dispatchEvent(new Event('change', { bubbles: true }))
  return 'set-cloud'
})()