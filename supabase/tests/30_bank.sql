\set ON_ERROR_STOP 1
\set QUIET 1
-- Blood bank portal and notifications. Runs after 20_admin.sql (accounts R, O, DN, EN, A exist).
\set R '11111111-1111-1111-1111-111111111111'
\set O '22222222-2222-2222-2222-222222222222'
\set DN '33333333-3333-3333-3333-333333333333'
\set EN '55555555-5555-5555-5555-555555555555'
\set A '99999999-9999-9999-9999-999999999999'
\set B1 'bbbb1111-1111-1111-1111-111111111111'
\set B2 'bbbb2222-2222-2222-2222-222222222222'

create function pg_temp.refused(p_sql text) returns text language plpgsql as $$
begin execute p_sql; return 'allowed'; exception when sqlstate 'P0001' then return sqlerrm; end $$;
grant execute on function pg_temp.refused(text) to authenticated;

-- Staff accounts are made by sign-up as a recipient, then an admin assigns a bank. Sign-up cannot create them.
insert into auth.users (id, email, raw_user_meta_data) values
  (:'B1', 'bank1@example.com', '{"role":"recipient","full_name":"Bina Bank"}'),
  (:'B2', 'bank2@example.com', '{"role":"recipient","full_name":"Bilal Bank"}');
select id as bank_a from public.blood_banks where active order by id limit 1 \gset
select id as bank_b from public.blood_banks where active and id <> :'bank_a' order by id limit 1 \gset

-- A non-staff account is refused every bank function.
select set_config('request.jwt.claim.sub', :'R', false);
set role authenticated;
do $$
declare q text;
begin
  foreach q in array array[
    'select public.bank_overview()', 'select * from public.bank_list_donations()', 'select * from public.bank_list_campaigns()',
    'select * from public.bank_partners()', 'select public.bank_set_stock(''A+'', 5, '''')', 'select public.bank_set_threshold(''A+'', 5)',
    'select public.bank_record_donation('''', ''A+'', 1)', 'select public.bank_create_campaign(''A+'', ''{}'', ''We need A+ donors now'')',
    'select * from public.admin_list_bank_staff()'
  ] loop
    assert pg_temp.refused(q) = 'not_allowed', 'non-staff reached: ' || q;
  end loop;
  begin perform * from public.bank_stock; assert false, 'read bank_stock directly';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- Admin assigns staff. Needs a note; not for donors, admins or yourself.
select set_config('request.jwt.claim.sub', :'A', false);
set role authenticated;
do $$ begin
  assert pg_temp.refused(format('select public.admin_set_bank_staff(%L, %L, %L)', '99999999-9999-9999-9999-999999999999', (select id from public.blood_banks limit 1), 'myself again')) = 'own_account';
  assert pg_temp.refused(format('select public.admin_set_bank_staff(%L, %L, %L)', '33333333-3333-3333-3333-333333333333', (select id from public.blood_banks limit 1), 'a donor account')) = 'donor_account';
  assert pg_temp.refused(format('select public.admin_set_bank_staff(%L, %L, %L)', 'bbbb1111-1111-1111-1111-111111111111', (select id from public.blood_banks limit 1), 'no')) = 'admin_note_required';
  assert pg_temp.refused(format('select public.admin_set_bank_staff(%L, %L, %L)', 'bbbb1111-1111-1111-1111-111111111111', 'BB-NOPE', 'unknown bank id')) = 'no_such_record';
end $$;
select public.admin_set_bank_staff(:'B1', :'bank_a', 'Bank A staff member');
select public.admin_set_bank_staff(:'B2', :'bank_b', 'Bank B staff member');
do $$ begin
  assert (select count(*) from public.admin_list_bank_staff()) = 2, 'staff list';
end $$;
reset role;
do $$ begin assert (select count(*) from public.admin_actions where action = 'set-bank-staff') = 2, 'logged'; end $$;
\echo bank staff ok

