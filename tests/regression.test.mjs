import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createECDH } from 'node:crypto';
import { validateBill } from '../js/validation.js';
import { safeLocale, safeTimeZone, timeZoneList, formatDate, monthLabel, toMinorUnits } from '../js/utils.js';

// The bill form builds `amount_minor`. An older validator checked `expected_minor`, which made every save fail
// while a unit test using the wrong key stayed green. These tests use the exact payload shape the form sends.
const formPayload = (over = {}) => ({
  title: 'Water bill', payee: 'Water Corp', category: 'Utilities', notes: null, amount_minor: toMinorUnits('8500', 'NGN'),
  currency_code: 'NGN', due_date: '2026-10-20', due_time: '09:00', timezone: 'Africa/Lagos', recurrence: 'monthly', reminder_days: 3, status: 'active', ...over,
});

test('the exact payload the bill form sends passes validation', () => {
  const r = validateBill(formPayload());
  assert.equal(r.valid, true, JSON.stringify(r.errors));
});
test('zero, negative, fractional and unsafe amounts are still rejected', () => {
  for (const bad of [0, -5, 10.5, 2 ** 60, undefined]) assert.equal(validateBill(formPayload({ amount_minor: bad })).valid, false, String(bad));
  assert.equal(Object.keys(validateBill(formPayload({ amount_minor: 0 })).errors)[0], 'amount_minor');
});

test('time zones the database cannot parse are replaced by UTC, valid ones are kept', () => {
  for (const bad of ['Etc/Unknown', 'Lagos', 'WAT', '', '   ', null, undefined, 'Not/AZone']) assert.equal(safeTimeZone(bad), 'UTC', String(bad));
  assert.equal(safeTimeZone('Africa/Lagos'), 'Africa/Lagos');
  assert.equal(safeTimeZone('America/New_York'), 'America/New_York');
});
test('the time zone picker always offers UTC first and never injects junk', () => {
  const list = timeZoneList('Lagos');
  assert.equal(list[0], 'UTC'); assert.ok(list.includes('Africa/Lagos')); assert.ok(!list.includes('Lagos'));
});
test('malformed locales never crash date rendering', () => {
  for (const bad of ['en_NG', '', 'en-', 'Nigeria', null, 'xx-YY']) {
    assert.doesNotThrow(() => formatDate('2026-10-19', bad), String(bad));
    assert.doesNotThrow(() => monthLabel(new Date(2026, 9, 1), bad), String(bad));
  }
  assert.equal(safeLocale('en_NG'), 'en-NG'); assert.equal(safeLocale('Nigeria'), 'en');
});

test('version comparison orders releases numerically, not alphabetically', async () => {
  globalThis.window = { addEventListener() {}, matchMedia: () => ({ matches: false }) };   // pwa.js registers listeners at import
  const { cmpVersion } = await import('../js/pwa.js');
  assert.equal(cmpVersion('0.10.0', '0.9.0'), 1); assert.equal(cmpVersion('1.0.0', '1.0.0'), 0);
  assert.equal(cmpVersion('0.2.0', '0.10.0'), -1); assert.equal(cmpVersion('2', '1.9.9'), 1); assert.equal(cmpVersion('', '0.1.0'), -1);
});

test('generated VAPID keys are a valid, matching P-256 pair', () => {
  const out = execFileSync('node', ['scripts/generate-vapid-keys.mjs'], { cwd: new URL('..', import.meta.url).pathname, encoding: 'utf8' });
  const pub = Buffer.from(/VAPID_PUBLIC_KEY = '([^']+)'/.exec(out)[1], 'base64url');
  const priv = Buffer.from(/VAPID_PRIVATE_KEY='([^']+)'/.exec(out)[1], 'base64url');
  assert.equal(pub.length, 65); assert.equal(pub[0], 4); assert.equal(priv.length, 32);
  const ecdh = createECDH('prime256v1'); ecdh.setPrivateKey(priv);
  assert.ok(ecdh.getPublicKey().equals(pub), 'public key must derive from the private key');
});

test('reminder message and retry logic (Edge Function helpers)', async t => {
  let m; try { m = await import('../supabase/functions/_shared/message.ts'); } catch { return t.skip('this Node version cannot import .ts directly'); }
  const now = new Date('2026-10-16T10:00:00Z');
  const occ = d => ({ local_due_date: d, expected_minor: 2500000, currency_code: 'NGN', bills: { title: 'Electricity', timezone: 'Africa/Lagos' } });
  assert.equal(m.buildMessage('upcoming', occ('2026-10-19'), now, 'en-NG').title, 'Electricity is due in 3 days');
  assert.equal(m.buildMessage('upcoming', occ('2026-10-17'), now).title, 'Electricity is due tomorrow');
  assert.equal(m.buildMessage('upcoming', occ('2026-10-10'), now).title, 'Electricity is overdue');
  assert.match(m.buildMessage('upcoming', occ('2026-10-19'), now, 'en-NG').body, /₦25,000\.00/);
  assert.equal(m.formatMinor(5000, 'JPY', 'ja-JP').replace(/\D/g, ''), '5000');            // zero-decimal currency not divided by 100
  assert.equal(m.todayIn('Africa/Lagos', new Date('2026-10-16T23:30:00Z')), '2026-10-17');   // the user's zone decides "today"
  assert.equal(m.retryPlan(0, now).next, '2026-10-16T10:05:00.000Z');
  assert.equal(m.retryPlan(m.MAX_ATTEMPTS - 1, now).status, 'failed');
});
