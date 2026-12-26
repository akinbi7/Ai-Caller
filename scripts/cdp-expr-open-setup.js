// Click the overlay's setup (gear) button.
(() => {
  const b = document.querySelector('button[title^="Open setup"]')
  if (b) b.click()
  return b ? 'clicked' : 'missing'
})()