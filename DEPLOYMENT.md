# BillWise deployment guide

Follow steps 1 to 8 in order the first time. After that, shipping an update is just step 6.

> Steps 1, 2, 4 and 5 touch your Supabase project, so they have to be done by you. They were written and reviewed
> carefully but **could not be executed in the environment where this code was produced** (no Postgres or Deno there).
> Step 7 is a short test that proves each piece works on your real project.

## 1. Apply the database migrations
Supabase dashboard > SQL editor, run these **in order** (or `supabase db push`):
1. `supabase/migrations/0001_billwise_core.sql` (skip if already applied)
2. `supabase/migrations/0002_reliability_push_admin.sql`

`0002` is safe on a live project. It: repairs accounts with unusable time zones (the cause of bills failing to save for
some users), back-fills missing profile rows, adds the push/reminder worker functions, and creates the admin backend.

## 2. Make your account the admin
1. Sign up in BillWise with the email you want to be the owner (confirm the email if confirmation is enabled).
2. Open `supabase/seed_first_admin.sql`, put your email in, run it in the SQL editor.
3. Sign out and back in. **You now land in the admin console instead of the personal workspace.**
   (The admin sidebar has "My workspace" if you also want to use BillWise for your own bills.)

Add teammates later from **Admin > Team** (owners only). Admin access is stored only in `public.admins` and re-checked
by the database on every request. Hiding the UI is never the security boundary.

## 3. Create Web Push keys
```
npm run vapid
```
It prints two things:
- the **public** key: paste it into `js/config.js` as `VAPID_PUBLIC_KEY` (safe to expose);
- a `supabase secrets set ...` command containing the **private** key. Keep it secret, never commit it.

Leave `VAPID_PUBLIC_KEY` empty to run without push. In-app notifications and the open-app alerts still work.

## 4. Deploy the Edge Functions
Install the [Supabase CLI](https://supabase.com/docs/guides/cli), `supabase login`, `supabase link --project-ref YOUR-REF`, then:
```
supabase secrets set CRON_SECRET='a-long-random-string'
supabase secrets set VAPID_PUBLIC_KEY='...' VAPID_PRIVATE_KEY='...' VAPID_SUBJECT='mailto:you@example.com'
# optional, for email reminders:
supabase secrets set RESEND_API_KEY='...' REMINDER_FROM_EMAIL='BillWise <reminders@yourdomain.com>'

supabase functions deploy process-reminders --no-verify-jwt
supabase functions deploy send-test-push   --no-verify-jwt
supabase functions deploy admin-actions    --no-verify-jwt
```
`--no-verify-jwt` is intentional: each function verifies the caller itself (cron secret, signed-in user, or
`public.is_admin()`), which also works with Supabase's newer publishable keys.

## 5. Schedule the reminder worker
Without this, reminders for recurring bills, push to closed apps and the overdue nudges do not go out.
Enable the `pg_cron` and `pg_net` extensions (Database > Extensions), then follow `supabase/schedule_reminder_worker.sql`.
Check it with `select * from cron.job_run_details order by start_time desc limit 5;`.
Admin > Overview shows "Reminder worker: Healthy" once it has run.

## 6. Hosting and releasing updates
Deploy the project root to any HTTPS static host (Netlify, Cloudflare Pages, Vercel, GitHub Pages).
To ship a new version:
```
npm run release -- 0.3.0     # bumps js/version.js, version.json, service-worker.js (+ precache list), package.json
```
Deploy the folder. Devices detect the new `version.json` within minutes (or immediately via **Settings > App > Check
for updates**) and show an **Update now** banner. Users can also force a fresh copy with **Clear cache & reload**.
To make an update mandatory, set **Admin > Controls > Minimum app version**; older builds then see an "Update required" screen.
Always run `npm run release` before deploying CSS/JS changes, otherwise installed apps may keep serving cached files while offline.

## 7. Verify on your real project (10 minutes)
- [ ] Sign in with the admin account: you see the **Admin console**; a normal account never does.
- [ ] Admin > Overview loads (no red error card). If it says the admin functions are missing, step 1 was not completed.
- [ ] Admin > Reminders > **Run worker now**: succeeds, and the Overview worker card shows a recent run.
- [ ] On a normal account: Reminders > **Turn on notifications** > allow > **Send a test**: a notification arrives.
- [ ] Close the app, then Admin > Announcements > **Send to all devices**: the notification still arrives.
- [ ] Create a bill on an account that previously failed: it saves.
- [ ] Chrome/Edge/Android: the **Install BillWise** pop-up appears in a browser tab; Settings > App shows the Install button.
- [ ] iPhone/iPad: pop-up shows Add-to-Home-Screen steps; notifications only work after installing (an Apple rule).
- [ ] Turn on **Maintenance mode** with a second account open: it becomes read-only and shows your message; turn it off.
- [ ] Settings > App > **Clear cache & reload** reloads and keeps you signed in.

## 8. Troubleshooting
| Symptom | Cause / fix |
|---|---|
| You still land in the personal workspace | Step 2 not run, or run for a different email. Re-run the seed, then sign out and in. |
| Admin pages show "admin database functions are missing" | Migration `0002` not applied (step 1). |
| "Push is not set up on the server yet" | `VAPID_*` secrets missing, or `send-test-push` not deployed (steps 3 and 4). |
| Test says "No device is subscribed" | Click **Turn on notifications** on that device first. |
| Notifications work only while the app is open | `VAPID_PUBLIC_KEY` empty in `js/config.js`, or the worker is not scheduled (step 5). |
| iPhone: notifications unavailable | Add BillWise to the Home Screen first; Apple only enables push for installed web apps. |
| Worker card says "Needs attention" | No run in 20 minutes: check `cron.job_run_details` and that `CRON_SECRET` matches. |
| Email reminders show "Email provider ... not configured" | Set `RESEND_API_KEY` and `REMINDER_FROM_EMAIL` (step 4). |
| Suspended user still active for a while | Their current access token lasts up to an hour; sign-in and refresh are blocked immediately. |

## Production checklist (carried over)
- [ ] Separate development and production Supabase projects.
- [ ] No service-role key or provider secret in frontend files or build output.
- [ ] Supabase Auth: email/password, verification email, password recovery, Site URL and redirect allow-list configured.
- [ ] Test account A and account B: neither can read or change the other's records via direct API calls.
- [ ] Bill create/edit/archive and the payment RPC: partial/full totals and idempotency verified.
- [ ] Recurrence rules tested (month-end, leap year, time zones, DST).
- [ ] Paid, paused and archived bills no longer generate reminders.
- [ ] Privacy policy, terms, data retention and export in place. Account deletion by an admin uses the `admin-actions` function, which clears data in the right order first.
- [ ] Backups verified and a restore drill performed.
- [ ] `manifest.webmanifest` and the root-scoped `service-worker.js` load over HTTPS; the shell loads offline after a first visit.
- [ ] Tested at 320 px and desktop widths; keyboard focus, labels, contrast and reduced motion checked.
- [ ] Monitoring, incident response, support process and rollback plan in place.

**Not implemented yet:** quiet hours (the preference is stored but the worker does not enforce it) and a hosted email provider (Resend is supported, nothing else).
