// Click the "Settings" nav button in the setup window.
(() => {
  const b = Array.from(document.querySelectorAll('.setup-navbtn')).find((x) =>
    x.textContent.includes('Settings'),
  )
  if (b) b.click()
  return b ? 'clicked' : 'missing'
})()