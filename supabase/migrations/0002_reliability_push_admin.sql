-- BillWise 0002: reliability fixes, real push notifications, admin dashboard backend.
-- Apply AFTER 0001_billwise_core.sql (Supabase SQL editor or `supabase db push`). Safe to read top-to-bottom.
--
-- Sections
--   A. Bill-creation fixes (invalid time zones, missing profile rows, long display names)
--   B. Reminder + Web Push worker support
--   C. Admin dashboard backend (admins, settings, announcements, audit log, RPCs)

-- =====================================================================================
-- A. BILL-CREATION FIXES
-- =====================================================================================
-- Root cause of "some accounts cannot create bills": the time zone is typed/stored as free text and flows into
-- `... at time zone new.timezone` inside the create_first_occurrence() trigger. Any value Postgres does not
-- recognise ("Lagos", "WAT", "Etc/Unknown", a browser alias, blank) raised an error and rolled back the INSERT.
-- The value is also remembered on the profile, so the same account failed every time.

create or replace function public.safe_timezone(p_tz text) returns text
language plpgsql stable as $$
declare tz text := nullif(btrim(coalesce(p_tz, '')), '');
begin
  if tz is null then return 'UTC'; end if;
  begin
    perform (now() at time zone tz);
    return tz;
  exception when others then
    return 'UTC';
  end;
end $$;

create or replace function public.normalize_timezone() returns trigger language plpgsql as $$
begin
  new.timezone := public.safe_timezone(new.timezone);
  return new;
end $$;

drop trigger if exists bills_normalize_tz on public.bills;
create trigger bills_normalize_tz before insert or update of timezone on public.bills
  for each row execute function public.normalize_timezone();
drop trigger if exists profiles_normalize_tz on public.profiles;
create trigger profiles_normalize_tz before insert or update of timezone on public.profiles
  for each row execute function public.normalize_timezone();

-- Repair existing rows.
update public.profiles set timezone = public.safe_timezone(timezone) where timezone is distinct from public.safe_timezone(timezone);
update public.bills    set timezone = public.safe_timezone(timezone) where timezone is distinct from public.safe_timezone(timezone);

-- Signup used to fail ("Database error saving new user") if a display name was longer than 80 characters.
create or replace function public.handle_new_user() returns trigger language plpgsql security definer set search_path = public, auth as $$
begin
  insert into public.profiles(user_id, display_name)
    values (new.id, left(nullif(btrim(coalesce(new.raw_user_meta_data->>'display_name', '')), ''), 80))
    on conflict (user_id) do nothing;
  insert into public.notification_preferences(user_id) values (new.id) on conflict (user_id) do nothing;
  return new;
end $$;

-- Back-fill rows for accounts created before the signup trigger existed.
insert into public.profiles(user_id) select u.id from auth.users u
  where not exists (select 1 from public.profiles p where p.user_id = u.id);
insert into public.notification_preferences(user_id) select u.id from auth.users u
  where not exists (select 1 from public.notification_preferences n where n.user_id = u.id);

-- =====================================================================================
-- B. REMINDERS + WEB PUSH
-- =====================================================================================
alter table public.push_subscriptions
  add column if not exists user_agent text,
  add column if not exists last_success_at timestamptz,
  add column if not exists failure_count integer not null default 0,
  add column if not exists last_error text;

alter table public.reminders
  add column if not exists kind text not null default 'upcoming' check (kind in ('upcoming', 'overdue'));

