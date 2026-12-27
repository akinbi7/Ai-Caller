// Onboarding probe (run against the ?win=setup window).
(() => {
  const q = (s) => (document.querySelector(s) || {}).textContent || null
  return JSON.stringify({
    header: q('.setup-header h1'),
    hasStartNav: !!Array.from(document.querySelectorAll('.setup-navbtn')).find((b) =>
      b.textContent.includes('Get started'),
    ),
    welcome: q('.onboard-welcome h2'),
    checklist: Array.from(document.querySelectorAll('.onboard-item-label')).map((e) =>
      e.textContent.trim(),
    ),
    checks: Array.from(document.querySelectorAll('.onboard-check')).map((e) => e.textContent.trim()),
    status: q('.onboard-ready') || q('.onboard-warn'),
  })
})()