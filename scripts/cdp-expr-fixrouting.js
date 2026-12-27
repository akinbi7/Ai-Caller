// Reset stt + embeddings to local (the nvidia routing had no key + wrong models);
// keep llm on Groq.
(async () => {
  const cur = await window.api.cloudSettingsGet()
  const updated = await window.api.cloudSettingsSet({
    stt: { mode: 'local' },
    embeddings: { mode: 'local' },
    llm: cur.llm,
  })
  return JSON.stringify({ stt: updated.stt, embeddings: updated.embeddings, llm: updated.llm })
})()