-- Creates upcoming + overdue reminders for every unpaid occurrence, one per channel the user enabled.
-- Idempotent through reminders.dedupe_key. Called by the process-reminders Edge Function (service role only).
create or replace function public.schedule_pending_reminders(p_horizon_days integer default 35) returns integer
language plpgsql security definer set search_path = public as $$
declare added integer := 0; n integer;
begin
  if p_horizon_days < 1 or p_horizon_days > 365 then raise exception 'Invalid horizon'; end if;

  -- Upcoming reminders (in the user's chosen lead time; if that moment has passed, send as soon as possible).
  insert into public.reminders(user_id, occurrence_id, channel, scheduled_at_utc, dedupe_key, kind)
  select o.user_id, o.id, c.channel,
         greatest(o.due_at_utc - make_interval(days => b.reminder_days::int), now()),
         c.channel || ':' || o.id::text || ':' || b.reminder_days::text,
         'upcoming'
  from public.bill_occurrences o
  join public.bills b on b.id = o.bill_id and b.status = 'active'
  left join public.notification_preferences np on np.user_id = o.user_id
  cross join lateral (values
    ('in_app', coalesce(np.in_app_enabled, true)),
    ('push',   coalesce(np.push_enabled, false) and exists (select 1 from public.push_subscriptions s where s.user_id = o.user_id and s.revoked_at is null)),
    ('email',  coalesce(np.email_enabled, false))
  ) as c(channel, enabled)
  where c.enabled
    and o.status in ('upcoming', 'due_soon', 'overdue', 'partially_paid')
    and o.due_at_utc > now()
    and o.due_at_utc <= now() + make_interval(days => p_horizon_days)
  on conflict (dedupe_key) do nothing;
  get diagnostics n = row_count; added := added + n;

  -- Overdue nudge one day after the due time (the worker re-checks the bill is still unpaid before sending).
  insert into public.reminders(user_id, occurrence_id, channel, scheduled_at_utc, dedupe_key, kind)
  select o.user_id, o.id, c.channel, o.due_at_utc + interval '1 day',
         'overdue:' || c.channel || ':' || o.id::text, 'overdue'
  from public.bill_occurrences o
  join public.bills b on b.id = o.bill_id and b.status = 'active'
  left join public.notification_preferences np on np.user_id = o.user_id
  cross join lateral (values
    ('in_app', coalesce(np.in_app_enabled, true)),
    ('push',   coalesce(np.push_enabled, false) and exists (select 1 from public.push_subscriptions s where s.user_id = o.user_id and s.revoked_at is null)),
    ('email',  coalesce(np.email_enabled, false))
  ) as c(channel, enabled)
  where c.enabled and coalesce(np.overdue_enabled, true)
    and o.status in ('upcoming', 'due_soon', 'overdue', 'partially_paid')
    and o.due_at_utc >= now() - interval '3 days'
    and o.due_at_utc <= now() + make_interval(days => p_horizon_days)
  on conflict (dedupe_key) do nothing;
  get diagnostics n = row_count; added := added + n;
  return added;
end $$;

-- Concurrency-safe job claiming (FOR UPDATE SKIP LOCKED). Stuck 'processing' rows are retried after 10 minutes.
create or replace function public.claim_due_reminders(p_limit integer default 50)
returns table(id uuid, user_id uuid, occurrence_id uuid, channel text, attempt_count integer, kind text)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
begin
  return query
  update public.reminders r set status = 'processing'
  where r.id in (
    select x.id from public.reminders x
    where (x.status in ('scheduled', 'retry_scheduled') and x.scheduled_at_utc <= now()
           and (x.next_attempt_at is null or x.next_attempt_at <= now()))
       or (x.status = 'processing' and x.updated_at < now() - interval '10 minutes')
    order by x.scheduled_at_utc
    limit greatest(1, least(coalesce(p_limit, 50), 200))
    for update skip locked)
  returning r.id, r.user_id, r.occurrence_id, r.channel, r.attempt_count, r.kind;
end $$;

revoke all on function public.schedule_pending_reminders(integer) from public, anon, authenticated;
revoke all on function public.claim_due_reminders(integer) from public, anon, authenticated;
grant execute on function public.schedule_pending_reminders(integer) to service_role;
grant execute on function public.claim_due_reminders(integer) to service_role;
grant execute on function public.generate_bill_occurrences(integer) to service_role;

-- =====================================================================================
-- C. ADMIN DASHBOARD BACKEND
-- Admin status lives ONLY in this table. The browser never decides who is an admin: every admin RPC re-checks it.
-- =====================================================================================
create table if not exists public.admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null default 'admin' check (role in ('owner', 'admin')),
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null
);
alter table public.admins enable row level security;
drop policy if exists admins_select_self on public.admins;
create policy admins_select_self on public.admins for select to authenticated using (user_id = auth.uid());
revoke all on public.admins from anon, authenticated;
grant select on public.admins to authenticated;

create or replace function public.is_admin() returns boolean
language sql security definer stable set search_path = public as $$
  select exists (select 1 from public.admins a where a.user_id = auth.uid());
$$;
revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;

