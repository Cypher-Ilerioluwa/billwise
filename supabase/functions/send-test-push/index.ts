// Sends a real Web Push to the signed-in user's own devices.
// Deploy with:  supabase functions deploy send-test-push --no-verify-jwt   (the user's JWT is verified inside)
import { json, preflight, requireUser, errorResponse } from '../_shared/http.ts';
import { pushConfigured, sendToSubscriptions } from '../_shared/push.ts';

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return preflight();
  try {
    const { user, db } = await requireUser(req);
    if (!pushConfigured()) return json({ ok: false, code: 'push_not_configured', message: 'Push is not set up on the server yet (VAPID keys missing).' });
    const { data: subs, error } = await db.from('push_subscriptions').select('id, subscription_json, failure_count').eq('user_id', user.id).is('revoked_at', null);
    if (error) throw error;
    if (!subs?.length) return json({ ok: false, code: 'no_devices', message: 'No device is subscribed yet. Turn on notifications first.' });
    const res = await sendToSubscriptions(db, subs, {
      title: 'BillWise notifications are on', body: 'This is a test. Bill reminders will arrive like this.',
      tag: 'billwise-test', url: './?view=reminders', kind: 'test', urgency: 'high',
    });
    return json({ ok: res.sent > 0, ...res, message: res.sent > 0 ? 'Test notification sent.' : 'The push service rejected the notification.' });
  } catch (err) { return errorResponse(err); }
});
