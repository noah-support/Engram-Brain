// Sets the look before the first paint, so that a dark page never flashes white.
(() => {
  var look = 'system';
  try {
    look = localStorage.getItem('look') || 'system';
  } catch {}
  var dark = look === 'dark' || (look === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', dark);
})();