-- ---------- stock ----------
select set_config('request.jwt.claim.sub', :'B1', false);
set role authenticated;
do $$
declare ov jsonb;
begin
  ov := public.bank_overview();
  assert jsonb_array_length(ov -> 'stock') = 8, 'all eight groups';
  assert (ov -> 'stock' -> 0 ->> 'units')::int = 0, 'starts at zero';
  assert pg_temp.refused('select public.bank_set_stock(''Z+'', 5, '''')') = 'invalid_group';
  assert pg_temp.refused('select public.bank_set_stock(''A+'', -1, '''')') = 'invalid_units';
  assert pg_temp.refused('select public.bank_set_threshold(''A+'', -3)') = 'invalid_units';
end $$;
select public.bank_set_stock('A+', 12, 'Morning count');
select public.bank_set_stock('A+', 12, 'again');          -- no change, no log row
select public.bank_set_stock('O-', 2, '');
select public.bank_set_threshold('O-', 4);
do $$
declare ov jsonb;
begin
  ov := public.bank_overview();
  assert (select (e ->> 'units')::int from jsonb_array_elements(ov -> 'stock') e where e ->> 'group' = 'A+') = 12, 'A+ units';
  assert (select (e ->> 'lowThreshold')::int from jsonb_array_elements(ov -> 'stock') e where e ->> 'group' = 'O-') = 4, 'O- threshold';
  assert (select count(*) from public.bank_stock_history('A+')) = 1, 'unchanged count is not logged';
  assert (select reason from public.bank_stock_history('A+')) = 'Morning count', 'reason kept';
end $$;
reset role;

-- Bank B sees none of bank A's numbers.
select set_config('request.jwt.claim.sub', :'B2', false);
set role authenticated;
do $$ begin
  assert (select count(*) from public.bank_stock_history()) = 0, 'bank B history empty';
  assert (select (e ->> 'units')::int from jsonb_array_elements(public.bank_overview() -> 'stock') e where e ->> 'group' = 'A+') = 0, 'bank B stock is its own';
  assert (select count(*) from public.bank_partners()) >= 1, 'partners listed';
  assert not exists (select 1 from public.bank_partners() p where p.id = (select bank_id from public.profiles where id = '22222222-2222-2222-2222-222222222222')), 'own bank not in partners';
end $$;
reset role;
\echo stock ok

-- ---------- donations ----------
update public.donors set last_donation_date = current_date - 200 where id in (select donor_id from public.donor_accounts where user_id = :'DN');
update public.donors set last_donation_date = current_date - 10 where id in (select donor_id from public.donor_accounts where user_id = :'EN');
select d.code as dn_code from public.donors d join public.donor_accounts a on a.donor_id = d.id where a.user_id = :'DN' \gset
select d.code as en_code from public.donors d join public.donor_accounts a on a.donor_id = d.id where a.user_id = :'EN' \gset
select set_config('t.dn', :'dn_code', false), set_config('t.en', :'en_code', false);
select set_config('request.jwt.claim.sub', :'B1', false);
set role authenticated;
do $$ begin
  assert pg_temp.refused(format('select public.bank_record_donation(%L, %L, 1)', 'NOPE-0000', 'A+')) = 'no_such_record';
  assert pg_temp.refused(format('select public.bank_record_donation(%L, %L, 1)', current_setting('t.dn'), 'O-')) = 'group_mismatch', 'wrong group refused';
end $$;
select public.bank_record_donation(:'dn_code', 'A+', 1);
select public.bank_record_donation('', 'A+', 1);          -- walk-in
do $$ begin
  assert pg_temp.refused(format('select public.bank_record_donation(%L, %L, 1)', current_setting('t.en'), 'A+')) = 'not_eligible', 'rest period enforced';
  assert pg_temp.refused(format('select public.bank_record_donation(%L, %L, 1)', current_setting('t.dn'), 'A+')) = 'not_eligible', 'second donation refused';
  assert (select (e ->> 'units')::int from jsonb_array_elements(public.bank_overview() -> 'stock') e where e ->> 'group' = 'A+') = 14, 'stock +2';
  assert (select count(*) from public.bank_list_donations()) = 2, 'two donations listed';