-- Internal guard used by every admin RPC. Not callable by clients directly.
create or replace function public.require_admin(p_owner boolean default false) returns uuid
language plpgsql security definer stable set search_path = public as $$
declare uid uuid := auth.uid();
begin
  if uid is null or not exists (select 1 from public.admins a where a.user_id = uid and (not p_owner or a.role = 'owner')) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  return uid;
end $$;
revoke all on function public.require_admin(boolean) from public, anon, authenticated;

create table if not exists public.app_settings (
  key text primary key, value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(), updated_by uuid references auth.users(id) on delete set null
);
alter table public.app_settings enable row level security;
revoke all on public.app_settings from anon, authenticated;
insert into public.app_settings(key, value) values
  ('maintenance', '{"enabled": false, "message": "BillWise is getting a quick upgrade. We will be back shortly."}'),
  ('min_version', '{"version": ""}'),
  ('last_worker_run', '{}')
on conflict (key) do nothing;

create table if not exists public.announcements (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 1 and 120),
  body text not null check (char_length(body) between 1 and 600),
  level text not null default 'info' check (level in ('info', 'success', 'warning')),
  active boolean not null default true,
  starts_at timestamptz not null default now(), ends_at timestamptz,
  created_by uuid references auth.users(id) on delete set null, created_at timestamptz not null default now()
);
alter table public.announcements enable row level security;
drop policy if exists announcements_read_active on public.announcements;
create policy announcements_read_active on public.announcements for select to authenticated
  using (active and starts_at <= now() and (ends_at is null or ends_at > now()));
revoke all on public.announcements from anon, authenticated;
grant select on public.announcements to authenticated;

create table if not exists public.admin_audit_log (
  id uuid primary key default gen_random_uuid(),
  admin_id uuid references auth.users(id) on delete set null, admin_email text,
  action text not null, target_type text, target_id text,
  metadata jsonb not null default '{}'::jsonb, created_at timestamptz not null default now()
);
create index if not exists admin_audit_created_idx on public.admin_audit_log(created_at desc);
alter table public.admin_audit_log enable row level security;
revoke all on public.admin_audit_log from anon, authenticated;

create table if not exists public.admin_broadcasts (
  id uuid primary key default gen_random_uuid(),
  admin_id uuid references auth.users(id) on delete set null,
  title text not null, body text not null, url text,
  sent_count integer not null default 0, failed_count integer not null default 0,
  created_at timestamptz not null default now()
);
alter table public.admin_broadcasts enable row level security;
revoke all on public.admin_broadcasts from anon, authenticated;

-- Realtime: reminders (live notifications) and announcements (live banners). RLS still applies to subscribers.
do $$ begin
  begin alter publication supabase_realtime add table public.reminders;
  exception when duplicate_object then null; when undefined_object then null; end;
  begin alter publication supabase_realtime add table public.announcements;
  exception when duplicate_object then null; when undefined_object then null; end;
end $$;

create or replace function public.log_admin(p_action text, p_target_type text default null, p_target_id text default null, p_meta jsonb default '{}'::jsonb)
returns void language plpgsql security definer set search_path = public, auth as $$
begin
  insert into public.admin_audit_log(admin_id, admin_email, action, target_type, target_id, metadata)
  values (auth.uid(), (select u.email from auth.users u where u.id = auth.uid()), p_action, p_target_type, p_target_id, coalesce(p_meta, '{}'::jsonb));
end $$;
revoke all on function public.log_admin(text, text, text, jsonb) from public, anon, authenticated;

-- Public (pre-login) configuration: maintenance banner and minimum supported version. Nothing sensitive.
create or replace function public.get_public_config() returns jsonb
language sql security definer stable set search_path = public as $$
  select jsonb_build_object(
    'maintenance', coalesce((select value from public.app_settings where key = 'maintenance'), '{"enabled": false}'::jsonb),
    'min_version', coalesce((select value->>'version' from public.app_settings where key = 'min_version'), ''));
$$;
grant execute on function public.get_public_config() to anon, authenticated;

-- Server-side enforcement of maintenance mode: users become read-only, admins are unaffected.
create or replace function public.writes_allowed() returns boolean
language sql security definer stable set search_path = public as $$
  select coalesce(not ((select value->>'enabled' from public.app_settings where key = 'maintenance')::boolean), true) or public.is_admin();
