/* Runs synchronously in <head> before first paint so the page never flashes the wrong theme. */
(function () {
  var root = document.documentElement;
  var pref = 'system';
  try { pref = localStorage.getItem('billwise-theme') || 'system'; } catch (e) {}
  if (pref !== 'light' && pref !== 'dark' && pref !== 'system') pref = 'system';
  var dark = pref === 'dark' || (pref === 'system' && window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
  root.setAttribute('data-theme', dark ? 'dark' : 'light');
  root.setAttribute('data-theme-pref', pref);
  root.classList.add('js');
  try { if (localStorage.getItem('billwise-privacy') === 'on') root.setAttribute('data-privacy', 'on'); } catch (e) {}
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', dark ? '#0d1311' : '#f5f7f4');
})();
