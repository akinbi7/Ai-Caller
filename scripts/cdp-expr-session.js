(async () => {
  const backend = await window.api.sessionGet()
  return JSON.stringify({
    domLabel: (document.querySelector('.sessionlabel') || {}).textContent || null,
    backendState: backend,
    buttons: Array.from(document.querySelectorAll('.sessionbtn')).map((b) => b.textContent.trim()),
    pipetag: (document.querySelector('.pipetag') || {}).textContent || null,
  })
})()