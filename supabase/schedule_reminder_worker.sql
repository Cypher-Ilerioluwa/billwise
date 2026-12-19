-- Runs the reminder/push worker every 5 minutes. Not a migration: it contains your project reference and secret.
-- Prerequisites: Dashboard > Database > Extensions: enable `pg_cron` and `pg_net`; deploy the process-reminders function;
-- set the CRON_SECRET function secret (same value as below).

-- 1) Store the secret once (Supabase Vault keeps it out of plain SQL and cron.job).
select vault.create_secret('PASTE-THE-SAME-CRON_SECRET-HERE', 'billwise_cron_secret');

-- 2) Schedule it. Replace YOUR-PROJECT-REF.
select cron.schedule(
  'billwise-process-reminders',
  '*/5 * * * *',
  $$
  select net.http_post(
    url     := 'https://YOUR-PROJECT-REF.supabase.co/functions/v1/process-reminders',
    headers := jsonb_build_object(
                 'Content-Type', 'application/json',
                 'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'billwise_cron_secret')),
    body    := '{}'::jsonb);
  $$);

-- Check it is running:   select * from cron.job_run_details order by start_time desc limit 5;
-- Stop it:               select cron.unschedule('billwise-process-reminders');
