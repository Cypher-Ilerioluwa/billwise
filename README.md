# BillWise — Vanilla JavaScript PWA

BillWise is a responsive bill calendar and payment tracker built with HTML, CSS, vanilla JavaScript ES modules, and Supabase. It records bills and payments; it does not initiate bank transfers.

## Current implementation status

**Implemented in this starter:** premium responsive public landing page and app shell; Supabase email/password auth integration; profile preferences; bill create/edit/archive; first occurrence creation; payment recording through a transactional RPC; dashboard, bill list, calendar, payment history, reports, reminder centre and settings; CSV/JSON export; manifest, service worker and static-asset offline fallback; initial database schema and RLS policies; reminder worker foundation.

**Requires Supabase/provider setup and end-to-end verification:** live registration and email verification, real persistence, recurring occurrence scheduler deployment, production reminder job claiming and delivery, web push encryption/VAPID, account deletion workflow, backup/restore, and cross-user RLS testing. Do not describe the project as production-ready until those checks pass.

## Requirements

Run the included business-logic tests with `npm test` and syntax checks with `npm run check`. These tests do not replace Supabase integration, browser/device, or security testing.


- A Supabase project.
- A local static server or HTTPS host. Service workers do not run from `file://`.
- Current browser with ES module support.
- Optional for email reminders: Resend account and verified sender domain.

## Run locally

1. Copy `js/config.example.js` to `js/config.js` (the placeholder `js/config.js` is already included) and set `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` from your Supabase project's browser-safe API settings.
2. In Supabase SQL Editor, run `supabase/migrations/0001_billwise_core.sql` against a fresh project. Review the SQL before applying it to an existing project.
3. In Supabase Auth settings, enable email/password authentication and configure the site URL plus allowed redirect URLs for your local and deployed origins. Configure email verification templates and sender delivery.
4. Serve this directory over HTTP, for example `python -m http.server 8080` from the project directory, and visit `http://localhost:8080`. For real PWA installation and push testing use HTTPS (localhost is accepted by most browsers for development).
5. Register a test account and verify the email before signing in. Check the browser console and Supabase logs for setup issues.

The browser only receives the Supabase project URL and publishable/anon key. **Never place the service-role key in client JavaScript.** RLS must remain enabled.

## Database notes

- `bills` represent a bill definition; `bill_occurrences` represent individual due cycles; `payments` preserve each payment transaction.
- Money is stored as integer minor units with ISO 4217 currency codes. Currency metadata/decimal precision should be maintained as the currency list expands; do not use floating-point values for persisted amounts.
- The bill trigger creates the first occurrence. `generate_bill_occurrences(p_horizon_days)` is an idempotent recurrence extension function; it is revoked from browser roles and should be called only by a trusted scheduled job. Review its recurrence edge cases before production use.
- `record_billwise_payment` uses `auth.uid()`, locks the occurrence, enforces matching currency and remaining balance, blocks duplicate idempotency keys, updates paid status, and cancels obsolete reminders in a transaction.
- Private tables have owner-based RLS policies. Test using at least two accounts with direct API attempts, not only UI navigation.

## Reminder deployment

The app deliberately does not pretend that a browser timer can fire when the app is closed. The edge function at `supabase/functions/process-reminders/index.ts` is a starter worker and requires review before production use.

