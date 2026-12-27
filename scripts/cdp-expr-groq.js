// Groq/LLM-readiness probe: providers, cloud routing, pipeline state, dots.
(async () => {
  const provs = await window.api.providersList()
  const cloud = await window.api.cloudSettingsGet()
  const state = await window.api.getState()
  const pt = document.querySelector('.pipetag')
  return JSON.stringify({
    pipetag: pt ? pt.textContent : null,
    pipetagClass: pt ? pt.className : null,
    youDot: !!document.querySelector('.vadind.me'),
    themDot: !!document.querySelector('.vadind.them'),
    providers: provs.map((p) => ({ id: p.id, label: p.label, hasKey: p.hasKey, preset: p.preset })),
    llm: cloud.llm,
    stt: cloud.stt,
    pipelineStatus: state.pipelineStatus,
  })
})()