import { VAPID_PUBLIC_KEY } from './config.js';
import { getClient, getPreferences, savePreferences, savePushSubscription, revokePushSubscription, listPushSubscriptions, claimReminder, getReminder, invokeFunction } from './database.js';
import { getRegistration, isIOS, isStandalone } from './pwa.js';
import { formatMoney, fromMinorUnits, dateOnly, formatDate } from './utils.js';

export class NotifyError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/* =====================================================================================
   Support & status
   ===================================================================================== */
export function pushSupport() {
  if (!window.isSecureContext) return { ok: false, code: 'insecure', message: 'Notifications need a secure (https) connection.' };
  if (isIOS() && !isStandalone()) return { ok: false, code: 'ios-install-required', message: 'On iPhone and iPad, add BillWise to your Home Screen first. Apple only allows notifications for installed web apps.' };
  if (!('Notification' in window) || !('serviceWorker' in navigator)) return { ok: false, code: 'unsupported', message: 'This browser does not support notifications.' };
  return { ok: true, push: 'PushManager' in window && Boolean(VAPID_PUBLIC_KEY) };
}
export const permissionState = () => ('Notification' in window ? Notification.permission : 'unsupported');

export async function getDeviceStatus() {
  const support = pushSupport();
  let subscribed = false;
  if (support.ok && 'PushManager' in window) {
    const reg = await getRegistration();
    subscribed = Boolean(await reg?.pushManager.getSubscription());
  }
  return { support, permission: permissionState(), subscribed, configured: Boolean(VAPID_PUBLIC_KEY) };
}

export function deviceLabel() {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /FxiOS|Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /iPhone|iPad|iPod/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'device';
  return `${browser} on ${os}`;
}

const urlBase64ToUint8Array = b64 => {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
};
const sameKey = (sub, key) => {
  const have = sub.options?.applicationServerKey;
  if (!have) return true;                      // cannot inspect; assume fine
  const a = new Uint8Array(have), b = urlBase64ToUint8Array(key);
  return a.length === b.length && a.every((v, i) => v === b[i]);
};

async function readyRegistration() {
  const existing = await getRegistration();
  if (existing?.active) return existing;
  return Promise.race([navigator.serviceWorker.ready, new Promise((_, rej) => setTimeout(() => rej(new NotifyError('subscribe-failed', 'The app is still starting up. Try again in a moment.')), 6000))]);
}

async function subscribeThisDevice(reg) {
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub, VAPID_PUBLIC_KEY)) { await sub.unsubscribe(); sub = null; }   // server keys were rotated
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY) });
  await savePushSubscription(sub, deviceLabel());
  return sub;
}

/* =====================================================================================
   Enable / disable (call enable from a click: browsers require a user gesture for the permission prompt)
   ===================================================================================== */
export async function enableNotifications() {
  const support = pushSupport();
  if (!support.ok) throw new NotifyError(support.code, support.message);
  let permission = Notification.permission;
  if (permission === 'default') permission = await Notification.requestPermission();
  if (permission === 'denied') throw new NotifyError('denied', 'Notifications are blocked for this site. Allow them in your browser’s site settings, then try again.');
  if (permission !== 'granted') throw new NotifyError('dismissed', 'Permission was not granted. You can try again any time.');

  if (!support.push) return { permission, push: false, reason: VAPID_PUBLIC_KEY ? 'unsupported' : 'not-configured' };
  try {
    const reg = await readyRegistration();
    await subscribeThisDevice(reg);
    await savePreferences({ push_enabled: true });
    return { permission, push: true };
  } catch (err) {
    if (err instanceof NotifyError) throw err;
    throw new NotifyError('subscribe-failed', `Could not register this device for push notifications (${err.message || 'unknown error'}).`);
  }
}

export async function disableNotifications() {
  const reg = await getRegistration();
  const sub = await reg?.pushManager?.getSubscription();
  if (sub) {
    const endpoint = sub.endpoint;
    await sub.unsubscribe().catch(() => {});
    await revokePushSubscription(endpoint).catch(() => {});
  }
  // The preference is account-wide: only switch it off when no other device is still subscribed.
  const others = await listPushSubscriptions().catch(() => []);
  if (!others.length) await savePreferences({ push_enabled: false });
}

/** Sign-out on a shared device must stop THIS device receiving the previous user's reminders. Keeps the account preference. */
export async function detachThisDevice() {
  const reg = await getRegistration();
  const sub = await reg?.pushManager?.getSubscription();
  if (!sub) return;
  const endpoint = sub.endpoint;
  await revokePushSubscription(endpoint).catch(() => {});   // must happen while still signed in
  await sub.unsubscribe().catch(() => {});
}

/** Runs after sign-in: re-creates or re-saves this device's subscription when it was lost (browser reset, app update, rotated keys). */
export async function syncSubscription() {
  try {
    if (!pushSupport().ok || !pushSupport().push || Notification.permission !== 'granted') return;
    const prefs = await getPreferences();
    if (!prefs?.push_enabled) return;
    const reg = await readyRegistration();
    await subscribeThisDevice(reg);
  } catch (err) { console.warn('Push sync skipped:', err.message || err); }
}

/* =====================================================================================
   Showing notifications
   ===================================================================================== */
export async function showLocalNotification({ title, body, tag, url = './?view=reminders', kind = null }) {
  if (permissionState() !== 'granted') return false;
  const options = {
    body, tag: tag || 'billwise', renotify: false, timestamp: Date.now(), data: { url, kind },
    icon: new URL('assets/icons/icon-192.png', document.baseURI).href, badge: new URL('assets/icons/badge-96.png', document.baseURI).href,
    requireInteraction: kind === 'overdue',
  };
  try {
    const reg = await getRegistration();
    if (reg) { await reg.showNotification(title, options); return true; }   // required on Android; works everywhere
    new Notification(title, options); return true;
  } catch { return false; }
}

