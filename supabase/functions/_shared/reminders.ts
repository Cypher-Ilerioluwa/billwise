import { buildMessage, retryPlan } from './message.ts';
import { pushConfigured, sendToSubscriptions } from './push.ts';

const nowIso = () => new Date().toISOString();
const setStatus = (db, id, patch) => db.from('reminders').update(patch).eq('id', id);

async function handleJob(db, job, stats) {
  const { data: occ, error } = await db.from('bill_occurrences')
    .select('id, local_due_date, expected_minor, currency_code, status, bills(title, timezone, status)')
    .eq('id', job.occurrence_id).eq('user_id', job.user_id).maybeSingle();
  if (error) throw error;
  // Paid, void, deleted or archived since scheduling: nothing to tell the user.
  if (!occ || ['paid', 'void'].includes(occ.status) || occ.bills?.status !== 'active') {
    await setStatus(db, job.id, { status: 'cancelled' }); stats.skipped++; return;
  }
  const sentPatch = { status: 'sent', sent_at: nowIso(), attempt_count: job.attempt_count + 1, safe_error: null };
  const localeOf = async () => (await db.from('profiles').select('locale').eq('user_id', job.user_id).maybeSingle()).data?.locale || 'en';

  if (job.channel === 'in_app') {
    // Delivered live: the row flips to 'sent' and Supabase Realtime pushes it to every open BillWise session.
    await setStatus(db, job.id, sentPatch); stats.sent++; return;
  }
  if (job.channel === 'push') {
    const { data: subs, error: subErr } = await db.from('push_subscriptions')
      .select('id, subscription_json, failure_count').eq('user_id', job.user_id).is('revoked_at', null);
    if (subErr) throw subErr;
    if (!subs?.length) { await setStatus(db, job.id, { status: 'cancelled', safe_error: 'No subscribed devices' }); stats.skipped++; return; }
    if (!pushConfigured()) throw new Error('Push is not configured (missing VAPID keys).');
    const msg = buildMessage(job.kind, occ, new Date(), await localeOf());
    const res = await sendToSubscriptions(db, subs, {
      title: msg.title, body: msg.body, urgency: msg.urgency,
      tag: `billwise-${job.occurrence_id}-${job.kind}`, url: './?view=reminders', kind: job.kind, occurrenceId: job.occurrence_id,
    });
    stats.push_sent += res.sent; stats.push_failed += res.failed;
    if (res.sent > 0) { await setStatus(db, job.id, sentPatch); stats.sent++; return; }
    if (res.revoked === subs.length) { await setStatus(db, job.id, { status: 'cancelled', safe_error: 'All devices unsubscribed' }); stats.skipped++; return; }
    throw new Error('Push delivery failed on every device.');
  }
  if (job.channel === 'email') {
    const resendKey = Deno.env.get('RESEND_API_KEY'), from = Deno.env.get('REMINDER_FROM_EMAIL');
    const { data: userResult } = await db.auth.admin.getUserById(job.user_id);
    const email = userResult?.user?.email;
    if (!resendKey || !from || !email) {
      await setStatus(db, job.id, { status: 'failed', attempt_count: job.attempt_count + 1, safe_error: 'Email provider or recipient is not configured' });
      stats.failed++; return;
    }
    const msg = buildMessage(job.kind, occ, new Date(), await localeOf());
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST', headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [email], subject: `BillWise reminder: ${msg.title}`, text: `${msg.title}\n${msg.body}\n\nSign in to BillWise to review your bill.` }),
    });
    if (!response.ok) throw new Error(`Email provider returned ${response.status}`);
    await setStatus(db, job.id, sentPatch); stats.sent++; return;
  }
  await setStatus(db, job.id, { status: 'failed', attempt_count: job.attempt_count + 1, safe_error: 'Unknown reminder channel' });
  stats.failed++;
}

export async function processReminders(db, limit = 100) {
  const stats = { occurrences_ok: false, scheduled: 0, claimed: 0, sent: 0, retried: 0, failed: 0, skipped: 0, push_sent: 0, push_failed: 0 };
  const gen = await db.rpc('generate_bill_occurrences', { p_horizon_days: 120 });
  stats.occurrences_ok = !gen.error;
  if (gen.error) console.error('generate_bill_occurrences failed', gen.error.message);
  const sch = await db.rpc('schedule_pending_reminders', { p_horizon_days: 35 });
  if (sch.error) console.error('schedule_pending_reminders failed', sch.error.message); else stats.scheduled = sch.data || 0;

  const { data: jobs, error } = await db.rpc('claim_due_reminders', { p_limit: limit });
  if (error) throw error;
  stats.claimed = jobs.length;
  for (const job of jobs) {
    try { await handleJob(db, job, stats); }
    catch (err) {
      const plan = retryPlan(job.attempt_count);
      await setStatus(db, job.id, { status: plan.status, attempt_count: plan.attempts, next_attempt_at: plan.next, safe_error: String(err?.message || err).slice(0, 200) });
      if (plan.status === 'failed') stats.failed++; else stats.retried++;
    }
  }
  await db.from('app_settings').upsert({ key: 'last_worker_run', value: { ...stats, at: nowIso(), push_configured: pushConfigured() }, updated_at: nowIso() }, { onConflict: 'key' });
  return stats;
}
