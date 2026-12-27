// Packaged-app smoke probe: do resources resolve + does the session lifecycle work?
(async () => {
  const caps = await window.api.capabilities()
  const sess = await window.api.sessionGet()
  return JSON.stringify({
    sidecarExists: caps.sidecar.exists,
    sidecarRunning: caps.sidecar.running,
    sttAvailable: caps.stt.available,
    sttReason: caps.stt.reason || null,
    session: sess,
    pipetag: (document.querySelector('.pipetag') || {}).textContent || null,
    sessionLabel: (document.querySelector('.sessionlabel') || {}).textContent || null,
  })
})()