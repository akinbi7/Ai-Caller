// Direct engine test (bypasses audio): answer a fixed question, wait for Groq
// to stream, then read the answer card.
(async () => {
  await window.api.answerDebug('What are your greatest strengths as an engineer?')
  await new Promise((r) => setTimeout(r, 7000))
  const q = document.querySelector('.answer-q')
  const lis = Array.from(document.querySelectorAll('.answer li')).map((li) => li.textContent)
  const caret = !!document.querySelector('.answer .caret')
  return JSON.stringify({ question: q ? q.textContent : null, bullets: lis, streaming: caret })
})()