$$;
grant execute on function public.writes_allowed() to authenticated;
drop policy if exists bills_writes_allowed_ins on public.bills;
create policy bills_writes_allowed_ins on public.bills as restrictive for insert to authenticated with check (public.writes_allowed());
drop policy if exists bills_writes_allowed_upd on public.bills;
create policy bills_writes_allowed_upd on public.bills as restrictive for update to authenticated using (public.writes_allowed()) with check (public.writes_allowed());

-- Same payment RPC as 0001 plus the maintenance check.
create or replace function public.record_billwise_payment(p_occurrence_id uuid, p_amount_minor bigint, p_currency_code text, p_paid_at date, p_method text, p_reference text, p_notes text, p_idempotency_key uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); o public.bill_occurrences%rowtype; already_paid bigint; payment_id uuid;
begin
  if uid is null then raise exception 'Authentication required'; end if;
  if not public.writes_allowed() then raise exception 'BillWise is in maintenance mode. Please try again shortly.'; end if;
  if p_amount_minor is null or p_amount_minor <= 0 then raise exception 'Payment amount must be positive'; end if;
  select * into o from public.bill_occurrences where id = p_occurrence_id and user_id = uid for update;
  if not found then raise exception 'Occurrence not found'; end if;
  if o.status = 'void' then raise exception 'Cannot pay a void occurrence'; end if;
  if p_currency_code <> o.currency_code then raise exception 'Payment currency must match bill currency'; end if;
  if exists (select 1 from public.payments where user_id = uid and idempotency_key = p_idempotency_key) then
    select id into payment_id from public.payments where user_id = uid and idempotency_key = p_idempotency_key; return payment_id;
  end if;
  select coalesce(sum(amount_minor), 0) into already_paid from public.payments where occurrence_id = o.id and user_id = uid;
  if already_paid + p_amount_minor > o.expected_minor then raise exception 'Payment exceeds outstanding balance'; end if;
  insert into public.payments(user_id, occurrence_id, amount_minor, currency_code, paid_at, method, reference, notes, idempotency_key)
  values (uid, o.id, p_amount_minor, o.currency_code, p_paid_at, left(p_method, 80), left(p_reference, 120), left(p_notes, 1000), p_idempotency_key) returning id into payment_id;
  if already_paid + p_amount_minor = o.expected_minor then
    update public.bill_occurrences set status = 'paid' where id = o.id;
    update public.reminders set status = 'cancelled' where occurrence_id = o.id and user_id = uid and status in ('scheduled', 'retry_scheduled');
  else update public.bill_occurrences set status = 'partially_paid' where id = o.id; end if;
  insert into public.audit_events(user_id, entity_type, entity_id, action, metadata)
  values (uid, 'payment', payment_id, 'payment.recorded', jsonb_build_object('occurrence_id', o.id, 'currency_code', o.currency_code));
  return payment_id;
end $$;
grant execute on function public.record_billwise_payment(uuid, bigint, text, date, text, text, text, uuid) to authenticated;

