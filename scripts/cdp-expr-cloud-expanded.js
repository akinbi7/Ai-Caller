// After switching STT to cloud: are the provider dropdown + model input shown?
JSON.stringify({
  cloudControls: !!document.querySelector('.cloud-cap-cloud'),
  providerDropdown: !!document.querySelector('.cloud-cap-cloud select'),
  modelInput: !!document.querySelector('.cloud-cap-cloud input'),
  providerOptions: Array.from(
    document.querySelectorAll('.cloud-cap-cloud select option'),
  ).map((o) => o.value),
  warn: (document.querySelector('.cloud-warn') || {}).textContent || null,
})