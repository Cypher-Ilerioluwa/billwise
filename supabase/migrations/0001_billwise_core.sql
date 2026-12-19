-- BillWise core schema. Apply with Supabase CLI or SQL editor.
create extension if not exists pgcrypto;
create type public.bill_status as enum ('active','paused','archived');
create type public.occurrence_status as enum ('upcoming','due_soon','overdue','partially_paid','paid','void');
create type public.reminder_status as enum ('scheduled','processing','sent','retry_scheduled','failed','cancelled');

create table public.profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text check (char_length(display_name) <= 80),
  preferred_currency char(3) not null default 'NGN' check (preferred_currency ~ '^[A-Z]{3}$'),
  locale text not null default 'en',
  timezone text not null default 'UTC',
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table public.bills (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (length(trim(title)) between 1 and 120), payee text check (char_length(payee) <= 120),
  category text not null default 'Other', notes text check (char_length(notes) <= 2000),
  amount_minor bigint not null check (amount_minor > 0), currency_code char(3) not null check (currency_code ~ '^[A-Z]{3}$'),
  due_date date not null, due_time time not null default '09:00', timezone text not null default 'UTC',
  recurrence text not null default 'once' check (recurrence in ('once','weekly','monthly','quarterly','yearly')),
  reminder_days smallint not null default 3 check (reminder_days between 0 and 365), status public.bill_status not null default 'active',
  end_date date, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  check (end_date is null or end_date >= due_date)
);
create index bills_owner_status_due_idx on public.bills(user_id,status,due_date);
create table public.bill_occurrences (
  id uuid primary key default gen_random_uuid(), bill_id uuid not null references public.bills(id) on delete restrict,
  user_id uuid not null references auth.users(id) on delete cascade, due_at_utc timestamptz not null,
  local_due_date date not null, timezone text not null, expected_minor bigint not null check (expected_minor > 0),
  currency_code char(3) not null check (currency_code ~ '^[A-Z]{3}$'), status public.occurrence_status not null default 'upcoming',
  generated_at timestamptz not null default now(), cycle_key text not null, created_at timestamptz not null default now(),
  unique (bill_id,cycle_key), unique (id,user_id)
);
create index occurrences_owner_date_idx on public.bill_occurrences(user_id,local_due_date,status);
create index occurrences_due_utc_idx on public.bill_occurrences(due_at_utc) where status not in ('paid','void');
create table public.payments (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
  occurrence_id uuid not null, amount_minor bigint not null check (amount_minor > 0), currency_code char(3) not null check (currency_code ~ '^[A-Z]{3}$'),
  paid_at date not null default current_date, method text check (char_length(method) <= 80), reference text check (char_length(reference) <= 120),
  notes text check (char_length(notes) <= 1000), idempotency_key uuid not null, created_at timestamptz not null default now(),
  unique (user_id,idempotency_key), foreign key (occurrence_id,user_id) references public.bill_occurrences(id,user_id) on delete restrict
);
create index payments_owner_paid_idx on public.payments(user_id,paid_at desc);
create table public.reminders (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
  occurrence_id uuid not null, channel text not null check(channel in ('in_app','email','push')),
  scheduled_at_utc timestamptz not null, status public.reminder_status not null default 'scheduled', attempt_count int not null default 0 check(attempt_count >= 0),
  next_attempt_at timestamptz, sent_at timestamptz, safe_error text, dedupe_key text not null unique,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  foreign key (occurrence_id,user_id) references public.bill_occurrences(id,user_id) on delete cascade
);
create index reminders_due_idx on public.reminders(scheduled_at_utc,status) where status in ('scheduled','retry_scheduled');
create table public.notification_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  default_lead_days smallint not null default 3 check(default_lead_days between 0 and 365),
  in_app_enabled boolean not null default true, email_enabled boolean not null default false, push_enabled boolean not null default false,
  quiet_hours_start time, quiet_hours_end time, weekly_summary boolean not null default false, overdue_enabled boolean not null default true,
  updated_at timestamptz not null default now()
);
create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null, subscription_json jsonb not null, device_label text, created_at timestamptz not null default now(), revoked_at timestamptz,
  unique(user_id,endpoint)
);
create table public.audit_events (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
  entity_type text not null, entity_id uuid, action text not null, occurred_at timestamptz not null default now(), metadata jsonb not null default '{}'::jsonb
);

