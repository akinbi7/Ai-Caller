// Read the first provider's test-result line.
JSON.stringify({
  testResult: (document.querySelector('.cloud-test') || {}).textContent || null,
})