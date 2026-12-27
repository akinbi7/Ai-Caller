// M6 lifecycle test: drive Start -> Pause -> Resume -> End, snapshotting the
// DOM label, the BACKEND session state (sessionGet), and buttons at each step.
// DOM and backend must agree at every step.
(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const btn = (label) =>
    Array.from(document.querySelectorAll('.sessionbtn')).find((x) => x.textContent.includes(label))
  const snap = async () => ({
    dom: (document.querySelector('.sessionlabel') || {}).textContent || null,
    backend: await window.api.sessionGet(),
    buttons: Array.from(document.querySelectorAll('.sessionbtn')).map((b) => b.textContent.trim()),
  })
  const steps = {}
  steps.initial = await snap()
  btn('Start')?.click()
  await sleep(2000)
  steps.afterStart = await snap()
  btn('Pause')?.click()
  await sleep(1000)
  steps.afterPause = await snap()
  btn('Resume')?.click()
  await sleep(1800)
  steps.afterResume = await snap()
  btn('End')?.click()
  await sleep(1000)
  steps.afterEnd = await snap()
  return JSON.stringify(steps)
})()