create or replace function public.set_updated_at() returns trigger language plpgsql as $$ begin new.updated_at=now(); return new; end $$;
create trigger profiles_updated before update on public.profiles for each row execute function public.set_updated_at();
create trigger bills_updated before update on public.bills for each row execute function public.set_updated_at();
create trigger reminders_updated before update on public.reminders for each row execute function public.set_updated_at();
create trigger preferences_updated before update on public.notification_preferences for each row execute function public.set_updated_at();

create or replace function public.handle_new_user() returns trigger language plpgsql security definer set search_path=public,auth as $$
begin
 insert into public.profiles(user_id,display_name) values(new.id,nullif(new.raw_user_meta_data->>'display_name','')) on conflict(user_id) do nothing;
 insert into public.notification_preferences(user_id) values(new.id) on conflict(user_id) do nothing;
 return new;
end $$;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();

-- One first occurrence is created transactionally. A scheduled worker should extend recurring schedules ahead of time.
create or replace function public.create_first_occurrence() returns trigger language plpgsql security definer set search_path=public as $$
declare due_stamp timestamptz; cycle text;
begin
 due_stamp := (new.due_date::timestamp + new.due_time) at time zone new.timezone;
 cycle := to_char(new.due_date,'YYYY-MM-DD');
 insert into public.bill_occurrences(bill_id,user_id,due_at_utc,local_due_date,timezone,expected_minor,currency_code,cycle_key)
 values(new.id,new.user_id,due_stamp,new.due_date,new.timezone,new.amount_minor,new.currency_code,cycle)
 on conflict(bill_id,cycle_key) do nothing;
 return new;
end $$;
create trigger bill_first_occurrence after insert on public.bills for each row execute function public.create_first_occurrence();

-- Schedule the default in-app reminder for the first occurrence. Delivery is best-effort and server-driven.
create or replace function public.schedule_first_bill_reminder() returns trigger language plpgsql security definer set search_path=public as $$
declare o public.bill_occurrences%rowtype; b public.bills%rowtype; reminder_at timestamptz;
begin
 select * into b from public.bills where id=new.id;
 select * into o from public.bill_occurrences where bill_id=new.id order by local_due_date limit 1;
 if o.id is not null then
   reminder_at := o.due_at_utc - make_interval(days => b.reminder_days);
   insert into public.reminders(user_id,occurrence_id,channel,scheduled_at_utc,dedupe_key)
   values(b.user_id,o.id,'in_app',reminder_at,'in_app:'||o.id::text||':'||b.reminder_days::text)
   on conflict(dedupe_key) do nothing;
 end if;
 return new;
end $$;
create trigger bill_first_reminder after insert on public.bills for each row execute function public.schedule_first_bill_reminder();

-- Recurrence extension function is intended for a trusted scheduled worker; idempotent by cycle key.
create or replace function public.generate_bill_occurrences(p_horizon_days integer default 120) returns integer
language plpgsql security definer set search_path=public as $$
declare b record; next_date date; current_date_for_bill date; added integer:=0; due_stamp timestamptz;
begin
 if p_horizon_days < 1 or p_horizon_days > 730 then raise exception 'Invalid horizon'; end if;
 for b in select * from public.bills where status='active' and recurrence <> 'once' loop
   select max(local_due_date) into current_date_for_bill from public.bill_occurrences where bill_id=b.id;
   current_date_for_bill := coalesce(current_date_for_bill,b.due_date);
   loop
     if b.recurrence='weekly' then next_date:=current_date_for_bill+7;
     elsif b.recurrence='monthly' then next_date:=(date_trunc('month',current_date_for_bill::timestamp)+interval '1 month'+(least(extract(day from current_date_for_bill)::int,extract(day from (date_trunc('month',current_date_for_bill::timestamp)+interval '2 months - 1 day'))::int)-1)*interval '1 day')::date;
     elsif b.recurrence='quarterly' then next_date:=(date_trunc('month',current_date_for_bill::timestamp)+interval '3 months'+(least(extract(day from current_date_for_bill)::int,extract(day from (date_trunc('month',current_date_for_bill::timestamp)+interval '4 months - 1 day'))::int)-1)*interval '1 day')::date;
     else next_date:=(date_trunc('month',current_date_for_bill::timestamp)+interval '12 months'+(least(extract(day from current_date_for_bill)::int,extract(day from (date_trunc('month',current_date_for_bill::timestamp)+interval '13 months - 1 day'))::int)-1)*interval '1 day')::date; end if;
     exit when next_date > current_date + p_horizon_days or (b.end_date is not null and next_date>b.end_date);
     due_stamp := (next_date::timestamp + b.due_time) at time zone b.timezone;
     insert into public.bill_occurrences(bill_id,user_id,due_at_utc,local_due_date,timezone,expected_minor,currency_code,cycle_key)
     values(b.id,b.user_id,due_stamp,next_date,b.timezone,b.amount_minor,b.currency_code,to_char(next_date,'YYYY-MM-DD')) on conflict(bill_id,cycle_key) do nothing;
     if found then added:=added+1; end if;
     current_date_for_bill:=next_date;
   end loop;
 end loop;
 return added;