1. Deploy the function with the Supabase CLI.
2. Configure server secrets `CRON_SECRET`, `RESEND_API_KEY`, and `REMINDER_FROM_EMAIL` for email delivery. `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are supplied as server-side function secrets by the Supabase environment; never expose them to the client.
3. Invoke it from Supabase Cron or a trusted external scheduler using `Authorization: Bearer <CRON_SECRET>`.
4. Before enabling concurrent production workers, add and test an atomic `FOR UPDATE SKIP LOCKED` claim RPC. The included worker explicitly flags that limitation. Configure retry limits, alerts and operational logs.
5. Web Push requires storing subscriptions and implementing VAPID subscription encryption/delivery. Until this is configured, the worker marks push jobs as failed rather than falsely reporting delivery.
6. Schedule recurrence extension independently and test end-of-month, leap-year, timezone and DST boundaries. A payment should cancel reminders for the paid occurrence.

## PWA and privacy

The service worker caches only the static app shell and same-origin static assets. It does not cache Supabase API/auth requests or private financial responses. A signed-in workspace requires network access for fresh records; this is not a full offline-sync implementation. On a shared device, sign out when finished.

## Deploy

1. Configure a separate Supabase project for production and apply reviewed migrations.
2. Set browser-safe values in `js/config.js` for the production origin. Never commit secrets.
3. Deploy the folder to an HTTPS static host (Netlify, Cloudflare Pages, Vercel static hosting, or equivalent). Publish the project root; keep `service-worker.js` at the site root so its scope covers the app.
4. Set the Supabase Auth Site URL and exact allowed redirect URLs to the production domain.
5. Test install prompt, refresh/update, offline shell, email verification, recovery, account isolation, billing/payment workflows, recurring schedules and reminders on Android, iOS/iPadOS Home Screen and desktop browsers where supported.
6. Configure backups, verify restore, monitor failed reminder jobs and auth errors, write a privacy policy/terms suitable for intended markets, and define support/incident/rollback procedures before launch.

## Known limitations to resolve before production

- The current UI supports a starter currency list; replace it with maintained ISO 4217 metadata before claiming broad worldwide currency coverage.
- The recurrence SQL function needs automated tests and review for monthly/quarterly/yearly date boundaries and changes to future schedules.
- Future edits currently update the bill definition; a production schedule-edit flow must explicitly define whether changes apply to future occurrences and preserve paid history.
- Reminder preference toggles are stored, but schedule creation/rescheduling must be wired to each user's selected channels and quiet hours.
- Push subscriptions, robust email retries, concurrency-safe reminder claiming, account deletion, privacy/terms, monitoring and restore drills remain deployment work.
- Browser test automation and Supabase-backed integration tests have not been run in this environment because no project credentials or deployed backend were provided.

## Theming & UI layer

- **Themes:** Light, Dark and System (follows the OS live). The choice is stored per device in `localStorage` (`billwise-theme`). `js/theme-init.js` runs synchronously in `<head>` so there is no flash of the wrong theme; `js/theme.js` handles switching (circular reveal via the View Transitions API, with a fade fallback) and the theme dropdown. Include `theme-init.js` in the `<head>` of any new page.
- **Tokens:** every colour lives in `css/variables.css` (`:root` = light, `:root[data-theme="dark"]` = dark). Use tokens like `var(--surface)`, `var(--ink)`, `var(--line)`; never hard-code hex values in components.
- **`css/premium.css`** (loaded last): buttons, motion, menus, toasts, dialogs, command palette, switches, skeletons. All motion respects `prefers-reduced-motion`.
- **`js/ui.js`:** command palette (Ctrl/⌘+K), `N` shortcut for a new bill, hide-amounts privacy mode (`.sensitive` class marks money values), count-up stats, button ripples.
- **`js/icons.js`:** shared inline SVG icon set. Use `<span data-icon="name">` + `hydrateIcons()`.
- **Releases:** run `npm run release -- X.Y.Z` before every deploy. It syncs the build number, `version.json` and the service worker precache so devices can detect and apply the update (see DEPLOYMENT.md, step 6).

## Admin console, notifications and PWA

- **Admin console** (`js/admin.js`, `css/admin.css`): shown instead of the workspace to accounts listed in `public.admins`. Overview and charts, user management, announcements and push broadcasts, reminder health, maintenance mode and minimum-version controls, audit log, team. All data comes through `SECURITY DEFINER` RPCs and the `admin-actions` Edge Function, which re-check admin status on the server.
- **Notifications** (`js/notifications.js`, `service-worker.js`): Web Push for closed apps, Supabase Realtime for live delivery, and a local scheduler as a fallback while the app is open. `supabase/functions/` contains the worker, test-push and admin functions.
- **Install and updates** (`js/pwa.js`): browser-only install pop-up (never shown inside the installed app), install button in Settings, update banner, and a cache-clearing refresh.
- **Setup:** see `DEPLOYMENT.md` for the full numbered guide.
