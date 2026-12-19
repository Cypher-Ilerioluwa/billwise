import { rpc, invokeFunction } from './database.js';
import { icon, hydrateIcons } from './icons.js';
import { $, $$, escapeHTML as esc, toast, formatMoney, fromMinorUnits, initials, safeLocale } from './utils.js';
import { mountThemeMenus } from './theme.js';
import { animateCounts } from './ui.js';
import { currentBuild } from './pwa.js';

/* =====================================================================================
   BillWise admin console. Every call below goes through SECURITY DEFINER RPCs / the admin-actions Edge
   Function, both of which re-check public.is_admin() on the server. Hiding this UI is never the security boundary.
   ===================================================================================== */
const NAV = [
  ['overview', 'Overview', 'layout-dashboard'], ['users', 'Users', 'users'], ['notify', 'Announcements', 'megaphone'],
  ['health', 'Reminders', 'activity'], ['controls', 'Controls', 'sliders'], ['audit', 'Audit log', 'scroll'], ['team', 'Team', 'shield'],
];
const TITLES = {
  overview: ['Overview', 'How BillWise is doing right now.'], users: ['Users', 'Find, review and manage accounts.'],
  notify: ['Announcements', 'Talk to your users: in-app banners and push notifications.'], health: ['Reminders', 'Delivery health for scheduled reminders and push.'],
  controls: ['Controls', 'App-wide switches. Changes apply to everyone.'], audit: ['Audit log', 'Every admin action, recorded.'], team: ['Team', 'Who can access this console.'],
};
const A = { view: 'overview', ctx: null, role: null, users: { q: '', page: 0, total: 0 }, audit: { page: 0 }, chartKey: 'signups', overview: null, series: [] };
const PAGE = 20;
const root = () => $('#admin-view');
const content = () => $('#admin-content');
const locale = () => safeLocale(navigator.language);

