\set ON_ERROR_STOP 1
\set QUIET 1
-- Export and closing your own account. Runs after 40_messaging.sql; uses donor DN and recipient Q (77777777…).
\set R '11111111-1111-1111-1111-111111111111'
\set DN '33333333-3333-3333-3333-333333333333'
\set A '99999999-9999-9999-9999-999999999999'
\set B1 'bbbb1111-1111-1111-1111-111111111111'

create function pg_temp.refused(p_sql text) returns text language plpgsql as $$
begin execute p_sql; return 'allowed'; exception when sqlstate 'P0001' then return sqlerrm; end $$;
grant execute on function pg_temp.refused(text) to authenticated;

-- No sign-in, no export.
select set_config('request.jwt.claim.sub', '', false);
set role authenticated;
do $$ begin assert pg_temp.refused('select public.export_my_data()') = 'not_allowed'; end $$;
reset role;

-- The export holds the caller's own data and nobody else's.
select set_config('request.jwt.claim.sub', :'R', false);
set role authenticated;
do $$
declare x jsonb := public.export_my_data();
begin
  assert x #>> '{account,email}' = 'r@example.com', 'own email';
  assert jsonb_array_length(x -> 'requests') >= 1, 'own requests';
  assert jsonb_array_length(x -> 'patients') >= 1, 'own patients';
  assert not (x::text like '%owner_id%'), 'no owner ids';
  assert not (x::text like '%risk_score%'), 'no internal scoring';
  assert not (x::text like '%d@example.com%'), 'no other account email';
  assert x -> 'donor' = 'null'::jsonb, 'a recipient has no donor record';
end $$;
reset role;
select set_config('request.jwt.claim.sub', :'DN', false);
set role authenticated;
do $$
declare x jsonb := public.export_my_data();
begin
  assert x #>> '{donor,blood_group}' = 'A+', 'donor record';
  assert x -> 'donor' ->> 'held_by' is null and not (x -> 'donor' ? 'held_by'), 'no hold detail';
  assert not (x::text like '%r@example.com%'), 'no seeker email';
end $$;
reset role;
\echo export ok

-- Staff cannot close their own account; confirmation is required.
select set_config('request.jwt.claim.sub', :'A', false);
set role authenticated;
do $$ begin assert pg_temp.refused('select public.close_my_account(''CLOSE'')') = 'staff_account'; end $$;
reset role;
select set_config('request.jwt.claim.sub', :'DN', false);
set role authenticated;
do $$ begin assert pg_temp.refused('select public.close_my_account(''yes'')') = 'confirmation_required'; end $$;
select public.close_my_account('CLOSE');
reset role;
do $$ begin
  assert (select suspended from public.profiles where id = '33333333-3333-3333-3333-333333333333'), 'suspended';
  assert (select full_name from public.profiles where id = '33333333-3333-3333-3333-333333333333') = 'Closed account', 'name removed';
  assert (select email from auth.users where id = '33333333-3333-3333-3333-333333333333') like 'closed-%@closed.invalid', 'email removed';
  assert (select banned_until from auth.users where id = '33333333-3333-3333-3333-333333333333') = 'infinity', 'banned';
  assert not exists (select 1 from public.donor_accounts where user_id = '33333333-3333-3333-3333-333333333333'), 'donor link removed';
  assert not exists (select 1 from public.notifications where user_id = '33333333-3333-3333-3333-333333333333'), 'notifications removed';
end $$;
-- A recipient's open requests close and the patient's name goes.
select set_config('request.jwt.claim.sub', :'R', false);
set role authenticated;
select public.close_my_account('CLOSE');
reset role;
do $$ begin
  assert not exists (select 1 from public.blood_requests where requester_id = '11111111-1111-1111-1111-111111111111' and not archived and status in ('Awaiting response', 'Unfilled')), 'open requests closed';
  assert not exists (select 1 from public.patients where owner_id = '11111111-1111-1111-1111-111111111111' and full_name <> 'Removed'), 'patient names removed';
end $$;
\echo ACCOUNT DATA SQL CHECKS PASSED
