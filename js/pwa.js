import { APP_BUILD } from './version.js';
import { icon } from './icons.js';

/* =====================================================================================
   Install (PWA) + updates. Everything here is safe to import on any page.
   ===================================================================================== */
const KEY = { dismissedAt: 'billwise-install-dismissed-at', dismissals: 'billwise-install-dismissals', installed: 'billwise-installed', updateSnoozed: 'billwise-update-snoozed' };
const WEEK = 7 * 24 * 3600 * 1000;
const store = {
  get: k => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
  del: k => { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};
const emit = () => window.dispatchEvent(new CustomEvent('billwise:pwa-state'));
const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

let deferredPrompt = null;
let swReg = null;
let update = { available: false, latest: null, released: null, checkedAt: null, error: false };

/* ---------- Service worker registration ---------- */
export async function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || !/^https?:$/.test(location.protocol)) return null;
  try {
    swReg = await navigator.serviceWorker.register('./service-worker.js');
    swReg.addEventListener('updatefound', () => { checkForUpdate(); });
    return swReg;
  } catch (err) { console.warn('Service worker registration failed', err); return null; }
}
export async function getRegistration() {
  if (swReg) return swReg;
  if (!('serviceWorker' in navigator)) return null;
  swReg = (await navigator.serviceWorker.getRegistration()) || null;
  return swReg;
}

/* ---------- Install state ---------- */
export function isStandalone() {
  const mm = q => window.matchMedia && window.matchMedia(q).matches;
  return mm('(display-mode: standalone)') || mm('(display-mode: fullscreen)') || mm('(display-mode: minimal-ui)')
    || window.navigator.standalone === true || document.referrer.startsWith('android-app://');
}
const ua = () => navigator.userAgent || '';
export const isIOS = () => /iphone|ipad|ipod/i.test(ua()) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isMacSafari = () => /Macintosh/.test(ua()) && /Safari/.test(ua()) && !/Chrome|Chromium|Edg|OPR|Firefox|FxiOS|CriOS/.test(ua()) && !isIOS();

/** kind: installed | prompt | ios | mac-safari | installed-elsewhere | unavailable */
export function installState() {
  if (isStandalone()) return { kind: 'installed' };
  if (deferredPrompt) return { kind: 'prompt' };
  if (isIOS()) return { kind: 'ios' };
  if (isMacSafari()) return { kind: 'mac-safari' };
  if (store.get(KEY.installed) === '1') return { kind: 'installed-elsewhere' };
  return { kind: 'unavailable' };
}

export async function promptInstall() {
  if (!deferredPrompt) return { outcome: 'unavailable' };
  const evt = deferredPrompt;
  deferredPrompt = null;              // a prompt event can only be used once
  emit();
  evt.prompt();
  const choice = await evt.userChoice;
  if (choice.outcome === 'accepted') store.set(KEY.installed, '1');
  emit();
  return choice;
}

/* ---------- Install pop-up (browser tabs only) ---------- */
let popupCtx = null;
let popupTimer = null;
let popupDueAt = 0;   // never show before the grace period has elapsed, even if the browser's install event arrives late

function popupEligible() {
  if (!['prompt', 'ios', 'mac-safari'].includes(installState().kind)) return false;           // installed or not installable
  if (Number(store.get(KEY.dismissals) || 0) >= 3) return false;                              // asked enough; Settings still has the button
  if (Date.now() - Number(store.get(KEY.dismissedAt) || 0) < WEEK) return false;             // snoozed for a week
  return !document.getElementById('install-card');
}
function popupBlockedTemporarily() { return document.visibilityState !== 'visible' || !!document.querySelector('dialog[open]'); }

function attempt(n, wait) {
  clearTimeout(popupTimer);
  popupTimer = setTimeout(() => {
    if (!popupCtx || !popupCtx.canShow()) return;
    if (!popupEligible()) return;
    if (popupBlockedTemporarily()) { if (n < 8) attempt(n + 1, 10000); return; }
    showInstallPopup();
  }, wait);
}

/** Call after the user lands in the app. `canShow()` should return false when they are on a screen we must not interrupt. */
export function scheduleInstallPopup(ctx) { popupCtx = { delay: 7000, ...ctx }; popupDueAt = Date.now() + popupCtx.delay; attempt(0, popupCtx.delay); }
export function cancelInstallPopup() { popupCtx = null; clearTimeout(popupTimer); document.getElementById('install-card')?.remove(); }

function closeCard(card, snooze) {
  if (snooze) {
    store.set(KEY.dismissedAt, String(Date.now()));
    store.set(KEY.dismissals, String(Number(store.get(KEY.dismissals) || 0) + 1));
  }
  card.classList.add('leaving');
  setTimeout(() => card.remove(), reduceMotion() ? 0 : 260);
}

