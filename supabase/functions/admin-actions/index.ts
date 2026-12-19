// Privileged admin operations that need the service role. Admin status is verified in the database on every call.
// Deploy with:  supabase functions deploy admin-actions --no-verify-jwt
import { json, preflight, requireAdmin, errorResponse, HttpError } from '../_shared/http.ts';
import { processReminders } from '../_shared/reminders.ts';
import { pushConfigured, sendToSubscriptions } from '../_shared/push.ts';

const BAN_FOREVER = '876000h'; // ~100 years; Supabase Auth stores this as banned_until
const clean = (v, max) => String(v ?? '').trim().slice(0, max);

async function audit(db, admin, action, targetType, targetId, metadata = {}) {
  await db.from('admin_audit_log').insert({ admin_id: admin.id, admin_email: admin.email, action, target_type: targetType, target_id: targetId, metadata });
}

// Target must exist and must not be the caller or another admin.
async function loadTarget(db, admin, userId) {
  if (!/^[0-9a-f-]{36}$/i.test(userId || '')) throw new HttpError(400, 'Invalid user.');
  if (userId === admin.id) throw new HttpError(400, 'You cannot do this to your own account.');
  const { data: adminRow } = await db.from('admins').select('user_id').eq('user_id', userId).maybeSingle();
  if (adminRow) throw new HttpError(400, 'Remove admin access first (Team page) before doing this to an admin.');
  const { data, error } = await db.auth.admin.getUserById(userId);
  if (error || !data?.user) throw new HttpError(404, 'User not found.');
  return data.user;
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return preflight();
  try {
    const { user: admin, db } = await requireAdmin(req);
    const body = await req.json().catch(() => ({}));
    switch (body.action) {
      case 'ban_user': {
        const target = await loadTarget(db, admin, body.user_id);
        const { error } = await db.auth.admin.updateUserById(target.id, { ban_duration: BAN_FOREVER });
        if (error) throw error;
        await audit(db, admin, 'user.suspend', 'user', target.id, { email: target.email });
        return json({ ok: true });
      }
      case 'unban_user': {
        const target = await loadTarget(db, admin, body.user_id);
        const { error } = await db.auth.admin.updateUserById(target.id, { ban_duration: 'none' });
        if (error) throw error;
        await audit(db, admin, 'user.reactivate', 'user', target.id, { email: target.email });
        return json({ ok: true });
      }
      case 'delete_user': {
        const target = await loadTarget(db, admin, body.user_id);
        if (clean(body.confirm_email, 320).toLowerCase() !== String(target.email || '').toLowerCase()) throw new HttpError(400, 'The email you typed does not match.');
        const purge = await db.rpc('admin_purge_user_data', { p_user_id: target.id });
        if (purge.error) throw purge.error;
        const { error } = await db.auth.admin.deleteUser(target.id);
        if (error) throw error;
        await audit(db, admin, 'user.delete', 'user', target.id, { email: target.email });
        return json({ ok: true });
      }
      case 'send_broadcast': {
        const title = clean(body.title, 80), text = clean(body.body, 240), url = clean(body.url, 200) || './';
        if (!title || !text) throw new HttpError(400, 'A title and message are required.');
        if (!/^(\.\/|\/|https:\/\/)/.test(url)) throw new HttpError(400, 'Link must be relative or https.');
        if (!pushConfigured()) throw new HttpError(400, 'Push is not configured on the server yet (VAPID keys missing).');
        let sent = 0, failed = 0, from = 0;
        for (;;) {
          const { data: subs, error } = await db.from('push_subscriptions').select('id, subscription_json, failure_count').is('revoked_at', null).order('created_at').range(from, from + 199);
          if (error) throw error;
          if (!subs?.length) break;
          const res = await sendToSubscriptions(db, subs, { title, body: text, url, tag: `billwise-broadcast-${Date.now()}`, kind: 'broadcast' });
          sent += res.sent; failed += res.failed;
          if (subs.length < 200) break;
          from += 200;
        }
        await db.from('admin_broadcasts').insert({ admin_id: admin.id, title, body: text, url, sent_count: sent, failed_count: failed });
        await audit(db, admin, 'broadcast.send', 'broadcast', null, { title, sent, failed });
        return json({ ok: true, sent, failed });
      }
      case 'run_reminders': {
        const stats = await processReminders(db);
        await audit(db, admin, 'worker.run', 'worker', null, stats);
        return json({ ok: true, stats });
      }
      default:
        throw new HttpError(400, 'Unknown action.');
    }
  } catch (err) { return errorResponse(err); }
});