-- ---------- Admin RPCs (aggregate-first: admins see counts, never users' bill contents) ----------
create or replace function public.admin_overview() returns jsonb
language plpgsql security definer stable set search_path = public, auth as $$
declare r jsonb; s jsonb;
begin
  perform public.require_admin();
  with days as (select d::date as d from generate_series((current_date - 29)::timestamp, current_date::timestamp, interval '1 day') d),
  su as (select created_at::date as d, count(*) as c from auth.users where created_at >= current_date - 29 group by 1),
  bi as (select created_at::date as d, count(*) as c from public.bills where created_at >= current_date - 29 group by 1),
  pa as (select created_at::date as d, count(*) as c from public.payments where created_at >= current_date - 29 group by 1)
  select jsonb_agg(jsonb_build_object('day', days.d, 'signups', coalesce(su.c, 0), 'bills', coalesce(bi.c, 0), 'payments', coalesce(pa.c, 0)) order by days.d)
    into s
  from days left join su on su.d = days.d left join bi on bi.d = days.d left join pa on pa.d = days.d;

  select jsonb_build_object(
    'users_total', (select count(*) from auth.users),
    'users_7d', (select count(*) from auth.users where created_at > now() - interval '7 days'),
    'users_prev_7d', (select count(*) from auth.users where created_at > now() - interval '14 days' and created_at <= now() - interval '7 days'),
    'active_7d', (select count(*) from auth.users where last_sign_in_at > now() - interval '7 days'),
    'banned', (select count(*) from auth.users where banned_until is not null and banned_until > now()),
    'unconfirmed', (select count(*) from auth.users where email_confirmed_at is null),
    'bills_total', (select count(*) from public.bills where status <> 'archived'),
    'bills_30d', (select count(*) from public.bills where created_at > now() - interval '30 days'),
    'overdue', (select count(*) from public.bill_occurrences o where o.status in ('upcoming', 'due_soon', 'overdue', 'partially_paid') and o.due_at_utc < now()),
    'payments_30d', (select count(*) from public.payments where created_at > now() - interval '30 days'),
    'push_devices', (select count(*) from public.push_subscriptions where revoked_at is null),
    'push_users', (select count(distinct user_id) from public.push_subscriptions where revoked_at is null),
    'volume_30d', coalesce((select jsonb_agg(jsonb_build_object('currency', v.currency_code, 'minor', v.total, 'count', v.cnt) order by v.total desc)
                            from (select currency_code, sum(amount_minor) as total, count(*) as cnt from public.payments where created_at > now() - interval '30 days' group by 1) v), '[]'::jsonb),
    'reminders', coalesce((select jsonb_object_agg(x.status, x.cnt) from (select status::text as status, count(*) as cnt from public.reminders group by 1) x), '{}'::jsonb),
    'series', coalesce(s, '[]'::jsonb)
  ) into r;
  return r;
end $$;

create or replace function public.admin_list_users(p_search text default null, p_limit integer default 25, p_offset integer default 0) returns jsonb
language plpgsql security definer stable set search_path = public, auth as $$
declare q text := nullif(btrim(coalesce(p_search, '')), ''); total bigint; result jsonb;
        v_lim integer := least(greatest(coalesce(p_limit, 25), 1), 100); v_off integer := greatest(coalesce(p_offset, 0), 0);
begin
  perform public.require_admin();
  select count(*) into total from auth.users u left join public.profiles p on p.user_id = u.id
   where q is null or u.email ilike '%' || q || '%' or p.display_name ilike '%' || q || '%' or u.id::text = q;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', u.id, 'email', u.email, 'name', p.display_name, 'created_at', u.created_at, 'last_sign_in_at', u.last_sign_in_at,
      'confirmed', u.email_confirmed_at is not null, 'banned_until', u.banned_until,
      'bills', (select count(*) from public.bills b where b.user_id = u.id and b.status <> 'archived'),
      'payments', (select count(*) from public.payments py where py.user_id = u.id),
      'devices', (select count(*) from public.push_subscriptions s where s.user_id = u.id and s.revoked_at is null),
      'role', (select a.role from public.admins a where a.user_id = u.id)
    ) order by u.created_at desc), '[]'::jsonb)
  into result
  from (select u2.* from auth.users u2 left join public.profiles p2 on p2.user_id = u2.id
        where q is null or u2.email ilike '%' || q || '%' or p2.display_name ilike '%' || q || '%' or u2.id::text = q
        order by u2.created_at desc limit v_lim offset v_off) u
  left join public.profiles p on p.user_id = u.id;
  return jsonb_build_object('total', total, 'rows', result);
end $$;