const PERKS = [['clock', 'Opens in one tap from your home screen'], ['bell', 'Bill reminders that reach you, even when the tab is closed'], ['check-circle', 'Works offline and loads instantly']];
export function instructionsHtml(kind) {
  if (kind === 'ios') return `<ol class="install-steps"><li><span>${icon('share', 18)}</span>Tap the <b>Share</b> button in your browser toolbar</li><li><span>${icon('plus-square', 18)}</span>Scroll and choose <b>Add to Home Screen</b></li><li><span>${icon('check', 18)}</span>Tap <b>Add</b>, then open BillWise from your home screen</li></ol>`;
  if (kind === 'mac-safari') return `<ol class="install-steps"><li><span>${icon('menu', 18)}</span>In the menu bar choose <b>File</b></li><li><span>${icon('plus-square', 18)}</span>Click <b>Add to Dock…</b></li></ol>`;
  return `<ol class="install-steps"><li><span>${icon('menu', 18)}</span>Open your browser menu (⋮ or ⋯)</li><li><span>${icon('download', 18)}</span>Choose <b>Install app</b> or <b>Add to Home screen</b></li></ol><p class="install-note">If you don’t see that option, your browser may not support installing web apps. Chrome, Edge, Samsung Internet and Safari do.</p>`;
}

export function showInstallPopup() {
  if (document.getElementById('install-card')) return;
  const kind = installState().kind;
  const manual = kind !== 'prompt';
  const card = document.createElement('aside');
  card.id = 'install-card';
  card.className = 'install-card';
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-labelledby', 'ic-title');
  card.setAttribute('aria-describedby', 'ic-desc');
  card.innerHTML = `
    <button class="install-close" type="button" aria-label="Dismiss" data-ic="later">${icon('x', 16)}</button>
    <div class="install-head"><img src="assets/icons/icon-192.png" alt="" width="46" height="46"><div><h2 id="ic-title">Install BillWise</h2><p id="ic-desc">Add it to your device for a faster, app-like experience.</p></div></div>
    ${manual ? instructionsHtml(kind) : `<ul class="install-perks">${PERKS.map(([i, t]) => `<li><span>${icon(i, 16)}</span>${t}</li>`).join('')}</ul>`}
    <div class="install-actions"><button class="btn btn-quiet" type="button" data-ic="later">${manual ? 'Got it' : 'Not now'}</button>${manual ? '' : `<button class="btn btn-primary" type="button" data-ic="install">${icon('download', 16)} Install app</button>`}</div>`;
  card.addEventListener('click', async e => {
    const action = e.target.closest('[data-ic]')?.dataset.ic;
    if (action === 'later') closeCard(card, true);
    if (action === 'install') {
      const btn = e.target.closest('button'); btn.disabled = true;
      const res = await promptInstall();
      closeCard(card, res.outcome !== 'accepted');
    }
  });
  document.body.append(card);
  // Deliberately NOT focused: this appears unprompted and must never steal focus from a form the user is typing in.
}

/* ---------- Updates ---------- */
export const currentBuild = APP_BUILD;
export const getUpdateInfo = () => ({ ...update });
export function cmpVersion(a, b) {
  const pa = String(a || '0').split('.').map(n => parseInt(n, 10) || 0), pb = String(b || '0').split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) { const d = (pa[i] || 0) - (pb[i] || 0); if (d) return d > 0 ? 1 : -1; }
  return 0;
}

