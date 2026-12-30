// Theme, text size, density and motion belong to this screen, not to the
// account, so they live in the browser. This file runs before the first paint:
// the window never flashes in another theme. It is a plain script on purpose.
(() => {
  const CHOICES = {
    theme: ['black', 'dark', 'light', 'system'],
    text: ['normal', 'small', 'large', 'larger'],
    density: ['comfortable', 'compact'],
    motion: ['system', 'full', 'reduced']
  };
  const root = document.documentElement;
  const light = matchMedia('(prefers-color-scheme: light)');
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const chosen = {};

  // The page only sees the outcome: data-motion is always "full" or "reduced".
  function apply() {
    const theme = chosen.theme === 'system' ? (light.matches ? 'light' : 'black') : chosen.theme;
    root.dataset.theme = theme;
    root.dataset.text = chosen.text;
    root.dataset.density = chosen.density;
    root.dataset.motion = chosen.motion === 'system' ? (still.matches ? 'reduced' : 'full') : chosen.motion;
    const bar = document.querySelector('meta[name="theme-color"]');
    if (bar) bar.content = { light: '#ffffff', dark: '#161616' }[theme] || '#000000';
  }

  for (const [key, values] of Object.entries(CHOICES)) {
    let saved = null;
    try { saved = localStorage.getItem('jarvis.look.' + key); } catch { /* Storage is optional. */ }
    chosen[key] = values.includes(saved) ? saved : values[0];
  }
  apply();
  light.addEventListener('change', apply);
  still.addEventListener('change', apply);

  window.jarvisLook = {
    get: key => chosen[key],
    set(key, value) {
      if (!CHOICES[key]?.includes(value)) return false;
      chosen[key] = value;
      apply();
      try { localStorage.setItem('jarvis.look.' + key, value); return true; } catch { return false; }
    }
  };
})();
