\set ON_ERROR_STOP 1
\set QUIET 1
-- Admin portal. Runs after 10_pipeline.sql, so the accounts and requests from it exist.
\set R '11111111-1111-1111-1111-111111111111'
\set O '22222222-2222-2222-2222-222222222222'
\set DN '33333333-3333-3333-3333-333333333333'
\set V '88888888-8888-8888-8888-888888888888'
\set A '99999999-9999-9999-9999-999999999999'
\set A2 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'

-- Admin accounts are made by the project owner, never by sign-up.
insert into auth.users (id, email, raw_user_meta_data) values
  (:'A',  'admin@example.com',  '{"role":"recipient","full_name":"Ada Admin"}'),
  (:'A2', 'admin2@example.com', '{"role":"recipient","full_name":"Ben Admin"}');
update public.profiles set role = 'admin' where id in (:'A', :'A2');
do $$ begin
  begin
    insert into auth.users (email, raw_user_meta_data) values ('fake@admin.example', '{"role":"admin","full_name":"Fake Admin"}');
    assert false, 'sign-up as admin should fail';
  exception when others then assert sqlerrm <> 'sign-up as admin should fail', 'sign-up as admin should fail'; end;
end $$;
\echo admin accounts ok

-- ---------- everyone else is refused ----------
create function pg_temp.refused(p_sql text) returns text language plpgsql as $$
begin execute p_sql; return 'allowed'; exception when sqlstate 'P0001' then return sqlerrm; end $$;
grant execute on function pg_temp.refused(text) to authenticated;

select set_config('request.jwt.claim.sub', :'R', false);
set role authenticated;
do $$
declare q text;
begin
  foreach q in array array[
    'select public.admin_overview()', 'select * from public.admin_list_users()', 'select * from public.admin_list_requests()',
    'select * from public.admin_list_donors()', 'select * from public.admin_list_reports()', 'select * from public.admin_list_match_audit()',
    'select * from public.admin_list_actions()', 'select * from public.admin_list_banks()',
    'select public.admin_set_role(''22222222-2222-2222-2222-222222222222'', ''admin'', ''make me boss'')',
    'select public.admin_set_flagged(''22222222-2222-2222-2222-222222222222'', true, ''no reason really'')',
    'select public.admin_set_suspended(''22222222-2222-2222-2222-222222222222'', true, ''no reason really'')',
    'select public.admin_save_bank(''{"name":"Mine Blood Bank","sector":"G-8","kind":"Hospital"}'')'
  ] loop
    assert pg_temp.refused(q) = 'not_allowed', 'recipient reached: ' || q;
  end loop;
  assert not public.is_admin();
  begin perform * from public.admin_actions; assert false, 'recipient read the action log';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
-- Reviewers and donors are refused as well.
select set_config('request.jwt.claim.sub', :'V', false);
set role authenticated;
do $$ begin assert pg_temp.refused('select public.admin_overview()') = 'not_allowed', 'reviewer reached admin'; end $$;
reset role;
select set_config('request.jwt.claim.sub', :'DN', false);
set role authenticated;
do $$ begin assert pg_temp.refused('select public.admin_overview()') = 'not_allowed', 'donor reached admin'; end $$;
reset role;
-- No sign-in at all.
select set_config('request.jwt.claim.sub', '', false);
set role authenticated;
do $$ begin assert pg_temp.refused('select public.admin_overview()') = 'not_allowed', 'anonymous reached admin'; end $$;
reset role;
set role anon;
do $$ begin
  begin perform public.admin_overview(); assert false, 'anon called admin function';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
\echo non-admins refused