export async function checkForUpdate() {
  try {
    const res = await fetch(`./version.json?ts=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error('bad status');
    const info = await res.json();
    update = { available: cmpVersion(info.version, APP_BUILD) > 0, latest: info.version, released: info.released || null, checkedAt: Date.now(), error: false };
  } catch { update = { ...update, checkedAt: Date.now(), error: true }; }
  try { await swReg?.update(); } catch { /* offline */ }
  if (update.available) showUpdateBanner();
  emit();
  return getUpdateInfo();
}

export function startUpdateWatcher() {
  setTimeout(checkForUpdate, 4000);
  setInterval(checkForUpdate, 30 * 60 * 1000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && Date.now() - (update.checkedAt || 0) > 10 * 60 * 1000) checkForUpdate(); });
  window.addEventListener('online', checkForUpdate);
}

function showUpdateBanner() {
  if (document.getElementById('update-banner')) return;
  if (store.get(KEY.updateSnoozed) === update.latest) return;
  const bar = document.createElement('div');
  bar.id = 'update-banner';
  bar.className = 'update-banner';
  bar.setAttribute('role', 'status');
  bar.innerHTML = `<span class="update-ico">${icon('refresh', 18)}</span><div><b>A new version is ready</b><small>BillWise ${update.latest} has improvements and fixes.</small></div><button class="btn btn-primary" type="button" data-ub="update">Update now</button><button class="icon-btn" type="button" data-ub="later" aria-label="Remind me later">${icon('x', 16)}</button>`;
  bar.addEventListener('click', async e => {
    const a = e.target.closest('[data-ub]')?.dataset.ub;
    if (a === 'later') { store.set(KEY.updateSnoozed, update.latest); bar.classList.add('leaving'); setTimeout(() => bar.remove(), 260); }
    if (a === 'update') { const b = e.target.closest('button'); b.disabled = true; b.classList.add('is-loading'); await applyUpdate({ fullReset: false }); }
  });
  document.body.append(bar);
}

/** Confirm dialog for the manual "Clear cache & reload" action. Resolves { confirmed, fullReset }. */
export function openRefreshDialog() {
  return new Promise(resolve => {
    document.getElementById('refresh-dialog')?.remove();
    const dlg = document.createElement('dialog');
    dlg.id = 'refresh-dialog';
    dlg.className = 'native-dialog refresh-dialog';
    dlg.innerHTML = `<form method="dialog" class="refresh-form">
      <span class="refresh-ico">${icon('refresh', 22)}</span>
      <h2>Refresh BillWise</h2>
      <p>This clears the app’s saved files and reloads the newest version. Your bills and payments live in your account, so they are not affected.</p>
      <label class="check-row"><input type="checkbox" id="refresh-full"><span><b>Also reset saved data on this device</b><small>Signs you out and clears local settings such as theme and hidden amounts, plus this device’s notification subscription.</small></span></label>
      <div class="refresh-actions"><button class="btn btn-quiet" value="cancel">Cancel</button><button class="btn btn-primary" value="ok">Clear &amp; reload</button></div></form>`;
    dlg.addEventListener('close', () => { resolve({ confirmed: dlg.returnValue === 'ok', fullReset: dlg.querySelector('#refresh-full').checked }); dlg.remove(); });
    dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close('cancel'); });
    document.body.append(dlg);
    dlg.showModal();
  });
}

async function waitForActive(reg) {
  const worker = reg?.installing || reg?.waiting;
  if (!worker || worker.state === 'activated') return;
  await new Promise(res => {
    const t = setTimeout(res, 4000);
    worker.addEventListener('statechange', () => { if (worker.state === 'activated') { clearTimeout(t); res(); } });
  });
}

/**
 * Soft update (default): refresh the service worker, delete cached files, re-validate the HTTP cache and reload.
 *   Keeps you signed in and keeps notifications working (the service worker registration is preserved).
 * Full reset: additionally signs out, unregisters the service worker and wipes localStorage / IndexedDB.
 */
export async function applyUpdate({ fullReset = false, beforeReset } = {}) {
  try {
    if (fullReset && beforeReset) { try { await beforeReset(); } catch { /* best effort */ } }
    const reg = await getRegistration();
    if (fullReset) {
      const regs = (await navigator.serviceWorker?.getRegistrations?.()) || [];
      await Promise.all(regs.map(r => r.unregister()));
    } else if (reg) {
      try { await reg.update(); await waitForActive(reg); reg.waiting?.postMessage({ type: 'SKIP_WAITING' }); } catch { /* offline */ }
    }
    if ('caches' in window) { const keys = await caches.keys(); await Promise.all(keys.map(k => caches.delete(k))); }
    if (fullReset) {
      try { localStorage.clear(); sessionStorage.clear(); } catch { /* ignore */ }
      if (indexedDB.databases) {
        const dbs = await indexedDB.databases();
        await Promise.all(dbs.filter(d => d.name).map(d => new Promise(res => { const r = indexedDB.deleteDatabase(d.name); r.onsuccess = r.onerror = r.onblocked = () => res(); })));
      }
    }
    // Make the browser's own HTTP cache re-fetch every file this page loaded, then reload.
    const urls = new Set(['./', './index.html', './manifest.webmanifest']);
    performance.getEntriesByType('resource').forEach(e => { if (e.name.startsWith(location.origin) && !e.name.includes('/version.json')) urls.add(e.name); });
    await Promise.all([...urls].map(u => fetch(u, { cache: 'reload' }).catch(() => {})));
  } finally {
    const clean = new URL(location.href); clean.searchParams.delete('ts');
    location.replace(clean.href);
  }
}

/* ---------- Boot ---------- */
window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();                  // we show our own UI instead of the browser mini-infobar
  deferredPrompt = e;
  store.del(KEY.installed);            // the browser only offers install when the app is NOT installed
  emit();
  if (popupCtx) attempt(0, Math.max(1500, popupDueAt - Date.now()));
});
window.addEventListener('appinstalled', () => {
  deferredPrompt = null;
  store.set(KEY.installed, '1');
  document.getElementById('install-card')?.remove();
  emit();
});
