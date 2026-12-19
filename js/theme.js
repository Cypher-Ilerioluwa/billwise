import { icon } from './icons.js';

const KEY = 'billwise-theme';
const root = document.documentElement;
const mq = window.matchMedia('(prefers-color-scheme: dark)');
const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const listeners = new Set();

export const getThemePref = () => root.getAttribute('data-theme-pref') || 'system';
export const getResolvedTheme = () => root.getAttribute('data-theme') || 'light';
export const onThemeChange = fn => { listeners.add(fn); return () => listeners.delete(fn); };

const resolve = pref => (pref === 'system' ? (mq.matches ? 'dark' : 'light') : pref);

function syncControls() {
  const pref = getThemePref();
  document.querySelectorAll('[data-theme-choice]').forEach(el => {
    const on = el.dataset.themeChoice === pref;
    el.setAttribute('aria-checked', String(on));
    el.classList.toggle('active', on);
  });
}

function apply(pref) {
  const resolved = resolve(pref);
  root.setAttribute('data-theme', resolved);
  root.setAttribute('data-theme-pref', pref);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', resolved === 'dark' ? '#0d1311' : '#f5f7f4');
  syncControls();
  listeners.forEach(fn => fn(pref, resolved));
}

/** Change theme. `origin` ({x,y}) is where the circular reveal expands from. */
export function setThemePref(pref, origin) {
  if (!['light', 'dark', 'system'].includes(pref)) return;
  try { localStorage.setItem(KEY, pref); } catch {}
  const changesLook = resolve(pref) !== getResolvedTheme();
  if (!changesLook || reduceMotion()) { apply(pref); return; }

  if (document.startViewTransition) {
    const x = origin?.x ?? window.innerWidth - 60;
    const y = origin?.y ?? 30;
    const radius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
    const t = document.startViewTransition(() => apply(pref));
    t.ready.then(() => {
      root.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
        { duration: 560, easing: 'cubic-bezier(.22,.8,.24,1)', pseudoElement: '::view-transition-new(root)' }
      );
    }).catch(() => {});
  } else {
    root.classList.add('theme-fading');
    apply(pref);
    setTimeout(() => root.classList.remove('theme-fading'), 380);
  }
}

/* ---------- Dropdown menu ---------- */
const LABELS = { light: ['Light', 'sun'], dark: ['Dark', 'moon'], system: ['System', 'monitor'] };

export function mountThemeMenus(scope = document) {
  scope.querySelectorAll('[data-theme-mount]:not([data-mounted])').forEach(el => {
    el.dataset.mounted = '1';
    el.classList.add('menu-wrap');
    el.innerHTML = `
      <button class="icon-btn theme-trigger" type="button" data-menu-toggle aria-haspopup="menu" aria-expanded="false" aria-label="Change theme" title="Theme">
        <span class="ti ti-light">${icon('sun', 18)}</span><span class="ti ti-dark">${icon('moon', 18)}</span><span class="ti ti-system">${icon('monitor', 18)}</span>
      </button>
      <div class="menu" role="menu" aria-label="Theme" hidden>
        ${Object.entries(LABELS).map(([v, [label, ico]]) => `
          <button type="button" role="menuitemradio" class="menu-item" data-theme-choice="${v}" aria-checked="false">
            ${icon(ico, 16)}<span>${label}</span><span class="menu-check">${icon('check', 14)}</span>
          </button>`).join('')}
      </div>`;
  });
  syncControls();
}

function closeMenus(except) {
  document.querySelectorAll('.menu:not([hidden])').forEach(m => {
    if (m === except) return;
    m.hidden = true;
    m.parentElement?.querySelector('[data-menu-toggle]')?.setAttribute('aria-expanded', 'false');
  });
}

function wire() {
  document.addEventListener('click', e => {
    const toggle = e.target.closest('[data-menu-toggle]');
    if (toggle) {
      const menu = toggle.parentElement.querySelector('.menu');
      const open = menu.hidden;
      closeMenus(open ? menu : null);
      menu.hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
      if (open) menu.querySelector('[aria-checked="true"]')?.focus();
      return;
    }
    const choice = e.target.closest('[data-theme-choice]');
    if (choice) {
      const r = choice.getBoundingClientRect();
      const fromPointer = e.clientX || e.clientY;
      setThemePref(choice.dataset.themeChoice, fromPointer ? { x: e.clientX, y: e.clientY } : { x: r.left + r.width / 2, y: r.top + r.height / 2 });
      if (choice.closest('.menu')) closeMenus();
      return;
    }
    if (!e.target.closest('.menu')) closeMenus();
  });

  document.addEventListener('keydown', e => {
    const menu = document.querySelector('.menu:not([hidden])');
    if (!menu) return;
    if (e.key === 'Escape') {
      menu.parentElement.querySelector('[data-menu-toggle]')?.focus();
      closeMenus();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const items = [...menu.querySelectorAll('.menu-item')];
      const i = items.indexOf(document.activeElement);
      items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
    }
  });

  const onSystem = () => { if (getThemePref() === 'system') apply('system'); };
  mq.addEventListener ? mq.addEventListener('change', onSystem) : mq.addListener(onSystem);

  // Keep multiple tabs in sync.
  window.addEventListener('storage', e => {
    if (e.key === KEY && e.newValue) apply(e.newValue);
  });
}

wire();
mountThemeMenus();
syncControls();
