// Point the answer LLM at Groq, preserving stt/embeddings routing.
(async () => {
  const cur = await window.api.cloudSettingsGet()
  const updated = await window.api.cloudSettingsSet({
    stt: cur.stt,
    embeddings: cur.embeddings,
    llm: { mode: 'cloud', providerId: 'groq', model: 'openai/gpt-oss-120b' },
  })
  return JSON.stringify({ llm: updated.llm, stt: updated.stt, embeddings: updated.embeddings })
})()