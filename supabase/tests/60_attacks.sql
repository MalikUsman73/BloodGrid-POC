\set ON_ERROR_STOP 1
\set QUIET 1
-- Attacks from a signed-in browser with its own token, going straight to the database. Runs after 50_account_data.sql.
\set R '11111111-1111-1111-1111-111111111111'
\set DN '33333333-3333-3333-3333-333333333333'
\set B1 'bbbb1111-1111-1111-1111-111111111111'

create function pg_temp.attempt(p_sql text) returns text language plpgsql as $$
begin execute p_sql; return 'allowed';
exception when insufficient_privilege then return 'insufficient_privilege';
          when sqlstate 'P0001' then return sqlerrm;
          when others then return 'error:' || sqlstate; end $$;
grant execute on function pg_temp.attempt(text) to authenticated, anon;

-- A recipient cannot promote themselves, unflag themselves, or write rows by hand.
select set_config('request.jwt.claim.sub', :'R', false);
set role authenticated;
do $$ begin
  assert pg_temp.attempt($q$update public.profiles set role = 'admin' where id = auth.uid()$q$) = 'insufficient_privilege', 'self-promote';
  assert pg_temp.attempt($q$update public.profiles set flagged = false, suspended = false where id = auth.uid()$q$) = 'insufficient_privilege', 'self-unflag';
  assert pg_temp.attempt($q$update public.profiles set bank_id = 'B-1' where id = auth.uid()$q$) = 'insufficient_privilege', 'self bank staff';
  assert pg_temp.attempt($q$insert into public.blood_requests (requester_id) values (auth.uid())$q$) = 'insufficient_privilege', 'hand-made request';
  assert pg_temp.attempt($q$update public.request_donors set state = 'Donated'$q$) = 'insufficient_privilege', 'fake donation';
  assert pg_temp.attempt($q$insert into public.admin_actions default values$q$) = 'insufficient_privilege', 'write audit log';
  assert (select count(*) from public.profiles) <= 1, 'sees only their own profile';
  -- Donors are visible only when they were asked about one of this person's own requests.
  assert (select count(*) from public.donors) = (select count(distinct donor_id) from public.request_donors), 'recipient lists every donor';
  assert pg_temp.attempt($q$select public.admin_set_role(auth.uid(), 'admin', 'let me in please')$q$) = 'not_allowed', 'admin function';
  assert pg_temp.attempt($q$select public.bank_overview()$q$) = 'not_allowed', 'bank function by recipient';
  assert pg_temp.attempt($q$select public.list_review_cases()$q$) = 'not_allowed', 'review queue';
end $$;
reset role;
\echo recipient attacks refused

-- A donor cannot make themselves available again early, change their group, raise requests or match.
select set_config('request.jwt.claim.sub', :'DN', false);
set role authenticated;
do $$ begin
  assert pg_temp.attempt($q$update public.donors set last_donation_date = current_date - 400, blood_group = 'O-'$q$) = 'insufficient_privilege', 'donor rewrites rest period or group';
  assert pg_temp.attempt($q$select public.record_round(gen_random_uuid(), '[{"donor_id":"00000000-0000-0000-0000-000000000000"}]', '{}')$q$) = 'not_allowed', 'donor matches';
  assert pg_temp.attempt($q$select public.submit_request('{}')$q$) = 'not_allowed', 'donor raises request';
end $$;
reset role;
\echo donor attacks refused

-- Bank staff cannot raise requests or match, and cannot read patient data.
select set_config('request.jwt.claim.sub', :'B1', false);
set role authenticated;
do $$ begin
  assert pg_temp.attempt($q$select public.submit_request('{}')$q$) = 'not_allowed', 'bank raises request';
  assert (select count(*) from public.patients) = 0, 'bank reads patients';
  assert (select count(*) from public.blood_requests) = 0, 'bank reads requests';
  assert pg_temp.attempt($q$select public.admin_overview()$q$) = 'not_allowed', 'bank admin';
end $$;
reset role;
\echo bank attacks refused

-- Anonymous callers reach nothing.
set role anon;
do $$ begin
  assert pg_temp.attempt($q$select public.my_notifications()$q$) in ('insufficient_privilege', 'not_allowed'), 'anon notifications';
  assert pg_temp.attempt($q$select public.export_my_data()$q$) in ('insufficient_privilege', 'not_allowed'), 'anon export';
  assert pg_temp.attempt($q$select public.record_round(gen_random_uuid(), '[]', '{}')$q$) in ('insufficient_privilege', 'not_allowed'), 'anon match';
end $$;
reset role;
\echo ATTACK SQL CHECKS PASSED
