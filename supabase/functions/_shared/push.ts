import webpush from 'npm:web-push@3.6.7';

let configured = false;
export const pushConfigured = () => Boolean(Deno.env.get('VAPID_PUBLIC_KEY') && Deno.env.get('VAPID_PRIVATE_KEY'));

function configure() {
  if (configured) return;
  webpush.setVapidDetails(
    Deno.env.get('VAPID_SUBJECT') || 'mailto:admin@example.com',
    Deno.env.get('VAPID_PUBLIC_KEY'), Deno.env.get('VAPID_PRIVATE_KEY'));
  configured = true;
}

// Sends one payload to every subscription row. Dead endpoints (404/410) are revoked automatically.
export async function sendToSubscriptions(db, subs, payload) {
  configure();
  const { urgency = 'normal', ...data } = payload;
  const body = JSON.stringify(data);
  let sent = 0, failed = 0, revoked = 0;
  await Promise.all(subs.map(async row => {
    try {
      await webpush.sendNotification(row.subscription_json, body, { TTL: 86400, urgency });
      sent++;
      await db.from('push_subscriptions').update({ last_success_at: new Date().toISOString(), failure_count: 0, last_error: null }).eq('id', row.id);
    } catch (err) {
      failed++;
      const code = err?.statusCode;
      if (code === 404 || code === 410) {
        revoked++;
        await db.from('push_subscriptions').update({ revoked_at: new Date().toISOString(), last_error: `Endpoint gone (${code})` }).eq('id', row.id);
      } else {
        await db.from('push_subscriptions').update({ failure_count: (row.failure_count || 0) + 1, last_error: String(code || err?.message || 'error').slice(0, 200) }).eq('id', row.id);
      }
    }
  }));
  return { sent, failed, revoked };
}