export function describeReminder(r, locale) {
  const occ = r.bill_occurrences || {};
  const title = occ.bills?.title || 'A bill';
  const due = String(occ.local_due_date || '').slice(0, 10);
  const days = due ? Math.round((Date.parse(`${due}T12:00:00Z`) - Date.parse(`${dateOnly()}T12:00:00Z`)) / 86400000) : 0;
  const money = occ.expected_minor ? formatMoney(fromMinorUnits(occ.expected_minor, occ.currency_code), occ.currency_code, locale) : '';
  const when = formatDate(due, locale);
  if (r.kind === 'overdue' || days < 0) return { title: `${title} is overdue`, body: `${money ? money + ' was' : 'It was'} due ${when}. Tap to record a payment.`, kind: 'overdue' };
  const phrase = days === 0 ? 'due today' : days === 1 ? 'due tomorrow' : `due in ${days} days`;
  return { title: `${title} is ${phrase}`, body: [money, when].filter(Boolean).join(' · '), kind: 'upcoming' };
}

/* =====================================================================================
   Live delivery (Supabase Realtime) + local fallback scheduler
   Both paths funnel through fire(), which shows each reminder at most once per session.
   ===================================================================================== */
const seen = new Set();
let channel = null;
let schedulerTimer = null;
let handlers = {};

async function fire(reminderId, { fromRealtime = false } = {}) {
  if (seen.has(reminderId)) return;
  seen.add(reminderId);
  try {
    const r = await getReminder(reminderId);
    if (!r || r.channel === 'email') return;
    const msg = describeReminder(r, handlers.locale?.());
    await showLocalNotification({ ...msg, tag: `billwise-${r.occurrence_id}-${r.kind || 'upcoming'}` });
    handlers.onReminder?.(msg, r, { fromRealtime });
  } catch (err) { seen.delete(reminderId); console.warn('Could not display reminder', err.message || err); }
}

export async function startRealtime({ userId, locale, onReminder, onAnnouncement, onStatus }) {
  await stopRealtime();
  handlers = { locale, onReminder, onAnnouncement, onStatus };
  const c = await getClient();
  if (!c?.channel) return;
  channel = c.channel(`billwise-${userId}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'reminders', filter: `user_id=eq.${userId}` }, payload => {
      const row = payload.new;
      if (!row || row.status !== 'sent' || !['in_app', 'push'].includes(row.channel)) return;
      // Only react to freshly delivered reminders, not to unrelated edits of old rows.
      if (row.sent_at && Date.now() - Date.parse(row.sent_at) > 2 * 60 * 1000) return;
      fire(row.id, { fromRealtime: true });
    })
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'announcements' }, payload => handlers.onAnnouncement?.(payload.new))
    .subscribe(status => handlers.onStatus?.(status));
}
export async function stopRealtime() {
  stopLocalScheduler();
  if (channel) { try { const c = await getClient(); await c.removeChannel(channel); } catch { /* ignore */ } channel = null; }
}

/** While BillWise is open, deliver due in-app reminders even if the server worker is not running. */
export function startLocalScheduler(getReminders) {
  stopLocalScheduler();
  const tick = async () => {
    const now = Date.now();
    for (const r of getReminders()) {
      if (r.channel !== 'in_app' || !['scheduled', 'retry_scheduled'].includes(r.status)) continue;
      const due = Date.parse(r.scheduled_at_utc);
      if (due > now || now - due > 24 * 3600 * 1000) continue;
      try { if (await claimReminder(r.id)) await fire(r.id); } catch { /* try again next minute */ }
    }
  };
  setTimeout(tick, 2500);
  schedulerTimer = setInterval(tick, 60 * 1000);
}
export function stopLocalScheduler() { clearInterval(schedulerTimer); schedulerTimer = null; }

/* =====================================================================================
   Test notification: a real server push when possible, otherwise a local one.
   ===================================================================================== */
export async function sendTestNotification() {
  const status = await getDeviceStatus();
  if (!status.support.ok) throw new NotifyError(status.support.code, status.support.message);
  if (status.permission !== 'granted') throw new NotifyError('not-enabled', 'Turn on notifications first.');
  if (status.subscribed && status.configured) {
    try {
      const res = await invokeFunction('send-test-push');
      return { mode: 'push', message: res.message || 'Test notification sent to your devices.' };
    } catch (err) {
      const shown = await showLocalNotification({ title: 'BillWise notifications are on', body: 'Local test. Server push could not be reached.', tag: 'billwise-test' });
      if (shown) return { mode: 'local', message: `Showed a local notification, but the server push test failed: ${err.message}` };
      throw err;
    }
  }
  const ok = await showLocalNotification({ title: 'BillWise notifications are on', body: 'This is a test. Reminders will look like this.', tag: 'billwise-test' });
  if (!ok) throw new NotifyError('show-failed', 'The browser did not show the notification. Check your system notification settings.');
  return { mode: 'local', message: 'Test notification shown.' };
}

/* =====================================================================================
   Notification-center badge
   ===================================================================================== */
const SEEN_KEY = 'billwise-notif-seen-at';
export function unreadCount(reminders) {
  let last = 0; try { last = Number(localStorage.getItem(SEEN_KEY) || 0); } catch { /* ignore */ }
  return reminders.filter(r => r.channel === 'in_app' && r.status === 'sent' && Date.parse(r.sent_at || 0) > last && Date.now() - Date.parse(r.sent_at || 0) < 7 * 86400000).length;
}
export function markNotificationsSeen() { try { localStorage.setItem(SEEN_KEY, String(Date.now())); } catch { /* ignore */ } }
