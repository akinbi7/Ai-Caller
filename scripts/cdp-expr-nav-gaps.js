// Click the "Skill gaps" nav button in the setup window.
(() => {
  const b = Array.from(document.querySelectorAll('.setup-navbtn')).find((x) =>
    x.textContent.includes('Skill gaps'),
  )
  if (b) b.click()
  return b ? 'clicked' : 'missing'
})()