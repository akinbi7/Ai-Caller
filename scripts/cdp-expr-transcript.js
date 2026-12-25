// Transcript probe (read by scripts/cdp-eval.mjs --file).
JSON.stringify({
  lines: Array.from(document.querySelectorAll('.transcript .line')).map((el) => ({
    who: el.querySelector('.who') ? el.querySelector('.who').textContent : null,
    text: el.querySelector('.text') ? el.querySelector('.text').textContent : null,
  })),
  emptyHint: document.querySelector('.transcript .empty') ? true : false,
  warns: Array.from(document.querySelectorAll('.warn')).map((el) => el.textContent),
})