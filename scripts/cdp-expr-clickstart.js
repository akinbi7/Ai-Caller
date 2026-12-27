(() => {
  const b = Array.from(document.querySelectorAll('.setup-navbtn')).find((x) =>
    x.textContent.includes('Get started'),
  )
  if (b) {
    b.click()
    return 'clicked Get started'
  }
  return 'no Get started button'
})()