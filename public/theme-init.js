/* Runs before the app bundle so the persisted ThemeContext preference is applied before first paint. */
(() => {
  let theme = null;
  try {
    const saved = window.localStorage.getItem('qi-theme');
    if (saved === 'dark' || saved === 'light') theme = saved;
  } catch {
    // Fall through to the OS preference when storage is unavailable.
  }
  theme ??= window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  document.documentElement.classList.toggle('dark', theme === 'dark');
  document.documentElement.style.colorScheme = theme;
})();
