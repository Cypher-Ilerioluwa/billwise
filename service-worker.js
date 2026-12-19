/* BillWise service worker.
   BUILD and the PRECACHE list are maintained by `npm run release` (scripts/bump-version.mjs). */
const BUILD = '0.2.0';
const CACHE_NAME = `billwise-static-${BUILD}`;
/*PRECACHE:START*/
const PRECACHE = [
  './',
  './index.html',
  './about.html',
  './manifest.webmanifest',
  './css/admin.css',
  './css/base.css',
  './css/components.css',
  './css/layout.css',
  './css/premium.css',
  './css/responsive.css',
  './css/variables.css',
  './js/admin.js',
  './js/app.js',
  './js/auth.js',
  './js/config.js',
  './js/database.js',
  './js/icons.js',
  './js/notifications.js',
  './js/pwa.js',
  './js/theme-init.js',
  './js/theme.js',
  './js/ui.js',
  './js/utils.js',
  './js/validation.js',
  './js/version.js',
  './assets/icons/badge-96.png',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './assets/icons/icon-maskable-192.png',
  './assets/icons/icon-maskable-512.png',
  './assets/icons/icon-192.svg',
  './assets/icons/icon-512.svg',
];
/*PRECACHE:END*/

const scopeUrl = path => new URL(path, self.registration.scope).href;
const NETWORK_TIMEOUT_MS = 5000;

// ---- Install: precache what we can. One missing file must never block the whole update. ----
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await Promise.allSettled(PRECACHE.map(url => cache.add(new Request(url, { cache: 'reload' }))));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k.startsWith('billwise-static-') && k !== CACHE_NAME).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
  if (event.data?.type === 'GET_VERSION') event.source?.postMessage({ type: 'VERSION', build: BUILD });
});

// ---- Fetch ----
function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); });
  });
}

// Code and pages: always try the network first (revalidating), fall back to the cache when offline or slow.
async function networkFirst(request, cacheKey) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const response = await withTimeout(fetch(request, { cache: 'no-cache' }), NETWORK_TIMEOUT_MS);
    if (response.ok && response.type === 'basic') cache.put(cacheKey, response.clone());
    return response;
  } catch (err) {
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
    throw err;
  }
}

// Icons and other immutable media: cache-first.
async function cacheFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok && response.type === 'basic') cache.put(request, response.clone());
  return response;
}

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  // Never cache authenticated API traffic, and always let version checks hit the network.
  if (/\/(rest|auth|functions|realtime)\/v1\//.test(url.pathname) || url.pathname.endsWith('/version.json')) return;

  if (request.mode === 'navigate') {
    const key = /\/(index\.html)?$/.test(url.pathname) ? scopeUrl('./index.html') : url.origin + url.pathname;
    event.respondWith(networkFirst(request, key).catch(() => caches.match(scopeUrl('./index.html'))));
    return;
  }
  if (/\.(?:js|css|json|html|webmanifest)$/.test(url.pathname)) {
    event.respondWith(networkFirst(request, request.url));
    return;
  }
  event.respondWith(cacheFirst(request));
});

// ---- Web Push ----
self.addEventListener('push', event => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; }
  catch { try { data = { body: event.data.text() }; } catch { /* ignore */ } }
  const title = data.title || 'BillWise';
  const options = {
    body: data.body || 'You have an update waiting in BillWise.',
    icon: scopeUrl('assets/icons/icon-192.png'),
    badge: scopeUrl('assets/icons/badge-96.png'),
    tag: data.tag || 'billwise',          // same tag => replaces instead of stacking (also dedupes with in-app delivery)
    renotify: false,
    requireInteraction: data.kind === 'overdue',
    timestamp: Date.now(),
    data: { url: data.url || './?view=reminders', kind: data.kind || null, occurrenceId: data.occurrenceId || null },
  };
  // Browsers require every push to show a notification, so we always do.
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || './', self.registration.scope).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const sameOrigin = windows.find(c => new URL(c.url).origin === new URL(target).origin);
    if (sameOrigin) {
      await sameOrigin.focus();
      sameOrigin.postMessage({ type: 'NAVIGATE', url: target });
      return;
    }
    await self.clients.openWindow(target);
  })());
});

// The push service rotated our subscription: tell any open window so it can re-subscribe and re-save it.
self.addEventListener('pushsubscriptionchange', event => {
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    .then(list => list.forEach(c => c.postMessage({ type: 'PUSH_SUBSCRIPTION_CHANGED' }))));
});