end $$;
reset role;
do $$ begin
  assert (select last_donation_date from public.donors where code = current_setting('t.dn')) = current_date, 'donor rest period restarted';
  assert exists (select 1 from public.notifications where user_id = '33333333-3333-3333-3333-333333333333' and kind = 'donation'), 'donor thanked';
end $$;
\echo donations ok

-- ---------- campaigns and notifications ----------
update public.donors set last_donation_date = current_date - 200, available = true where id in (select donor_id from public.donor_accounts where user_id = :'EN');
select set_config('request.jwt.claim.sub', :'B1', false);
set role authenticated;
do $$
declare r jsonb;
begin
  assert pg_temp.refused('select public.bank_create_campaign(''A+'', ''{}'', ''short'')') = 'invalid_message';
  assert pg_temp.refused('select public.bank_create_campaign(''A+'', ''{NOWHERE}'', ''We need A+ donors this week'')') = 'invalid_sector';
  r := public.bank_create_campaign('A+', '{G-8}', 'We are low on A+ blood. Please donate this week.');
  assert (r ->> 'audience')::int >= 1, 'someone was notified';
  assert (r ->> 'eligible')::int >= (r ->> 'audience')::int, 'eligible covers audience';
  -- The same donors are not asked again within 14 days.
  r := public.bank_create_campaign('A+', '{G-8}', 'Second reminder to A+ donors this week');
  assert (r ->> 'audience')::int = 0, 'no repeat within 14 days';
  assert (select count(*) from public.bank_list_campaigns()) = 2, 'both campaigns recorded';
end $$;
reset role;
select set_config('request.jwt.claim.sub', :'EN', false);
set role authenticated;
do $$
declare v_id uuid;
begin
  assert (select count(*) from public.my_notifications() where kind = 'campaign') = 1, 'donor got the campaign';
  assert (select title from public.my_notifications() where kind = 'campaign') like '% needs A+ donors', 'campaign title';
  select id into v_id from public.my_notifications() limit 1;
  perform public.notifications_mark_read(v_id);
  assert (select read from public.my_notifications() where id = v_id), 'marked read';
  perform public.notifications_mark_read(null);
  assert not exists (select 1 from public.my_notifications() where not read), 'all read';
end $$;
reset role;
-- Nobody reads another account's notifications.
select set_config('request.jwt.claim.sub', :'O', false);
set role authenticated;
do $$ begin assert (select count(*) from public.my_notifications()) = 0, 'other account sees none'; end $$;
reset role;
\echo campaigns ok

-- A donor asked about a request, and a seeker told of an acceptance, get notifications.
do $$
declare v_req uuid; v_donor uuid;
begin
  select id into v_req from public.blood_requests where not archived and requester_id = '11111111-1111-1111-1111-111111111111' order by created_at desc limit 1;
  select donor_id into v_donor from public.donor_accounts where user_id = '55555555-5555-5555-5555-555555555555';
  delete from public.notifications where user_id in ('55555555-5555-5555-5555-555555555555', '11111111-1111-1111-1111-111111111111');
  insert into public.request_donors (request_id, donor_id, rank, p, cost) values (v_req, v_donor, 99, 0.5, 0.5) on conflict do nothing;
  assert exists (select 1 from public.notifications where user_id = '55555555-5555-5555-5555-555555555555' and kind = 'request'), 'donor told of request';
  update public.request_donors set state = 'Accepted' where request_id = v_req and donor_id = v_donor;
  assert exists (select 1 from public.notifications where user_id = '11111111-1111-1111-1111-111111111111' and kind = 'accepted'), 'seeker told';
end $$;
\echo notifications ok

-- Leaving the bank role removes the link.
select set_config('request.jwt.claim.sub', :'A', false);
set role authenticated;
select public.admin_set_role(:'B2', 'recipient', 'Moved off bank duty');
reset role;
do $$ begin assert (select bank_id from public.profiles where id = 'bbbb2222-2222-2222-2222-222222222222') is null, 'bank link cleared'; end $$;
\echo BANK SQL CHECKS PASSED
