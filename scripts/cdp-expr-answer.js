// Answer-card + interviewer-only probe (read by scripts/cdp-eval.mjs --file).
JSON.stringify({
  youDot: !!document.querySelector('.vadind.me'),
  themDot: !!document.querySelector('.vadind.them'),
  pipetag: (document.querySelector('.pipetag') || {}).textContent || null,
  answer: document.querySelector('.answer')
    ? {
        question: (document.querySelector('.answer-q') || {}).textContent || null,
        bullets: Array.from(document.querySelectorAll('.answer li')).map((li) => li.textContent),
        streaming: !!document.querySelector('.answer .caret'),
      }
    : null,
  lastTranscript: Array.from(document.querySelectorAll('.transcript .line'))
    .slice(-3)
    .map((el) => ({
      who: (el.querySelector('.who') || {}).textContent || null,
      text: (el.querySelector('.text') || {}).textContent || null,
    })),
})