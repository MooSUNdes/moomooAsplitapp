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
  // The first twelve lanes are also used on phones. Keep the larger crystals near the margins.
  const lanes = [8, 85, 31, 96, 62, 17, 77, 41, 91, 24, 54, 3,
                71, 45, 13, 88, 34, 58, 6, 68, 48, 98, 21, 81];
  lanes.forEach((x, index) => {
    const flake = document.createElement('i');
    const crystal = (x < 30 || x > 70) && index % 4 !== 3;
    if (crystal) flake.className = 'snow-crystal';
    const duration = crystal ? 11 + index % 5 : 15 + index % 6;
    // Start at different heights so snow is already falling when the page opens.
    const phase = ((index * 7 + 2) % 17) / 17;
    flake.style.setProperty('--x', `${x}%`);
    flake.style.setProperty('--size', `${crystal ? 16 + index % 4 * 2 : 4 + index % 3}px`);
    flake.style.setProperty('--duration', `${duration}s`);
    flake.style.setProperty('--delay', `${-duration * phase}s`);
    flake.style.setProperty('--drift', `${x < 50 ? 16 : -16}px`);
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
