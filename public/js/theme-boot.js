// Loaded synchronously in <head> so the saved theme is applied before the first paint (the CSP forbids inline scripts).
// The preference lives in the progress settings; localStorage only mirrors it to avoid a flash while that loads.
(() => {
  const KEY = 'oido-theme';
  const media = window.matchMedia?.('(prefers-color-scheme: light)');
  let pref = 'system';
  const apply = () => {
    const light = pref === 'light' || (pref === 'system' && !!media?.matches);
    document.documentElement.dataset.theme = light ? 'light' : 'dark';
  };
  window.oidoSetTheme = (value) => {
    pref = ['light', 'dark'].includes(value) ? value : 'system';
    try { localStorage.setItem(KEY, pref); } catch { /* storage disabled: the setting still applies to this page */ }
    apply();
  };
  try { pref = localStorage.getItem(KEY) || 'system'; } catch { /* keep system */ }
  if (!['light', 'dark', 'system'].includes(pref)) pref = 'system';
  media?.addEventListener?.('change', apply);
  apply();
})();