-- ---------- reads ----------
select set_config('request.jwt.claim.sub', :'A', false);
set role authenticated;
do $$
declare o jsonb := public.admin_overview();
begin
  assert (o #>> '{users,admin}')::int = 2, 'admin count';
  assert (o #>> '{users,total}')::int >= 8, 'user total';
  assert (o #>> '{donors,total}')::int > 0, 'donor total';
  assert (o #>> '{requests,total}')::int > 0, 'request total';
  assert (select count(*) from public.admin_list_users()) = (o #>> '{users,total}')::int, 'user list matches overview';
  assert exists (select 1 from public.admin_list_users() where email = 'r@example.com' and role = 'recipient' and requests > 0), 'user row';
  assert (select count(*) from public.admin_list_requests()) = (o #>> '{requests,total}')::int, 'request list matches overview';
  assert (select count(*) from public.admin_list_donors()) = (o #>> '{donors,total}')::int, 'donor list matches overview';
  assert exists (select 1 from public.admin_list_donors() where has_account), 'donor accounts shown';
  assert (select count(*) from public.admin_list_banks()) = (o #>> '{banks,total}')::int, 'bank list';
  perform * from public.admin_list_reports();
  perform * from public.admin_list_match_audit();
  -- Admins can use the reviewer queue.
  assert public.is_reviewer(), 'admin is a reviewer';
  perform * from public.list_review_cases();
end $$;
reset role;
\echo admin reads ok

-- ---------- role changes ----------
select set_config('request.jwt.claim.sub', :'A', false);
set role authenticated;
do $$ begin
  perform public.admin_set_role('22222222-2222-2222-2222-222222222222', 'blood_bank', 'Verified by phone');
  perform public.admin_set_role('22222222-2222-2222-2222-222222222222', 'reviewer', 'Moved to review desk');
  assert pg_temp.refused('select public.admin_set_role(''22222222-2222-2222-2222-222222222222'', ''superuser'', ''not a role'')') = 'invalid_role';
  assert pg_temp.refused('select public.admin_set_role(''22222222-2222-2222-2222-222222222222'', ''recipient'', ''x'')') = 'admin_note_required';
  assert pg_temp.refused('select public.admin_set_role(''99999999-9999-9999-9999-999999999999'', ''recipient'', ''demote myself'')') = 'own_account';
  assert pg_temp.refused('select public.admin_set_role(''33333333-3333-3333-3333-333333333333'', ''admin'', ''donor to admin'')') = 'donor_account';
  assert pg_temp.refused('select public.admin_set_role(gen_random_uuid(), ''admin'', ''nobody there'')') = 'no_such_record';
end $$;
reset role;
do $$ begin
  assert (select role from public.profiles where id = '22222222-2222-2222-2222-222222222222') = 'reviewer';
  assert (select role from public.profiles where id = '33333333-3333-3333-3333-333333333333') = 'donor';
end $$;
-- The promoted account now reads the review queue, and cannot reach the admin functions.
select set_config('request.jwt.claim.sub', :'O', false);
set role authenticated;
do $$ begin
  assert public.is_reviewer(), 'promoted reviewer';
  assert not public.is_admin();
  assert pg_temp.refused('select public.admin_overview()') = 'not_allowed';
end $$;
reset role;
\echo role changes ok

-- ---------- flag and suspend ----------
select set_config('request.jwt.claim.sub', :'A', false);
set role authenticated;
select public.admin_set_flagged('11111111-1111-1111-1111-111111111111', true, 'Repeated payment demands') \gset
reset role;
do $$ begin assert (select flagged from public.profiles where id = '11111111-1111-1111-1111-111111111111'), 'flagged'; end $$;
set role authenticated;
select public.admin_set_flagged('11111111-1111-1111-1111-111111111111', false, 'Cleared after call') \gset
reset role;
do $$ begin assert not (select flagged from public.profiles where id = '11111111-1111-1111-1111-111111111111'), 'unflagged'; end $$;

-- Suspending an account closes its open requests, takes a donor out of the pool and bans sign-in.
do $$ begin assert exists (select 1 from public.blood_requests where requester_id = '11111111-1111-1111-1111-111111111111'
                             and not archived and status in ('Awaiting response','Unfilled')), 'test needs an open request'; end $$;
set role authenticated;
do $$ begin
  perform public.admin_set_suspended('11111111-1111-1111-1111-111111111111', true, 'Pending fraud inquiry');
  perform public.admin_set_suspended('33333333-3333-3333-3333-333333333333', true, 'Pending fraud inquiry');
  assert pg_temp.refused('select public.admin_set_suspended(''99999999-9999-9999-9999-999999999999'', true, ''suspend myself'')') = 'own_account';
  assert pg_temp.refused('select public.admin_set_suspended(''aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'', true, ''suspend an admin'')') = 'admin_account';
end $$;
reset role;
do $$ begin
  assert (select suspended from public.profiles where id = '11111111-1111-1111-1111-111111111111');
  assert (select banned_until from auth.users where id = '11111111-1111-1111-1111-111111111111') = 'infinity';
  assert not exists (select 1 from public.blood_requests where requester_id = '11111111-1111-1111-1111-111111111111'
                       and not archived and status in ('Awaiting response','Unfilled')), 'open requests closed';
  assert not exists (select 1 from public.donors d join public.donor_accounts a on a.donor_id = d.id
                      where a.user_id = '33333333-3333-3333-3333-333333333333' and d.available), 'suspended donor left the pool';
end $$;
set role authenticated;
select public.admin_set_suspended('11111111-1111-1111-1111-111111111111', false, 'Inquiry closed') \gset
reset role;
do $$ begin assert (select banned_until from auth.users where id = '11111111-1111-1111-1111-111111111111') is null, 'unbanned'; end $$;
-- A suspended admin has no role at once.
update public.profiles set suspended = true where id = :'A2';
select set_config('request.jwt.claim.sub', :'A2', false);
set role authenticated;
do $$ begin assert not public.is_admin(); assert pg_temp.refused('select public.admin_overview()') = 'not_allowed'; end $$;
reset role;
update public.profiles set suspended = false where id = :'A2';
\echo flag and suspend ok

-- ---------- cancel a request ----------
-- A live request holding a donor, inserted directly so the test does not depend on the earlier file's leftovers.
insert into public.blood_requests (code, recipient_group, units, urgency, sector_id, k, requester_id, status)
  values ('BG-ADMIN-1', 'A+', 1, 'Urgent', 'G-8', 1, :'O', 'Awaiting response') returning id as live_req \gset
select id as held_donor from public.donors where available and held_by is null order by code limit 1 \gset
update public.donors set held_by = :'live_req' where id = :'held_donor';
insert into public.request_donors (request_id, donor_id, rank, p, cost) values (:'live_req', :'held_donor', 1, 0.5, 1);
select set_config('t.live', :'live_req', false) as _ \gset
select set_config('request.jwt.claim.sub', :'A', false);
set role authenticated;
do $$ begin
  perform public.admin_cancel_request(current_setting('t.live')::uuid, 'Duplicate of another request');
  assert pg_temp.refused(format('select public.admin_cancel_request(%L, %L)', current_setting('t.live'), 'second time round')) = 'already_closed';
  assert pg_temp.refused('select public.admin_cancel_request(gen_random_uuid(), ''nothing to cancel'')') = 'no_such_record';
end $$;
reset role;
do $$ begin
  assert (select status from public.blood_requests where id = current_setting('t.live')::uuid) = 'Cancelled';
  assert not exists (select 1 from public.donors where held_by = current_setting('t.live')::uuid), 'donors released';
end $$;
\echo cancel ok

-- ---------- donor availability and blood banks ----------
select id as plain_donor from public.donors d where available and not exists (select 1 from public.donor_accounts a where a.donor_id = d.id) order by code limit 1 \gset
select set_config('t.pd', :'plain_donor', false) as _ \gset
select set_config('request.jwt.claim.sub', :'A', false);
set role authenticated;
select public.admin_set_donor_available(:'plain_donor', false, 'Asked to be removed') \gset
select public.admin_save_bank('{"name":"Lakeside Blood Bank","sector":"G-7","kind":"Non-profit"}') as bank \gset
do $$ begin
  assert pg_temp.refused('select public.admin_save_bank(''{"name":"X","sector":"G-7","kind":"Hospital"}'')') = 'invalid_bank_name';
  assert pg_temp.refused('select public.admin_save_bank(''{"name":"Bad Kind Bank","sector":"G-7","kind":"Private"}'')') = 'invalid_bank_kind';
  assert pg_temp.refused('select public.admin_save_bank(''{"name":"Bad Sector Bank","sector":"Z-99","kind":"Hospital"}'')') = 'invalid_bank_sector';
end $$;
reset role;
do $$ begin
  assert not (select available from public.donors where id = current_setting('t.pd')::uuid), 'donor switched off';
end $$;
select set_config('t.bank', :'bank', false) as _ \gset
do $$ begin assert current_setting('t.bank') like 'BB-%'; end $$;
set role authenticated;
do $$ begin
  assert (select active from public.admin_list_banks() where id = current_setting('t.bank')), 'new bank active';
  perform public.admin_save_bank(jsonb_build_object('id', current_setting('t.bank'), 'name', 'Lakeside Blood Bank', 'sector', 'G-7', 'kind', 'Non-profit', 'active', false));
  assert not (select active from public.admin_list_banks() where id = current_setting('t.bank')), 'switched off';
end $$;
reset role;
-- Seekers read only active banks.
select set_config('request.jwt.claim.sub', :'R', false);
set role authenticated;
do $$ begin
  assert not exists (select 1 from public.blood_banks where id = current_setting('t.bank')), 'seeker sees a switched-off bank';
  assert exists (select 1 from public.blood_banks where id = 'BB-CRBC'), 'seeker sees active banks';
end $$;
reset role;
\echo banks ok

-- ---------- the action log ----------
select set_config('request.jwt.claim.sub', :'A', false);
set role authenticated;
do $$ begin
  assert (select count(*) from public.admin_list_actions()) = 11, 'actions logged';
  assert exists (select 1 from public.admin_list_actions() where action = 'set-role' and detail ->> 'to' = 'reviewer' and admin_name = 'Ada Admin');
  assert exists (select 1 from public.admin_list_actions() where action = 'cancel-request');
  assert exists (select 1 from public.admin_list_actions() where action = 'suspend' and detail ->> 'note' = 'Pending fraud inquiry');
end $$;
reset role;
\echo action log ok
\echo ADMIN SQL CHECKS PASSED