/* ---------- formatting ---------- */
const fmtInt = n => new Intl.NumberFormat(locale()).format(Number(n || 0));
const fmtDate = ts => (ts ? new Date(ts).toLocaleDateString(locale(), { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const fmtDateTime = ts => (ts ? new Date(ts).toLocaleString(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
function ago(ts) {
  if (!ts) return 'Never';
  const s = (Date.now() - new Date(ts).getTime()) / 1000;
  const rtf = new Intl.RelativeTimeFormat(locale(), { numeric: 'auto' });
  for (const [u, n] of [['year', 31536000], ['month', 2592000], ['day', 86400], ['hour', 3600], ['minute', 60]]) if (Math.abs(s) >= n) return rtf.format(-Math.round(s / n), u);
  return 'Just now';
}
const chip = (text, cls = '') => `<span class="chip ${cls}">${esc(text)}</span>`;
const isSuspended = u => u.banned_until && new Date(u.banned_until) > new Date();
function userChips(u) {
  const out = [];
  if (u.role) out.push(chip(u.role === 'owner' ? 'Owner' : 'Admin', 'chip-brand'));
  out.push(isSuspended(u) ? chip('Suspended', 'chip-bad') : !u.confirmed ? chip('Unconfirmed', 'chip-warn') : chip('Active', 'chip-ok'));
  return out.join('');
}
const avatar = (name, email, size = '') => `<span class="a-avatar ${size}">${esc(initials(name || email || '?'))}</span>`;

function friendlyError(err) {
  const msg = String(err?.message || err || 'Something went wrong');
  if (/could not find the function|PGRST202|does not exist/i.test(msg)) return 'The admin database functions are missing. Run migration 0002_reliability_push_admin.sql in your Supabase SQL editor.';
  if (/not authorized|42501/i.test(msg)) return 'Your account no longer has admin access.';
  return msg;
}

/* ---------- small SVG charts (no dependencies) ---------- */
function sparkline(values) {
  if (!values.length) return '';
  const max = Math.max(1, ...values), W = 96, H = 30;
  const pts = values.map((v, i) => `${(i / Math.max(1, values.length - 1) * W).toFixed(1)},${(H - 3 - (v / max) * (H - 6)).toFixed(1)}`);
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"><polyline points="${pts.join(' ')}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

function areaChart(points, key) {
  const W = 640, H = 240, P = { l: 38, r: 14, t: 16, b: 28 };
  const vals = points.map(p => Number(p[key] || 0));
  const top = Math.max(4, Math.ceil(Math.max(...vals) / 4) * 4);
  const x = i => P.l + (i / Math.max(1, points.length - 1)) * (W - P.l - P.r);
  const y = v => P.t + (1 - v / top) * (H - P.t - P.b);
  const line = vals.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const area = `${line} L${x(vals.length - 1).toFixed(1)},${H - P.b} L${x(0).toFixed(1)},${H - P.b} Z`;
  const grid = [0, 1, 2, 3, 4].map(i => { const v = top / 4 * i; return `<line x1="${P.l}" x2="${W - P.r}" y1="${y(v)}" y2="${y(v)}" class="g-line"/><text x="${P.l - 8}" y="${y(v) + 4}" class="g-label" text-anchor="end">${Math.round(v)}</text>`; }).join('');
  const xl = points.map((p, i) => (i % 6 === 0 || i === points.length - 1) ? `<text x="${x(i)}" y="${H - 8}" class="g-label" text-anchor="middle">${new Date(p.day + 'T12:00:00').toLocaleDateString(locale(), { day: 'numeric', month: 'short' })}</text>` : '').join('');
  return `<div class="chart" data-chart>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(key)} over the last 30 days">
      <defs><linearGradient id="ag" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--emerald);stop-opacity:.32"/><stop offset="1" style="stop-color:var(--emerald);stop-opacity:0"/></linearGradient></defs>
      ${grid}${xl}<path d="${area}" fill="url(#ag)"/><path d="${line}" class="g-stroke" fill="none"/>
      <line class="g-cursor" y1="${P.t}" y2="${H - P.b}" hidden/><circle class="g-dot" r="4.5" hidden/>
    </svg><div class="chart-tip" hidden></div></div>`;
}
function wireChart(points, key) {
  const wrap = $('[data-chart]', content()); if (!wrap) return;
  const svg = $('svg', wrap), tip = $('.chart-tip', wrap), cur = $('.g-cursor', wrap), dot = $('.g-dot', wrap);
  const W = 640, H = 240, P = { l: 38, r: 14, t: 16, b: 28 };
  const vals = points.map(p => Number(p[key] || 0)); const top = Math.max(4, Math.ceil(Math.max(...vals) / 4) * 4);
  svg.addEventListener('pointermove', e => {
    const r = svg.getBoundingClientRect(); const px = ((e.clientX - r.left) / r.width) * W;
    const i = Math.max(0, Math.min(points.length - 1, Math.round(((px - P.l) / (W - P.l - P.r)) * (points.length - 1))));
    const cx = P.l + (i / Math.max(1, points.length - 1)) * (W - P.l - P.r), cy = P.t + (1 - vals[i] / top) * (H - P.t - P.b);
    cur.setAttribute('x1', cx); cur.setAttribute('x2', cx); dot.setAttribute('cx', cx); dot.setAttribute('cy', cy);
    cur.hidden = dot.hidden = tip.hidden = false;
    tip.innerHTML = `<b>${fmtInt(vals[i])}</b> ${esc(key)}<small>${new Date(points[i].day + 'T12:00:00').toLocaleDateString(locale(), { weekday: 'short', day: 'numeric', month: 'short' })}</small>`;
    tip.style.left = `${Math.min(88, Math.max(12, (cx / W) * 100))}%`;
  });
  svg.addEventListener('pointerleave', () => { cur.hidden = dot.hidden = tip.hidden = true; });
}

const STATUS_COLORS = { sent: 'var(--emerald)', scheduled: 'var(--blue-fg)', retry_scheduled: 'var(--warn-fg)', processing: 'var(--purple-fg)', failed: 'var(--bad-fg)', cancelled: 'var(--faint)' };
const STATUS_LABELS = { sent: 'Delivered', scheduled: 'Scheduled', retry_scheduled: 'Retrying', processing: 'Processing', failed: 'Failed', cancelled: 'Cancelled' };
function donut(counts) {
  const entries = Object.entries(counts).filter(([, n]) => n > 0); const total = entries.reduce((s, [, n]) => s + n, 0);
  if (!total) return `<div class="a-empty">No reminders yet.</div>`;
  let acc = 0;
  const segs = entries.map(([k, n]) => { const pct = (n / total) * 100; const s = `<circle r="15.9155" cx="21" cy="21" fill="none" stroke="${STATUS_COLORS[k] || 'var(--faint)'}" stroke-width="5" stroke-dasharray="${pct.toFixed(2)} ${(100 - pct).toFixed(2)}" stroke-dashoffset="${(25 - acc).toFixed(2)}"/>`; acc += pct; return s; }).join('');
  return `<div class="donut-wrap"><svg viewBox="0 0 42 42" class="donut" role="img" aria-label="Reminder status breakdown"><circle r="15.9155" cx="21" cy="21" fill="none" stroke="var(--track)" stroke-width="5"/>${segs}</svg>
    <div class="donut-center"><b>${fmtInt(total)}</b><small>reminders</small></div></div>
    <ul class="legend">${entries.map(([k, n]) => `<li><i style="background:${STATUS_COLORS[k] || 'var(--faint)'}"></i>${STATUS_LABELS[k] || k}<b>${fmtInt(n)}</b></li>`).join('')}</ul>`;
}

/* ---------- shell ---------- */
export function mountAdmin(ctx) {
  A.ctx = ctx;
  try { A.view = sessionStorage.getItem('billwise-admin-view') || 'overview'; } catch { A.view = 'overview'; }
  if (!TITLES[A.view]) A.view = 'overview';
  const u = ctx.user;
  root().innerHTML = `
  <div class="admin-shell">
    <aside class="admin-sidebar" id="admin-sidebar" aria-label="Admin navigation">
      <a class="brand sidebar-brand" href="#"><span class="brand-mark">B<span>W</span></span><span>billwise</span></a>
      <div class="admin-badge">${icon('shield', 14)} ADMIN CONSOLE</div>
      <nav class="admin-nav">${NAV.map(([v, l, i]) => `<button class="nav-item" data-aview="${v}"><span data-icon="${i}"></span>${l}</button>`).join('')}</nav>
      <div class="admin-side-foot">
        <button class="nav-item" data-act="workspace"><span data-icon="arrow-left"></span>My workspace</button>
        <div class="admin-me">${avatar(null, u.email)}<div><b id="admin-me-email">${esc(u.email || '')}</b><small id="admin-me-role">Admin</small></div>
          <button class="icon-btn" data-act="signout" aria-label="Sign out" title="Sign out"><span data-icon="log-out" data-size="17"></span></button></div>
      </div>
    </aside>
    <div class="admin-scrim" data-act="close-nav"></div>
    <div class="admin-main">
      <header class="admin-topbar">
        <button class="icon-btn admin-menu-btn" data-act="open-nav" aria-label="Open navigation"><span data-icon="menu"></span></button>
        <div class="admin-crumb"><span>Admin</span><i>/</i><b id="admin-crumb">Overview</b></div>
        <div class="admin-top-actions">
          <button class="icon-btn" data-act="refresh" aria-label="Refresh" title="Refresh"><span data-icon="refresh" data-size="17"></span></button>
          <span data-theme-mount></span>
          <span class="admin-top-avatar">${avatar(null, u.email)}</span>
        </div>
      </header>
      <main id="admin-content" tabindex="-1" aria-live="polite"></main>
    </div>
  </div>
  <aside class="a-drawer" id="a-drawer" hidden aria-label="User details"></aside><div class="a-drawer-scrim" id="a-drawer-scrim" hidden></div>`;
  hydrateIcons(root()); mountThemeMenus(root());
  root().onclick = onClick; root().onsubmit = onSubmit; root().oninput = onInput;
  rpc('admin_list_admins').then(list => {
    const me = list.find(a => a.user_id === u.id); A.role = me?.role || 'admin';
    const el = $('#admin-me-role'); if (el) el.textContent = A.role === 'owner' ? 'Owner' : 'Admin';
  }).catch(() => {});
  go(A.view);
}
export function unmountAdmin() { if (root()) { root().onclick = root().onsubmit = root().oninput = null; root().innerHTML = ''; } A.ctx = null; }

function go(view) {
  A.view = view; try { sessionStorage.setItem('billwise-admin-view', view); } catch { /* ignore */ }
  $$('.admin-nav .nav-item').forEach(b => b.classList.toggle('active', b.dataset.aview === view));
  $('#admin-crumb').textContent = TITLES[view][0];
  $('#admin-sidebar').classList.remove('open'); $('.admin-scrim')?.classList.remove('show');
  closeDrawer(); render();
}

function pageHead(view, actions = '') {
  const [t, s] = TITLES[view];
  return `<div class="page-heading"><div><div class="eyebrow eyebrow-line"><i></i> ADMIN CONSOLE</div><h1>${t}</h1><p>${s}</p></div>${actions ? `<div class="heading-actions">${actions}</div>` : ''}</div>`;
}
function setContent(html, animate = true) {
  const c = content(); c.innerHTML = html; hydrateIcons(c);
  if (animate) { c.classList.remove('view-enter'); void c.offsetWidth; c.classList.add('view-enter'); window.scrollTo({ top: 0 }); animateCounts(c, navigator.language); }
}
const skeleton = () => `<div class="skeleton-page"><div class="skeleton sk-title"></div><div class="skeleton sk-sub"></div><div class="sk-stats"><div class="skeleton sk-card"></div><div class="skeleton sk-card"></div><div class="skeleton sk-card"></div><div class="skeleton sk-card"></div></div><div class="skeleton sk-panel"></div></div>`;
const errorCard = (err, view) => `${pageHead(view)}<div class="panel a-error"><div class="panel-body"><span class="a-error-ico">${icon('alert', 22)}</span><h3>We couldn’t load this page</h3><p>${esc(friendlyError(err))}</p><button class="btn btn-primary" data-act="refresh">Try again</button></div></div>`;

const VIEWS = { overview: viewOverview, users: viewUsers, notify: viewNotify, health: viewHealth, controls: viewControls, audit: viewAudit, team: viewTeam };
async function render() {
  const view = A.view; setContent(skeleton(), false);
  try { const html = await VIEWS[view](); if (A.view !== view) return; setContent(html.html ?? html); html.after?.(); }
  catch (err) { if (A.view === view) setContent(errorCard(err, view), false); }
}

/* ---------- Overview ---------- */
const kpi = (label, value, foot, ico, spark = '', cls = '') => `<article class="stat-card kpi"><div class="stat-top"><span>${label}</span><span class="stat-icon" data-icon="${ico}" data-size="17"></span></div><div class="stat-value">${value}</div><div class="kpi-foot"><div class="stat-foot ${cls}">${foot}</div>${spark ? `<span class="kpi-spark">${spark}</span>` : ''}</div></article>`;

async function viewOverview() {
  const [o, h, s] = await Promise.all([rpc('admin_overview'), rpc('admin_reminder_health'), rpc('admin_get_settings')]);
  A.overview = o; A.series = o.series || [];
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
  const delta = o.users_prev_7d ? Math.round(((o.users_7d - o.users_prev_7d) / o.users_prev_7d) * 100) : null;
  const sp = k => sparkline(A.series.map(p => Number(p[k] || 0)));
  const maint = s.maintenance?.enabled;
  const run = h.last_run || {}; const stale = !run.at || (Date.now() - new Date(run.at)) > 20 * 60 * 1000;
  const html = `${pageHead('overview', `<span class="a-updated">Updated ${new Date().toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })}</span>`)}
  ${maint ? `<div class="a-banner warn">${icon('wrench', 18)}<div><b>Maintenance mode is ON.</b> Users are read-only and see a maintenance screen. <button class="link-btn" data-aview-go="controls">Manage</button></div></div>` : ''}
  <div class="stats-grid admin-kpis">
    ${kpi('Total users', fmtInt(o.users_total), delta === null ? `${fmtInt(o.users_7d)} joined this week` : `${delta >= 0 ? '▲' : '▼'} ${Math.abs(delta)}% vs last week · ${fmtInt(o.users_7d)} new`, 'users', sp('signups'), delta !== null && delta >= 0 ? 'positive' : '')}
    ${kpi('Active this week', fmtInt(o.active_7d), `${pct(o.active_7d, o.users_total)}% of all users signed in`, 'zap')}
    ${kpi('Bills tracked', fmtInt(o.bills_total), `${fmtInt(o.bills_30d)} added in 30 days`, 'list', sp('bills'))}
    ${kpi('Payments (30 days)', fmtInt(o.payments_30d), 'payment records created', 'wallet', sp('payments'))}
    ${kpi('Overdue right now', fmtInt(o.overdue), 'unpaid occurrences past due', 'alert', '', o.overdue ? 'warn-text' : '')}
    ${kpi('Push devices', fmtInt(o.push_devices), `${fmtInt(o.push_users)} users can be reached`, 'bell')}
  </div>
  <div class="admin-grid-2">
    <section class="panel"><div class="panel-header"><div><h2>Growth</h2><p>Last 30 days</p></div>
      <div class="seg" role="tablist">${[['signups', 'Signups'], ['bills', 'Bills'], ['payments', 'Payments']].map(([k, l]) => `<button role="tab" class="${A.chartKey === k ? 'on' : ''}" data-act="chart-tab" data-key="${k}" aria-selected="${A.chartKey === k}">${l}</button>`).join('')}</div></div>
      <div class="panel-body" id="chart-slot">${areaChart(A.series, A.chartKey)}</div></section>
    <section class="panel"><div class="panel-header"><div><h2>Reminder delivery</h2><p>All time, by status</p></div><button class="small-link" data-aview-go="health">Details →</button></div><div class="panel-body donut-card">${donut(h.by_status || {})}</div></section>
  </div>
  <div class="admin-grid-3">
    <section class="panel"><div class="panel-header"><div><h2>Payment volume</h2><p>Recorded in the last 30 days</p></div></div><div class="panel-body">${(o.volume_30d || []).length
      ? (o.volume_30d).map(v => `<div class="vol-row"><span class="vol-cur">${esc(v.currency)}</span><span class="vol-count">${fmtInt(v.count)} payments</span><b>${esc(formatMoney(fromMinorUnits(v.minor, v.currency), v.currency, locale()))}</b></div>`).join('')
      : `<div class="a-empty">No payments recorded in the last 30 days.</div>`}</div></section>
    <section class="panel"><div class="panel-header"><div><h2>Account health</h2><p>Across all users</p></div></div><div class="panel-body">
      <div class="vol-row"><span>Suspended</span><b>${fmtInt(o.banned)}</b></div><div class="vol-row"><span>Email not confirmed</span><b>${fmtInt(o.unconfirmed)}</b></div>
      <div class="vol-row"><span>Due now in queue</span><b>${fmtInt(h.due_now)}</b></div><div class="vol-row"><span>Failed reminders</span><b>${fmtInt((h.by_status || {}).failed || 0)}</b></div></div></section>
    <section class="panel"><div class="panel-header"><div><h2>Reminder worker</h2><p>${run.at ? `Last run ${ago(run.at)}` : 'Has not run yet'}</p></div>${chip(stale ? 'Needs attention' : 'Healthy', stale ? 'chip-warn' : 'chip-ok')}</div><div class="panel-body">
      ${stale ? `<p class="a-hint">${run.at ? 'It has been more than 20 minutes.' : 'No run has been recorded.'} Check that the cron schedule for <code>process-reminders</code> is active.</p>` : `<div class="vol-row"><span>Sent last run</span><b>${fmtInt(run.sent)}</b></div><div class="vol-row"><span>Push delivered</span><b>${fmtInt(run.push_sent)}</b></div>`}
      <div class="vol-row"><span>Push configured</span><b>${run.push_configured ? 'Yes' : 'Not yet'}</b></div>
      <button class="btn btn-quiet" data-act="run-worker">${icon('refresh', 16)} Run now</button></div></section>
  </div>`;
  return { html, after: () => wireChart(A.series, A.chartKey) };
}

/* ---------- Users ---------- */
async function viewUsers() {
  const html = `${pageHead('users')}
  <section class="panel"><div class="a-toolbar"><label class="a-search">${icon('search', 17)}<input id="user-search" type="search" placeholder="Search by name, email or user ID" value="${esc(A.users.q)}" autocomplete="off" aria-label="Search users"></label><span class="a-count" id="user-count"></span></div>
  <div id="users-table"></div></section>`;
  return { html, after: () => loadUsers() };
}
let searchTimer;
async function loadUsers() {
  const slot = $('#users-table'); if (!slot) return;
  slot.innerHTML = `<div class="a-loading"><span class="spinner"></span></div>`;
  try {
    const r = await rpc('admin_list_users', { p_search: A.users.q || null, p_limit: PAGE, p_offset: A.users.page * PAGE });
    A.users.total = r.total; const rows = r.rows || [];
    $('#user-count').textContent = `${fmtInt(r.total)} ${r.total === 1 ? 'user' : 'users'}`;
    if (!rows.length) { slot.innerHTML = `<div class="a-empty big">${icon('users', 26)}<h3>No users found</h3><p>${A.users.q ? 'Try a different search.' : 'Accounts will appear here as people sign up.'}</p></div>`; return; }
    const pages = Math.max(1, Math.ceil(r.total / PAGE));
    slot.innerHTML = `<div class="a-table-wrap"><table class="a-table"><thead><tr><th>User</th><th>Status</th><th>Joined</th><th>Last active</th><th class="num">Bills</th><th class="num">Payments</th><th class="num">Devices</th></tr></thead><tbody>
      ${rows.map(u => `<tr tabindex="0" data-act="user-open" data-id="${esc(u.id)}"><td><div class="a-user">${avatar(u.name, u.email)}<div><b>${esc(u.name || u.email?.split('@')[0] || 'Unnamed')}</b><small>${esc(u.email || '')}</small></div></div></td>
      <td>${userChips(u)}</td><td>${fmtDate(u.created_at)}</td><td title="${esc(fmtDateTime(u.last_sign_in_at))}">${ago(u.last_sign_in_at)}</td><td class="num">${fmtInt(u.bills)}</td><td class="num">${fmtInt(u.payments)}</td><td class="num">${fmtInt(u.devices)}</td></tr>`).join('')}</tbody></table></div>
      <div class="a-pager"><span>Page ${A.users.page + 1} of ${pages}</span><div><button class="btn btn-quiet" data-act="users-prev" ${A.users.page === 0 ? 'disabled' : ''}>${icon('chevron-left', 16)} Previous</button><button class="btn btn-quiet" data-act="users-next" ${A.users.page + 1 >= pages ? 'disabled' : ''}>Next ${icon('chevron-right', 16)}</button></div></div>`;
  } catch (err) { slot.innerHTML = `<div class="a-empty big">${icon('alert', 26)}<h3>Could not load users</h3><p>${esc(friendlyError(err))}</p></div>`; }
}

/* ---------- User drawer ---------- */
function closeDrawer() { const d = $('#a-drawer'); if (!d) return; d.classList.remove('open'); setTimeout(() => { d.hidden = true; d.innerHTML = ''; }, 220); const sc = $('#a-drawer-scrim'); if (sc) sc.hidden = true; }
async function openDrawer(id) {
  const d = $('#a-drawer'), sc = $('#a-drawer-scrim');
  d.hidden = false; sc.hidden = false; d.innerHTML = `<div class="a-loading"><span class="spinner"></span></div>`; requestAnimationFrame(() => d.classList.add('open'));
  try {
    const u = await rpc('admin_user_detail', { p_user_id: id });
    const suspended = isSuspended(u), self = u.id === A.ctx.user.id, target = !!u.role;
    const stat = (v, l) => `<div class="d-stat"><b>${fmtInt(v)}</b><small>${l}</small></div>`;
    d.innerHTML = `<div class="d-head"><button class="icon-btn" data-act="drawer-close" aria-label="Close">${icon('x', 17)}</button></div>
    <div class="d-profile">${avatar(u.name, u.email, 'xl')}<h2>${esc(u.name || u.email?.split('@')[0] || 'Unnamed')}</h2><p>${esc(u.email || '')}</p><div class="d-chips">${userChips(u)}</div></div>
    <div class="d-stats">${stat(u.bills_active, 'Active bills')}${stat(u.bills_archived, 'Archived')}${stat(u.payments, 'Payments')}${stat(u.reminders_sent, 'Reminders sent')}</div>
    <dl class="d-list"><div><dt>Joined</dt><dd>${fmtDate(u.created_at)}</dd></div><div><dt>Last sign-in</dt><dd>${u.last_sign_in_at ? `${fmtDateTime(u.last_sign_in_at)} · ${ago(u.last_sign_in_at)}` : 'Never'}</dd></div>
      <div><dt>Currency</dt><dd>${esc(u.currency || '—')}</dd></div><div><dt>Locale · Time zone</dt><dd>${esc(u.locale || '—')} · ${esc(u.timezone || '—')}</dd></div>
      <div><dt>Notifications</dt><dd>${u.prefs ? [u.prefs.in_app && 'In-app', u.prefs.push && 'Push', u.prefs.email && 'Email'].filter(Boolean).join(', ') || 'All off' : '—'}</dd></div>
      <div><dt>Failed reminders</dt><dd>${fmtInt(u.reminders_failed)}</dd></div></dl>
    <h3 class="d-sub">Devices (${(u.devices || []).length})</h3>
    ${(u.devices || []).length ? (u.devices).map(v => `<div class="d-device">${icon('smartphone', 17)}<div><b>${esc(v.label || 'Unknown device')}</b><small>Added ${fmtDate(v.added)}${v.last_success ? ` · last delivered ${ago(v.last_success)}` : ''}${v.failures ? ` · ${v.failures} failures` : ''}</small></div></div>`).join('') : `<p class="a-hint">No push devices.</p>`}
    ${(u.admin_history || []).length ? `<h3 class="d-sub">Admin history</h3>${u.admin_history.map(a => `<div class="d-hist"><b>${esc((AUDIT[a.action] || [a.action])[0])}</b><small>${esc(a.by || 'system')} · ${ago(a.at)}</small></div>`).join('')}` : ''}
    <div class="d-actions">
      <button class="btn btn-quiet" data-act="copy-id" data-id="${esc(u.id)}">${icon('copy', 16)} Copy user ID</button>
      ${self || target ? `<p class="a-hint">${self ? 'This is you.' : 'Admin accounts can’t be suspended or deleted from here. Remove admin access on the Team page first.'}</p>` : `
      <button class="btn btn-quiet" data-act="${suspended ? 'user-unsuspend' : 'user-suspend'}" data-id="${esc(u.id)}" data-email="${esc(u.email || '')}">${icon(suspended ? 'check-circle' : 'ban', 16)} ${suspended ? 'Reactivate account' : 'Suspend account'}</button>
      <button class="btn btn-danger" data-act="user-delete" data-id="${esc(u.id)}" data-email="${esc(u.email || '')}">${icon('trash', 16)} Delete account…</button>`}
    </div>`;
  } catch (err) { d.innerHTML = `<div class="d-head"><button class="icon-btn" data-act="drawer-close" aria-label="Close">${icon('x', 17)}</button></div><div class="a-empty big">${icon('alert', 26)}<h3>Could not load user</h3><p>${esc(friendlyError(err))}</p></div>`; }
}

/* ---------- Announcements & push ---------- */
function annStatus(a) {
  const now = Date.now();
  if (!a.active) return ['Off', ''];
  if (a.ends_at && new Date(a.ends_at) < now) return ['Expired', 'chip-warn'];
  if (new Date(a.starts_at) > now) return ['Scheduled', 'chip-info'];
  return ['Live', 'chip-ok'];
}
async function viewNotify() {
  const [anns, casts] = await Promise.all([rpc('admin_list_announcements'), rpc('admin_list_broadcasts')]);
  const html = `${pageHead('notify')}<div class="admin-grid-2 top">
  <section class="panel"><div class="panel-header"><div><h2>In-app announcement</h2><p>A banner shown to every signed-in user, live.</p></div></div>
    <form class="panel-body a-form" id="ann-form"><div class="field"><label for="ann-title">Title</label><input id="ann-title" maxlength="120" required placeholder="Scheduled maintenance on Sunday"></div>
      <div class="field"><label for="ann-body">Message</label><textarea id="ann-body" maxlength="600" rows="3" required placeholder="Keep it short and useful."></textarea></div>
      <div class="a-row"><div class="field"><label for="ann-level">Style</label><select id="ann-level"><option value="info">Info</option><option value="success">Good news</option><option value="warning">Warning</option></select></div>
        <div class="field"><label for="ann-ends">Hide after (optional)</label><input id="ann-ends" type="date"></div></div>
      <button class="btn btn-primary" type="submit">${icon('megaphone', 16)} Publish announcement</button></form></section>
  <section class="panel"><div class="panel-header"><div><h2>Push broadcast</h2><p>A system notification to every subscribed device.</p></div></div>
    <form class="panel-body a-form" id="cast-form"><div class="field"><label for="cast-title">Title <small class="cnt" id="cast-title-n">0/80</small></label><input id="cast-title" maxlength="80" required placeholder="What’s new in BillWise"></div>
      <div class="field"><label for="cast-body">Message <small class="cnt" id="cast-body-n">0/240</small></label><textarea id="cast-body" maxlength="240" rows="3" required placeholder="Short and clear works best."></textarea></div>
      <div class="field"><label for="cast-url">Opens (optional)</label><input id="cast-url" placeholder="./?view=reminders" maxlength="200"></div>
      <button class="btn btn-primary" type="submit">${icon('send', 16)} Send to all devices</button></form></section></div>
  <div class="admin-grid-2 top">
  <section class="panel"><div class="panel-header"><div><h2>Announcements</h2><p>${anns.length} total</p></div></div><div class="panel-body">${anns.length ? anns.map(a => { const [t, c] = annStatus(a); return `<div class="ann-row"><span class="ann-dot ${esc(a.level)}"></span><div class="ann-main"><b>${esc(a.title)}</b><small>${esc(a.body)}</small><small>${fmtDate(a.created_at)}${a.ends_at ? ` · until ${fmtDate(a.ends_at)}` : ''}</small></div>${chip(t, c)}
        <label class="switch" title="${a.active ? 'Turn off' : 'Turn on'}"><input type="checkbox" data-act="ann-toggle" data-id="${esc(a.id)}" ${a.active ? 'checked' : ''} aria-label="Active"><i></i></label>
        <button class="icon-btn" data-act="ann-delete" data-id="${esc(a.id)}" aria-label="Delete announcement">${icon('trash', 16)}</button></div>`; }).join('') : `<div class="a-empty">No announcements yet.</div>`}</div></section>
  <section class="panel"><div class="panel-header"><div><h2>Broadcast history</h2><p>Most recent 20</p></div></div><div class="panel-body">${casts.length ? casts.map(c => `<div class="ann-row"><span class="ann-dot info"></span><div class="ann-main"><b>${esc(c.title)}</b><small>${esc(c.body)}</small><small>${fmtDateTime(c.created_at)}</small></div><div class="cast-n"><b>${fmtInt(c.sent_count)}</b><small>delivered</small>${c.failed_count ? `<small class="bad">${fmtInt(c.failed_count)} failed</small>` : ''}</div></div>`).join('') : `<div class="a-empty">No broadcasts sent yet.</div>`}</div></section></div>`;
  return html;
}

/* ---------- Reminders health ---------- */
async function viewHealth() {
  const h = await rpc('admin_reminder_health'); const st = h.by_status || {}; const run = h.last_run || {};
  const stale = !run.at || (Date.now() - new Date(run.at)) > 20 * 60 * 1000;
  const tile = (l, v, cls = '') => `<div class="h-tile ${cls}"><b>${fmtInt(v)}</b><small>${l}</small></div>`;
  return `${pageHead('health', `<button class="btn btn-primary" data-act="run-worker">${icon('refresh', 16)} Run worker now</button>`)}
  <div class="h-tiles">${tile('Due right now', h.due_now, h.due_now > 25 ? 'warn' : '')}${tile('Scheduled', (st.scheduled || 0) + (st.retry_scheduled || 0))}${tile('Delivered', st.sent || 0, 'ok')}${tile('Failed', st.failed || 0, st.failed ? 'bad' : '')}${tile('Cancelled', st.cancelled || 0)}</div>
  <div class="admin-grid-2 top"><section class="panel"><div class="panel-header"><div><h2>Worker</h2><p>${run.at ? `Last run ${fmtDateTime(run.at)} (${ago(run.at)})` : 'No run recorded yet'}</p></div>${chip(stale ? 'Needs attention' : 'Healthy', stale ? 'chip-warn' : 'chip-ok')}</div><div class="panel-body">
    ${stale ? `<div class="a-banner warn">${icon('alert', 18)}<div>The worker hasn’t reported in recently. Reminders and push won’t go out until <code>process-reminders</code> is scheduled. See DEPLOYMENT.md, step 5.</div></div>` : ''}
    <div class="vol-row"><span>Scheduled this run</span><b>${fmtInt(run.scheduled)}</b></div><div class="vol-row"><span>Claimed</span><b>${fmtInt(run.claimed)}</b></div><div class="vol-row"><span>Sent</span><b>${fmtInt(run.sent)}</b></div>
    <div class="vol-row"><span>Retrying / failed</span><b>${fmtInt(run.retried)} / ${fmtInt(run.failed)}</b></div><div class="vol-row"><span>Push delivered / failed</span><b>${fmtInt(run.push_sent)} / ${fmtInt(run.push_failed)}</b></div>
    <div class="vol-row"><span>VAPID keys configured</span><b>${run.push_configured ? 'Yes' : 'No'}</b></div></div></section>
  <section class="panel"><div class="panel-header"><div><h2>Channels</h2><p>Last 30 days</p></div></div><div class="panel-body">${Object.entries(h.by_channel || {}).length ? Object.entries(h.by_channel).map(([k, n]) => `<div class="vol-row"><span>${esc({ in_app: 'In-app', push: 'Push', email: 'Email' }[k] || k)}</span><b>${fmtInt(n)}</b></div>`).join('') : `<div class="a-empty">Nothing scheduled in the last 30 days.</div>`}</div></section></div>
  <section class="panel"><div class="panel-header"><div><h2>Recent failures</h2><p>Latest 15</p></div></div>${(h.failures || []).length ? `<div class="a-table-wrap"><table class="a-table"><thead><tr><th>When</th><th>Channel</th><th>Kind</th><th class="num">Attempts</th><th>Reason</th></tr></thead><tbody>${h.failures.map(f => `<tr><td>${fmtDateTime(f.at)}</td><td>${esc(f.channel)}</td><td>${esc(f.kind)}</td><td class="num">${fmtInt(f.attempts)}</td><td>${esc(f.error || '—')}</td></tr>`).join('')}</tbody></table></div>` : `<div class="panel-body"><div class="a-empty">No failed reminders.</div></div>`}</section>`;
}

/* ---------- Controls ---------- */
async function viewControls() {
  const s = await rpc('admin_get_settings'); const m = s.maintenance || {}; const mv = s.min_version?.version || '';
  const run = s.last_worker_run || {};
  return `${pageHead('controls')}<div class="admin-grid-2 top">
  <section class="panel"><div class="panel-header"><div><h2>Maintenance mode</h2><p>Make the app read-only while you work.</p></div>${chip(m.enabled ? 'ON' : 'Off', m.enabled ? 'chip-warn' : 'chip-ok')}</div>
    <form class="panel-body a-form" id="maint-form"><div class="toggle-row"><span><b>Enable maintenance mode</b><small>Users can’t add or edit bills or record payments (enforced by the database) and see your message. Admins are unaffected.</small></span><input type="checkbox" id="maint-enabled" ${m.enabled ? 'checked' : ''}></div>
      <div class="field"><label for="maint-message">Message shown to users</label><textarea id="maint-message" rows="3" maxlength="300">${esc(m.message || '')}</textarea></div>
      <button class="btn btn-primary" type="submit">Save maintenance settings</button></form></section>
  <section class="panel"><div class="panel-header"><div><h2>Minimum app version</h2><p>Require devices to update before continuing.</p></div></div>
    <form class="panel-body a-form" id="minver-form"><div class="field"><label for="minver">Minimum version</label><input id="minver" value="${esc(mv)}" placeholder="e.g. 0.2.0 (leave empty for no minimum)" pattern="^(\\d+(\\.\\d+){0,2})?$" maxlength="20"></div>
      <p class="a-hint">Devices running an older build are shown an “Update required” screen with a one-tap update. Use after a release that fixes something important.</p>
      <button class="btn btn-primary" type="submit">Save minimum version</button></form></section></div>
  <section class="panel"><div class="panel-header"><div><h2>Environment</h2><p>Read-only deployment information</p></div></div><div class="panel-body">
    <div class="vol-row"><span>This console’s build</span><b>${esc(currentBuild)}</b></div><div class="vol-row"><span>Push (VAPID) configured</span><b>${run.push_configured ? 'Yes' : run.at ? 'No' : 'Unknown, worker has not run'}</b></div>
    <div class="vol-row"><span>Last worker run</span><b>${run.at ? fmtDateTime(run.at) : 'Never'}</b></div></div></section>`;
}

/* ---------- Audit ---------- */
const AUDIT = {
  'user.suspend': ['Suspended a user', 'ban'], 'user.reactivate': ['Reactivated a user', 'check-circle'], 'user.delete': ['Deleted an account', 'trash'],
  'broadcast.send': ['Sent a push broadcast', 'send'], 'worker.run': ['Ran the reminder worker', 'activity'], 'setting.update': ['Changed a setting', 'sliders'],
  'announcement.create': ['Published an announcement', 'megaphone'], 'announcement.activate': ['Turned an announcement on', 'megaphone'], 'announcement.deactivate': ['Turned an announcement off', 'megaphone'],
  'announcement.delete': ['Deleted an announcement', 'trash'], 'admin.grant': ['Granted admin access', 'shield'], 'admin.revoke': ['Removed admin access', 'shield'],
};
function auditDetail(r) {
  const m = r.metadata || {};
  if (m.email) return m.email; if (m.title) return `${m.title}${m.sent !== undefined ? ` · ${m.sent} delivered` : ''}`;
  if (r.target_type === 'setting') return `${r.target_id}${m.enabled !== undefined ? (m.enabled ? ' → on' : ' → off') : m.version !== undefined ? ` → ${m.version || 'none'}` : ''}`;
  if (r.action === 'worker.run') return `${m.sent ?? 0} sent, ${m.failed ?? 0} failed`;
  return r.target_id || '';
}
async function viewAudit() {
  const r = await rpc('admin_audit_list', { p_limit: PAGE, p_offset: A.audit.page * PAGE }); const pages = Math.max(1, Math.ceil(r.total / PAGE));
  return `${pageHead('audit')}<section class="panel">${(r.rows || []).length ? `<div class="a-table-wrap"><table class="a-table"><thead><tr><th>When</th><th>Admin</th><th>Action</th><th>Details</th></tr></thead><tbody>
    ${r.rows.map(x => { const [label, ico] = AUDIT[x.action] || [x.action, 'activity']; return `<tr><td title="${esc(new Date(x.created_at).toISOString())}">${fmtDateTime(x.created_at)}</td><td>${esc(x.admin_email || 'system')}</td><td><span class="a-act">${icon(ico, 16)}${esc(label)}</span></td><td class="muted">${esc(auditDetail(x))}</td></tr>`; }).join('')}</tbody></table></div>
    <div class="a-pager"><span>Page ${A.audit.page + 1} of ${pages} · ${fmtInt(r.total)} entries</span><div><button class="btn btn-quiet" data-act="audit-prev" ${A.audit.page === 0 ? 'disabled' : ''}>${icon('chevron-left', 16)} Newer</button><button class="btn btn-quiet" data-act="audit-next" ${A.audit.page + 1 >= pages ? 'disabled' : ''}>Older ${icon('chevron-right', 16)}</button></div></div>`
    : `<div class="panel-body"><div class="a-empty big">${icon('scroll', 26)}<h3>Nothing recorded yet</h3><p>Admin actions will appear here.</p></div></div>`}</section>`;
}

/* ---------- Team ---------- */
async function viewTeam() {
  const list = await rpc('admin_list_admins'); const me = list.find(a => a.user_id === A.ctx.user.id); A.role = me?.role || A.role; const owner = A.role === 'owner';
  return `${pageHead('team')}<div class="admin-grid-2 top"><section class="panel"><div class="panel-header"><div><h2>Admins</h2><p>${list.length} with access</p></div></div><div class="panel-body">
    ${list.map(a => `<div class="team-row">${avatar(null, a.email)}<div><b>${esc(a.email)}</b><small>Since ${fmtDate(a.created_at)}</small></div>${chip(a.role === 'owner' ? 'Owner' : 'Admin', 'chip-brand')}
      ${owner && a.role !== 'owner' && a.user_id !== A.ctx.user.id ? `<button class="icon-btn" data-act="admin-remove" data-id="${esc(a.user_id)}" data-email="${esc(a.email)}" aria-label="Remove ${esc(a.email)}">${icon('trash', 16)}</button>` : ''}</div>`).join('')}</div></section>
  <section class="panel"><div class="panel-header"><div><h2>Add an admin</h2><p>They must already have a BillWise account.</p></div></div>${owner
    ? `<form class="panel-body a-form" id="admin-form"><div class="field"><label for="admin-email">Email address</label><input id="admin-email" type="email" required placeholder="teammate@example.com" autocomplete="off"></div><p class="a-hint">Admins can see user counts and manage accounts, announcements and settings. They can’t see anyone’s bills or payment details.</p><button class="btn btn-primary" type="submit">${icon('plus', 16)} Grant admin access</button></form>`
    : `<div class="panel-body"><p class="a-hint">${icon('lock', 15)} Only owners can add or remove admins.</p></div>`}</section></div>`;
}

/* ---------- Confirm dialog ---------- */
function askConfirm({ title, message, confirmLabel = 'Confirm', danger = false, requireText = null }) {
  return new Promise(resolve => {
    const dlg = document.createElement('dialog'); dlg.className = 'native-dialog a-confirm';
    dlg.innerHTML = `<form method="dialog" class="a-confirm-form"><span class="a-confirm-ico ${danger ? 'danger' : ''}">${icon(danger ? 'alert' : 'info', 22)}</span><h2>${esc(title)}</h2><p>${message}</p>
      ${requireText ? `<div class="field"><label for="confirm-text">Type <b>${esc(requireText)}</b> to confirm</label><input id="confirm-text" autocomplete="off" spellcheck="false"></div>` : ''}
      <div class="refresh-actions"><button class="btn btn-quiet" value="cancel">Cancel</button><button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" value="ok" id="confirm-ok" ${requireText ? 'disabled' : ''}>${esc(confirmLabel)}</button></div></form>`;
    if (requireText) dlg.addEventListener('input', e => { if (e.target.id === 'confirm-text') $('#confirm-ok', dlg).disabled = e.target.value.trim().toLowerCase() !== requireText.toLowerCase(); });
    dlg.addEventListener('close', () => { resolve(dlg.returnValue === 'ok'); dlg.remove(); });
    document.body.append(dlg); dlg.showModal();
  });
}

/* ---------- Events ---------- */
async function busy(btn, fn) {
  if (btn) { btn.disabled = true; btn.classList.add('is-loading'); }
  try { return await fn(); } catch (err) { toast(friendlyError(err), 'error'); return null; }
  finally { if (btn) { btn.disabled = false; btn.classList.remove('is-loading'); } }
}

async function onClick(e) {
  if (e.target.closest('.admin-sidebar .brand')) { e.preventDefault(); return go('overview'); }
  const nav = e.target.closest('[data-aview]'); if (nav) return go(nav.dataset.aview);
  const jump = e.target.closest('[data-aview-go]'); if (jump) return go(jump.dataset.aviewGo);
  if (e.target.id === 'a-drawer-scrim') return closeDrawer();
  const el = e.target.closest('[data-act]'); if (!el) return;
  const act = el.dataset.act, id = el.dataset.id;
  switch (act) {
    case 'open-nav': $('#admin-sidebar').classList.add('open'); $('.admin-scrim').classList.add('show'); break;
    case 'close-nav': $('#admin-sidebar').classList.remove('open'); $('.admin-scrim').classList.remove('show'); break;
    case 'refresh': render(); break;
    case 'workspace': A.ctx.onOpenWorkspace(); break;
    case 'signout': A.ctx.onSignOut(); break;
    case 'drawer-close': closeDrawer(); break;
    case 'chart-tab': A.chartKey = el.dataset.key; $$('.seg button', content()).forEach(b => { const on = b.dataset.key === A.chartKey; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); }); $('#chart-slot').innerHTML = areaChart(A.series, A.chartKey); wireChart(A.series, A.chartKey); break;
    case 'user-open': openDrawer(id); break;
    case 'users-prev': A.users.page = Math.max(0, A.users.page - 1); loadUsers(); break;
    case 'users-next': A.users.page += 1; loadUsers(); break;
    case 'audit-prev': A.audit.page = Math.max(0, A.audit.page - 1); render(); break;
    case 'audit-next': A.audit.page += 1; render(); break;
    case 'copy-id': try { await navigator.clipboard.writeText(id); toast('User ID copied.', 'success'); } catch { toast('Could not copy. Select it manually.', 'error'); } break;
    case 'run-worker': await busy(el, async () => { const r = await invokeFunction('admin-actions', { action: 'run_reminders' }); const s = r.stats || {}; toast(`Worker finished: ${s.sent ?? 0} sent, ${s.failed ?? 0} failed, ${s.scheduled ?? 0} newly scheduled.`, 'success'); render(); }); break;
    case 'user-suspend': if (await askConfirm({ title: 'Suspend this account?', message: `<b>${esc(el.dataset.email)}</b> will be signed out within the hour and unable to sign back in. Their data is kept.`, confirmLabel: 'Suspend', danger: true })) await busy(el, async () => { await invokeFunction('admin-actions', { action: 'ban_user', user_id: id }); toast('Account suspended.', 'success'); openDrawer(id); loadUsers(); }); break;
    case 'user-unsuspend': await busy(el, async () => { await invokeFunction('admin-actions', { action: 'unban_user', user_id: id }); toast('Account reactivated.', 'success'); openDrawer(id); loadUsers(); }); break;
    case 'user-delete': if (await askConfirm({ title: 'Delete this account permanently?', message: `This erases <b>${esc(el.dataset.email)}</b> and all of their bills, payments and reminders. It cannot be undone.`, confirmLabel: 'Delete forever', danger: true, requireText: el.dataset.email })) await busy(el, async () => { await invokeFunction('admin-actions', { action: 'delete_user', user_id: id, confirm_email: el.dataset.email }); toast('Account deleted.', 'success'); closeDrawer(); loadUsers(); }); break;
    case 'ann-delete': if (await askConfirm({ title: 'Delete this announcement?', message: 'Users will stop seeing it immediately.', confirmLabel: 'Delete', danger: true })) await busy(el, async () => { await rpc('admin_delete_announcement', { p_id: id }); toast('Announcement deleted.', 'success'); render(); }); break;
    case 'admin-remove': if (await askConfirm({ title: 'Remove admin access?', message: `<b>${esc(el.dataset.email)}</b> will no longer be able to open this console.`, confirmLabel: 'Remove', danger: true })) await busy(el, async () => { await rpc('admin_revoke_admin', { p_user_id: id }); toast('Admin access removed.', 'success'); render(); }); break;
    default: break;
  }
}

function onInput(e) {
  if (e.target.id === 'user-search') { clearTimeout(searchTimer); searchTimer = setTimeout(() => { A.users.q = e.target.value.trim(); A.users.page = 0; loadUsers(); }, 300); }
  if (e.target.id === 'cast-title') $('#cast-title-n').textContent = `${e.target.value.length}/80`;
  if (e.target.id === 'cast-body') $('#cast-body-n').textContent = `${e.target.value.length}/240`;
  if (e.target.dataset?.act === 'ann-toggle') busy(null, async () => { await rpc('admin_set_announcement_active', { p_id: e.target.dataset.id, p_active: e.target.checked }); toast(e.target.checked ? 'Announcement is live.' : 'Announcement turned off.', 'success'); render(); });
}

async function onSubmit(e) {
  e.preventDefault(); const form = e.target, btn = $('[type=submit]', form);
  if (form.id === 'ann-form') await busy(btn, async () => {
    const ends = $('#ann-ends').value; await rpc('admin_save_announcement', { p_title: $('#ann-title').value, p_body: $('#ann-body').value, p_level: $('#ann-level').value, p_ends_at: ends ? new Date(`${ends}T23:59:59`).toISOString() : null });
    toast('Announcement published. Users see it now.', 'success'); render();
  });
  if (form.id === 'cast-form') {
    const title = $('#cast-title').value.trim(), body = $('#cast-body').value.trim(), url = $('#cast-url').value.trim();
    if (!(await askConfirm({ title: 'Send to every device?', message: `This sends a real push notification to <b>all subscribed devices</b> right now.<br><br><b>${esc(title)}</b><br>${esc(body)}`, confirmLabel: 'Send now' }))) return;
    await busy(btn, async () => { const r = await invokeFunction('admin-actions', { action: 'send_broadcast', title, body, url: url || undefined }); toast(`Delivered to ${r.sent} device${r.sent === 1 ? '' : 's'}${r.failed ? ` (${r.failed} failed)` : ''}.`, 'success'); render(); });
  }
  if (form.id === 'maint-form') {
    const enabled = $('#maint-enabled').checked;
    if (enabled && !(await askConfirm({ title: 'Turn on maintenance mode?', message: 'Every user becomes read-only and sees your message. You can keep working as an admin.', confirmLabel: 'Turn on', danger: true }))) return;
    await busy(btn, async () => { await rpc('admin_set_setting', { p_key: 'maintenance', p_value: { enabled, message: $('#maint-message').value.trim() } }); toast(enabled ? 'Maintenance mode is ON.' : 'Maintenance mode is off.', 'success'); render(); });
  }
  if (form.id === 'minver-form') await busy(btn, async () => { await rpc('admin_set_setting', { p_key: 'min_version', p_value: { version: $('#minver').value.trim() } }); toast('Minimum version saved.', 'success'); render(); });
  if (form.id === 'admin-form') await busy(btn, async () => { await rpc('admin_grant_admin', { p_email: $('#admin-email').value }); toast('Admin access granted.', 'success'); render(); });
}
