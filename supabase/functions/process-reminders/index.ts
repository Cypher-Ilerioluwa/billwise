// Scheduled worker. Deploy with:  supabase functions deploy process-reminders --no-verify-jwt
// Secrets: CRON_SECRET, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT (see DEPLOYMENT.md).
import { json, preflight, serviceClient, errorResponse, HttpError } from '../_shared/http.ts';
import { processReminders } from '../_shared/reminders.ts';

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return preflight();
  try {
    const secret = Deno.env.get('CRON_SECRET');
    const provided = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    if (!secret || provided !== secret) throw new HttpError(401, 'Unauthorized');
    const stats = await processReminders(serviceClient());
    return json({ ok: true, ...stats });
  } catch (err) { return errorResponse(err); }
});
