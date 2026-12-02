// Apply the palette before the first paint. The preference belongs to the browser,
// so project changes and opening an invitation never write it into the manuscript.
(() => {
  const key = 'quillmere.theme.v1';
  const colors = {paper:'#f7f3ea', shadow:'#09090b', rhine:'#f6f5f0'};
  const modes = [...Object.keys(colors), 'system'];
  const system = matchMedia('(prefers-color-scheme: dark)');
  function storedPreference(fallback) {
    try {
      const stored = localStorage.getItem(key);
      return modes.includes(stored) ? stored : 'paper';
    } catch { return fallback; }
  }
  let preference = storedPreference('paper');

  function apply() {
    const theme = preference === 'system' ? (system.matches ? 'shadow' : 'paper') : preference;
    const changed = document.documentElement.dataset.theme !== theme;
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]').content = colors[theme];
    const control = document.getElementById('theme-select');
    if (control) {
      control.value = preference;
      control.title = '界面主题 · ' + control.selectedOptions[0].textContent;
    }
    if (changed) document.dispatchEvent(new Event('quillmere-theme'));
  }

  function choose(value) {
    preference = value;
    try { localStorage.setItem(key, value); } catch { /* The choice still applies in this tab. */ }
    apply();
  }
  const url = new URL(location.href);
  const requested = url.searchParams.get('theme');
  if (modes.includes(requested)) {
    choose(requested);
    url.searchParams.delete('theme');
    history.replaceState(history.state, '', url);
  } else {
    apply();
  }
  system.addEventListener('change', () => { if (preference === 'system') apply(); });
  window.addEventListener('pageshow', event => {
    if (!event.persisted) return;
    preference = storedPreference(preference);
    apply();
  });
  window.addEventListener('storage', event => {
    if (event.key !== key && event.key !== null) return;
    preference = modes.includes(event.newValue) ? event.newValue : 'paper';
    apply();
  });
  document.addEventListener('DOMContentLoaded', () => {
    const control = document.getElementById('theme-select');
    apply();
    control.addEventListener('change', () => choose(control.value));
  });
})();