create or replace function public.admin_user_detail(p_user_id uuid) returns jsonb
language plpgsql security definer stable set search_path = public, auth as $$
declare r jsonb;
begin
  perform public.require_admin();
  select jsonb_build_object(
    'id', u.id, 'email', u.email, 'name', p.display_name, 'created_at', u.created_at, 'last_sign_in_at', u.last_sign_in_at,
    'confirmed', u.email_confirmed_at is not null, 'banned_until', u.banned_until,
    'currency', p.preferred_currency, 'locale', p.locale, 'timezone', p.timezone,
    'role', (select a.role from public.admins a where a.user_id = u.id),
    'bills_active', (select count(*) from public.bills b where b.user_id = u.id and b.status = 'active'),
    'bills_archived', (select count(*) from public.bills b where b.user_id = u.id and b.status = 'archived'),
    'payments', (select count(*) from public.payments py where py.user_id = u.id),
    'reminders_sent', (select count(*) from public.reminders rm where rm.user_id = u.id and rm.status = 'sent'),
    'reminders_failed', (select count(*) from public.reminders rm where rm.user_id = u.id and rm.status = 'failed'),
    'prefs', (select jsonb_build_object('in_app', np.in_app_enabled, 'push', np.push_enabled, 'email', np.email_enabled) from public.notification_preferences np where np.user_id = u.id),
    'devices', coalesce((select jsonb_agg(jsonb_build_object('label', s.device_label, 'agent', s.user_agent, 'added', s.created_at, 'last_success', s.last_success_at, 'failures', s.failure_count) order by s.created_at desc)
                         from public.push_subscriptions s where s.user_id = u.id and s.revoked_at is null), '[]'::jsonb),
    'admin_history', coalesce((select jsonb_agg(jsonb_build_object('action', l.action, 'by', l.admin_email, 'at', l.created_at) order by l.created_at desc)
                         from (select * from public.admin_audit_log where target_id = u.id::text order by created_at desc limit 8) l), '[]'::jsonb)
  ) into r
  from auth.users u left join public.profiles p on p.user_id = u.id where u.id = p_user_id;
  if r is null then raise exception 'User not found'; end if;
  return r;
end $$;

create or replace function public.admin_reminder_health() returns jsonb
language plpgsql security definer stable set search_path = public as $$
begin
  perform public.require_admin();
  return jsonb_build_object(
    'by_status', coalesce((select jsonb_object_agg(x.status, x.cnt) from (select status::text as status, count(*) as cnt from public.reminders group by 1) x), '{}'::jsonb),
    'by_channel', coalesce((select jsonb_object_agg(x.channel, x.cnt) from (select channel, count(*) as cnt from public.reminders where created_at > now() - interval '30 days' group by 1) x), '{}'::jsonb),
    'due_now', (select count(*) from public.reminders where status in ('scheduled', 'retry_scheduled') and scheduled_at_utc <= now()),
    'failures', coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'channel', f.channel, 'kind', f.kind, 'attempts', f.attempt_count, 'error', f.safe_error, 'at', f.updated_at) order by f.updated_at desc)
                          from (select * from public.reminders where status = 'failed' order by updated_at desc limit 15) f), '[]'::jsonb),
    'last_run', coalesce((select value from public.app_settings where key = 'last_worker_run'), '{}'::jsonb));
end $$;

create or replace function public.admin_get_settings() returns jsonb
language plpgsql security definer stable set search_path = public as $$
begin
  perform public.require_admin();
  return coalesce((select jsonb_object_agg(key, value) from public.app_settings), '{}'::jsonb);
end $$;

