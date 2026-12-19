-- Makes ONE existing account the owner of the admin console.
-- 1) Sign up in BillWise with this email first (and confirm the email if confirmation is on).
-- 2) Replace the address below, then run this in the Supabase SQL editor (it runs as the database owner).
-- 3) Sign out and sign in again. You will land in the admin console instead of the personal workspace.
--
-- Admin status lives only in public.admins and is re-checked by the database on every admin request.
-- Nothing in the browser can grant it.
do $$
declare target uuid;
begin
  select id into target from auth.users where lower(email) = lower('YOU@EXAMPLE.COM');
  if target is null then
    raise exception 'No account with that email. Sign up in BillWise first, then rerun this.';
  end if;
  insert into public.admins(user_id, role) values (target, 'owner')
  on conflict (user_id) do update set role = 'owner';
  raise notice 'Owner access granted to %', target;
end $$;