end $$;
revoke all on function public.generate_bill_occurrences(integer) from public, anon, authenticated;

-- Transactional, idempotent payment RPC. Caller identity comes from auth.uid(), never a client-supplied user id.
create or replace function public.record_billwise_payment(p_occurrence_id uuid,p_amount_minor bigint,p_currency_code text,p_paid_at date,p_method text,p_reference text,p_notes text,p_idempotency_key uuid)
returns uuid language plpgsql security definer set search_path=public as $$
declare uid uuid:=auth.uid(); o public.bill_occurrences%rowtype; already_paid bigint; payment_id uuid;
begin
 if uid is null then raise exception 'Authentication required'; end if;
 if p_amount_minor is null or p_amount_minor<=0 then raise exception 'Payment amount must be positive'; end if;
 select * into o from public.bill_occurrences where id=p_occurrence_id and user_id=uid for update;
 if not found then raise exception 'Occurrence not found'; end if;
 if o.status='void' then raise exception 'Cannot pay a void occurrence'; end if;
 if p_currency_code<>o.currency_code then raise exception 'Payment currency must match bill currency'; end if;
 if exists(select 1 from public.payments where user_id=uid and idempotency_key=p_idempotency_key) then select id into payment_id from public.payments where user_id=uid and idempotency_key=p_idempotency_key; return payment_id; end if;
 select coalesce(sum(amount_minor),0) into already_paid from public.payments where occurrence_id=o.id and user_id=uid;
 if already_paid+p_amount_minor>o.expected_minor then raise exception 'Payment exceeds outstanding balance'; end if;
 insert into public.payments(user_id,occurrence_id,amount_minor,currency_code,paid_at,method,reference,notes,idempotency_key)
 values(uid,o.id,p_amount_minor,o.currency_code,p_paid_at,left(p_method,80),left(p_reference,120),left(p_notes,1000),p_idempotency_key) returning id into payment_id;
 if already_paid+p_amount_minor=o.expected_minor then update public.bill_occurrences set status='paid' where id=o.id; update public.reminders set status='cancelled' where occurrence_id=o.id and user_id=uid and status in ('scheduled','retry_scheduled');
 else update public.bill_occurrences set status='partially_paid' where id=o.id; end if;
 insert into public.audit_events(user_id,entity_type,entity_id,action,metadata) values(uid,'payment',payment_id,'payment.recorded',jsonb_build_object('occurrence_id',o.id,'currency_code',o.currency_code));
 return payment_id;
end $$;
grant execute on function public.record_billwise_payment(uuid,bigint,text,date,text,text,text,uuid) to authenticated;

-- Private tables are inaccessible unless the row belongs to auth.uid().
do $$ declare t text; begin foreach t in array array['profiles','bills','bill_occurrences','payments','reminders','notification_preferences','push_subscriptions','audit_events'] loop execute format('alter table public.%I enable row level security',t); execute format('create policy %I on public.%I for select to authenticated using (user_id = auth.uid())',t||'_select_own',t); execute format('create policy %I on public.%I for insert to authenticated with check (user_id = auth.uid())',t||'_insert_own',t); execute format('create policy %I on public.%I for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid())',t||'_update_own',t); execute format('create policy %I on public.%I for delete to authenticated using (user_id = auth.uid())',t||'_delete_own',t); end loop; end $$;
-- Revoke client deletion on financial history; archive bills instead. Audit records are append-only for clients.
drop policy payments_delete_own on public.payments;
drop policy audit_events_update_own on public.audit_events;
drop policy audit_events_delete_own on public.audit_events;
-- User-owned tables only: no anonymous access.
revoke all on public.profiles,public.bills,public.bill_occurrences,public.payments,public.reminders,public.notification_preferences,public.push_subscriptions,public.audit_events from anon;
grant select,insert,update on public.profiles,public.bills,public.notification_preferences,public.reminders to authenticated;
grant select on public.bill_occurrences,public.payments,public.audit_events to authenticated;
grant select,insert,update on public.push_subscriptions to authenticated;