create or replace function public.admin_set_setting(p_key text, p_value jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.require_admin();
  if p_key = 'maintenance' then
    if jsonb_typeof(p_value->'enabled') is distinct from 'boolean' then raise exception 'Invalid maintenance setting'; end if;
    if char_length(coalesce(p_value->>'message', '')) > 300 then raise exception 'Message is too long'; end if;
  elsif p_key = 'min_version' then
    if coalesce(p_value->>'version', '') !~ '^(\d+(\.\d+){0,2})?$' then raise exception 'Version must look like 1.2.3'; end if;
  else
    raise exception 'Unknown setting';
  end if;
  insert into public.app_settings(key, value, updated_at, updated_by) values (p_key, p_value, now(), auth.uid())
  on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = auth.uid();
  perform public.log_admin('setting.update', 'setting', p_key, p_value);
end $$;

create or replace function public.admin_list_announcements() returns jsonb
language plpgsql security definer stable set search_path = public as $$
begin
  perform public.require_admin();
  return coalesce((select jsonb_agg(to_jsonb(a) order by a.created_at desc) from (select * from public.announcements order by created_at desc limit 50) a), '[]'::jsonb);
end $$;

create or replace function public.admin_save_announcement(p_title text, p_body text, p_level text default 'info', p_ends_at timestamptz default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare new_id uuid;
begin
  perform public.require_admin();
  insert into public.announcements(title, body, level, ends_at, created_by)
  values (btrim(p_title), btrim(p_body), coalesce(p_level, 'info'), p_ends_at, auth.uid()) returning id into new_id;
  perform public.log_admin('announcement.create', 'announcement', new_id::text, jsonb_build_object('title', btrim(p_title)));
  return new_id;
end $$;

create or replace function public.admin_set_announcement_active(p_id uuid, p_active boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.require_admin();
  update public.announcements set active = p_active where id = p_id;
  perform public.log_admin(case when p_active then 'announcement.activate' else 'announcement.deactivate' end, 'announcement', p_id::text);
end $$;

create or replace function public.admin_delete_announcement(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.require_admin();
  delete from public.announcements where id = p_id;
  perform public.log_admin('announcement.delete', 'announcement', p_id::text);
end $$;

create or replace function public.admin_list_broadcasts() returns jsonb
language plpgsql security definer stable set search_path = public as $$
begin
  perform public.require_admin();
  return coalesce((select jsonb_agg(to_jsonb(b) order by b.created_at desc) from (select * from public.admin_broadcasts order by created_at desc limit 20) b), '[]'::jsonb);
end $$;

create or replace function public.admin_audit_list(p_limit integer default 50, p_offset integer default 0) returns jsonb
language plpgsql security definer stable set search_path = public as $$
begin
  perform public.require_admin();
  return jsonb_build_object(
    'total', (select count(*) from public.admin_audit_log),
    'rows', coalesce((select jsonb_agg(to_jsonb(l) order by l.created_at desc)
      from (select id, admin_email, action, target_type, target_id, metadata, created_at from public.admin_audit_log
            order by created_at desc limit least(greatest(coalesce(p_limit, 50), 1), 200) offset greatest(coalesce(p_offset, 0), 0)) l), '[]'::jsonb));
end $$;

create or replace function public.admin_list_admins() returns jsonb
language plpgsql security definer stable set search_path = public, auth as $$
begin
  perform public.require_admin();
  return coalesce((select jsonb_agg(jsonb_build_object('user_id', a.user_id, 'email', u.email, 'role', a.role, 'created_at', a.created_at) order by a.created_at)
                   from public.admins a join auth.users u on u.id = a.user_id), '[]'::jsonb);
end $$;

create or replace function public.admin_grant_admin(p_email text) returns void
language plpgsql security definer set search_path = public, auth as $$
declare target uuid;
begin
  perform public.require_admin(true);
  select u.id into target from auth.users u where lower(u.email) = lower(btrim(p_email));
  if target is null then raise exception 'No account exists with that email. They need to sign up first.'; end if;
  insert into public.admins(user_id, role, created_by) values (target, 'admin', auth.uid()) on conflict (user_id) do nothing;
  perform public.log_admin('admin.grant', 'user', target::text, jsonb_build_object('email', lower(btrim(p_email))));
end $$;

create or replace function public.admin_revoke_admin(p_user_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.require_admin(true);
  if p_user_id = auth.uid() then raise exception 'You cannot remove your own admin access.'; end if;
  if exists (select 1 from public.admins where user_id = p_user_id and role = 'owner') then raise exception 'Owners cannot be removed here.'; end if;
  delete from public.admins where user_id = p_user_id;
  perform public.log_admin('admin.revoke', 'user', p_user_id::text);
end $$;

-- Deleting an account: foreign keys use ON DELETE RESTRICT between payments -> occurrences -> bills, so a plain
-- delete of auth.users fails. The admin-actions Edge Function (service role) calls this first, then deletes the user.
create or replace function public.admin_purge_user_data(p_user_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  delete from public.payments where user_id = p_user_id;
  delete from public.reminders where user_id = p_user_id;
  delete from public.bill_occurrences where user_id = p_user_id;
  delete from public.bills where user_id = p_user_id;
end $$;
revoke all on function public.admin_purge_user_data(uuid) from public, anon, authenticated;
grant execute on function public.admin_purge_user_data(uuid) to service_role;

do $$ declare f text; begin
  foreach f in array array[
    'admin_overview()', 'admin_list_users(text,integer,integer)', 'admin_user_detail(uuid)', 'admin_reminder_health()',
    'admin_get_settings()', 'admin_set_setting(text,jsonb)', 'admin_list_announcements()',
    'admin_save_announcement(text,text,text,timestamptz)', 'admin_set_announcement_active(uuid,boolean)', 'admin_delete_announcement(uuid)',
    'admin_list_broadcasts()', 'admin_audit_list(integer,integer)', 'admin_list_admins()', 'admin_grant_admin(text)', 'admin_revoke_admin(uuid)']
  loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
