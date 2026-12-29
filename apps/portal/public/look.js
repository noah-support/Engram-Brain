// Sets the look before the first paint, so that a dark page never flashes white.
(() => {
  var look = 'dark';
  try {
    look = localStorage.getItem('look') || 'dark';
  } catch {}
  var dark = look === 'dark' || (look === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', dark);
})();
