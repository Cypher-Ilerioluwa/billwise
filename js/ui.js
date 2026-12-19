import { escapeHTML as esc } from './utils.js';
import { icon, hydrateIcons } from './icons.js';

const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const root = document.documentElement;

/* ================= Privacy mode (blur amounts) ================= */
export const isPrivate = () => root.getAttribute('data-privacy') === 'on';
export function setPrivacy(on) {
  if (on) root.setAttribute('data-privacy', 'on'); else root.removeAttribute('data-privacy');
  try { localStorage.setItem('billwise-privacy', on ? 'on' : 'off'); } catch {}
  const btn = document.getElementById('privacy-btn');
  if (btn) {
    btn.setAttribute('aria-pressed', String(on));
    btn.title = on ? 'Show amounts' : 'Hide amounts';
    btn.setAttribute('aria-label', btn.title);
  }
  const box = document.getElementById('privacy-setting');
  if (box) box.checked = on;
}
export const togglePrivacy = () => setPrivacy(!isPrivate());

/* ================= Animated count-up for stat values ================= */
export function animateCounts(scope = document, locale = navigator.language || 'en') {
  if (reduceMotion()) return;
  let parts;
  try { parts = new Intl.NumberFormat(locale).formatToParts(12345.6); } catch { return; }
  const group = parts.find(p => p.type === 'group')?.value || ',';
  const dec = parts.find(p => p.type === 'decimal')?.value || '.';
  scope.querySelectorAll('.stat-value').forEach(el => {
    const text = el.textContent;
    const tokens = text.match(/\d[\d.,\u00a0\u202f]*\d|\d/g);
    if (!tokens || tokens.length !== 1) return; // multi-currency values stay static
    const tok = tokens[0];
    const pieces = tok.split(dec);
    if (pieces.length > 2) return;
    const target = Number(pieces[0].split(group).join('') + (pieces[1] ? '.' + pieces[1] : ''));
    if (!Number.isFinite(target) || target === 0) return;
    const fd = pieces[1]?.length || 0;
    const nf = new Intl.NumberFormat(locale, { minimumFractionDigits: fd, maximumFractionDigits: fd });
    const build = v => text.replace(tok, nf.format(v));
    if (build(target) !== text) return; // formatting round-trip mismatch: don't risk showing a wrong number
    const start = performance.now();
    const dur = 900;
    const tick = now => {
      const p = Math.min(1, (now - start) / dur);
      el.textContent = p < 1 ? build(target * (1 - Math.pow(1 - p, 4))) : text;
      if (p < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

/* ================= Scroll reveal (landing page) ================= */
export function observeReveals() {
  const els = document.querySelectorAll('.reveal:not(.in)');
  if (!('IntersectionObserver' in window)) { els.forEach(el => el.classList.add('in')); return; }
  const io = new IntersectionObserver(entries => {
    entries.forEach(en => { if (en.isIntersecting) { en.target.classList.add('in'); io.unobserve(en.target); } });
  }, { threshold: 0.15 });
  els.forEach(el => io.observe(el));
}

/* ================= Command palette ================= */
let dlg, input, list, shown = [], active = 0, getCommands = () => [];

function buildPalette() {
  dlg = document.createElement('dialog');
  dlg.className = 'palette';
  dlg.setAttribute('aria-label', 'Command palette');
  dlg.innerHTML = `
    <div class="palette-search">${icon('search', 18)}
      <input type="text" role="combobox" aria-expanded="true" aria-controls="palette-list" aria-autocomplete="list" placeholder="Search bills, jump to a page, run a command…" autocomplete="off" spellcheck="false" aria-label="Search commands">
      <kbd>esc</kbd></div>
    <div class="palette-list" id="palette-list" role="listbox"></div>
    <div class="palette-foot"><span><kbd>↑</kbd><kbd>↓</kbd> navigate</span><span><kbd>↵</kbd> select</span></div>`;
  document.body.append(dlg);
  input = dlg.querySelector('input');
  list = dlg.querySelector('.palette-list');
  input.addEventListener('input', () => { active = 0; renderPalette(); });
  dlg.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(Math.min(shown.length - 1, active + 1), true); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(Math.max(0, active - 1), true); }
    else if (e.key === 'Enter') { e.preventDefault(); runItem(active); }
  });
  dlg.addEventListener('click', e => {
    if (e.target === dlg) { dlg.close(); return; }
    const row = e.target.closest('[data-i]');
    if (row) runItem(Number(row.dataset.i));
  });
  dlg.addEventListener('mousemove', e => {
    const row = e.target.closest('[data-i]');
    if (row && Number(row.dataset.i) !== active) setActive(Number(row.dataset.i), false);
  });
}

function score(item, q) {
  if (!q) return 1;
  const hay = `${item.label} ${item.keywords || ''} ${item.group || ''}`.toLowerCase();
  if (item.label.toLowerCase().startsWith(q)) return 4;
  if (hay.includes(q)) return 3;
  let i = 0;
  for (const ch of hay) { if (ch === q[i]) i++; if (i === q.length) return 1; }
  return 0;
}

function renderPalette() {
  const q = input.value.trim().toLowerCase();
  shown = getCommands()
    .map(it => ({ it, s: score(it, q) }))
    .filter(x => x.s > 0)
    .sort((a, b) => (q ? b.s - a.s : 0))
    .map(x => x.it);
  if (!shown.length) {
    list.innerHTML = `<div class="palette-empty">No results for “${esc(input.value.trim())}”</div>`;
    input.removeAttribute('aria-activedescendant');
    return;
  }
  let html = '', lastGroup = null;
  shown.forEach((it, i) => {
    if (!q && it.group !== lastGroup) { html += `<div class="palette-group" role="presentation">${esc(it.group || '')}</div>`; lastGroup = it.group; }
    html += `<button type="button" role="option" id="pal-${i}" data-i="${i}" class="palette-item${i === active ? ' is-active' : ''}" aria-selected="${i === active}">
      <span class="palette-ico">${icon(it.icon || 'sparkles', 16)}</span>
      <span class="palette-label">${esc(it.label)}</span>
      ${it.hint ? `<span class="palette-hint">${esc(it.hint)}</span>` : ''}</button>`;
  });
  list.innerHTML = html;
  input.setAttribute('aria-activedescendant', `pal-${active}`);
}

function setActive(i, scroll) {
  active = i;
  list.querySelectorAll('.palette-item').forEach(el => {
    const on = Number(el.dataset.i) === i;
    el.classList.toggle('is-active', on);
    el.setAttribute('aria-selected', String(on));
    if (on && scroll) el.scrollIntoView({ block: 'nearest' });
  });
  input.setAttribute('aria-activedescendant', `pal-${i}`);
}

function runItem(i) {
  const item = shown[i];
  if (!item) return;
  dlg.close();
  setTimeout(() => item.run(), 30);
}

export function openPalette() {
  if (!dlg) buildPalette();
  if (dlg.open) { dlg.close(); return; }
  input.value = '';
  active = 0;
  renderPalette();
  dlg.showModal();
  input.focus();
}

/* ================= Init ================= */
export function initUI({ commands, onAddBill, isAppVisible }) {
  getCommands = commands;
  hydrateIcons();
  observeReveals();

  // Command trigger label (platform-aware)
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  const kbd = document.querySelector('#cmd-btn kbd');
  if (kbd) kbd.textContent = isMac ? '⌘K' : 'Ctrl K';
  document.getElementById('cmd-btn')?.addEventListener('click', openPalette);

  // Privacy
  setPrivacy(isPrivate());
  document.getElementById('privacy-btn')?.addEventListener('click', togglePrivacy);
  document.addEventListener('change', e => {
    if (e.target.id === 'privacy-setting') setPrivacy(e.target.checked);
  });
  // Tap/click a blurred amount to peek for a few seconds (works on touch too).
  document.addEventListener('click', e => {
    const s = e.target.closest('.sensitive');
    if (!s || !isPrivate()) return;
    s.classList.add('peek');
    setTimeout(() => s.classList.remove('peek'), 4000);
  });

  // Keyboard shortcuts
  document.addEventListener('keydown', e => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); return; }
    if (e.metaKey || e.ctrlKey || e.altKey || e.key.toLowerCase() !== 'n') return;
    const t = e.target;
    if (t.closest?.('input,textarea,select,[contenteditable="true"]')) return;
    if (document.querySelector('dialog[open]') || !isAppVisible()) return;
    e.preventDefault();
    onAddBill();
  });

  // Button ripple
  document.addEventListener('pointerdown', e => {
    if (reduceMotion() || e.button !== 0) return;
    const b = e.target.closest('.btn:not(:disabled)');
    if (!b) return;
    const r = b.getBoundingClientRect();
    const size = Math.max(r.width, r.height) * 2;
    const span = document.createElement('span');
    span.className = 'ripple';
    span.style.cssText = `width:${size}px;height:${size}px;left:${e.clientX - r.left - size / 2}px;top:${e.clientY - r.top - size / 2}px`;
    b.prepend(span);
    span.addEventListener('animationend', () => span.remove());
  });

  // Topbar shadow once scrolled
  const topbar = document.querySelector('.topbar');
  if (topbar) {
    const onScroll = () => topbar.classList.toggle('scrolled', window.scrollY > 4);
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  }
}
