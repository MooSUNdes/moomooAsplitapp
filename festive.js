/* Decoration preferences stay on this device and never touch the ledger. */
(() => {
  const storageKey = 'splitapp.christmasEffects';
  const toggle = document.getElementById('christmas-toggle');
  const body = document.body;
  let enabled = new Date().getMonth() === 11;
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved === 'true' || saved === 'false') enabled = saved === 'true';
  } catch { /* Decorations still work when browser storage is unavailable. */ }

  const snow = document.createElement('div');
  snow.id = 'christmas-snow';
  snow.setAttribute('aria-hidden', 'true');
  // Eight edge-weighted flakes on phones, twelve on wider screens.
  [3, 94, 15, 83, 6, 97, 26, 74, 38, 60, 47, 67].forEach((x, index) => {
    const flake = document.createElement('i');
    flake.style.setProperty('--x', `${x}%`);
    flake.style.setProperty('--size', `${3 + index % 3}px`);
    flake.style.setProperty('--duration', `${14 + index % 6 * 2}s`);
    flake.style.setProperty('--delay', `${-index * 2.7}s`);
    flake.style.setProperty('--drift', `${index % 2 ? -12 : 12}px`);
    snow.appendChild(flake);
  });
  body.appendChild(snow);

  const lights = document.createElement('div');
  lights.className = 'christmas-lights';
  lights.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < 15; i++) lights.appendChild(document.createElement('i'));
  document.querySelector('#screen-app > header')?.appendChild(lights);

  const apply = () => {
    body.classList.toggle('christmas-on', enabled);
    if (toggle) toggle.checked = enabled;
  };
  toggle?.addEventListener('change', () => {
    enabled = toggle.checked;
    try { localStorage.setItem(storageKey, String(enabled)); } catch { /* Session-only preference. */ }
    apply();
  });
  const pause = () => body.classList.toggle('christmas-paused', document.hidden);
  document.addEventListener('visibilitychange', pause);
  pause();
  apply();
})();
