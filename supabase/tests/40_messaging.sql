\set ON_ERROR_STOP 1
\set QUIET 1
-- Messaging. Runs after 30_bank.sql. In 30_bank, donor EN (55555555…) was asked about and accepted the newest request of R (1111…).
\set R '11111111-1111-1111-1111-111111111111'
\set O '22222222-2222-2222-2222-222222222222'
\set DN '33333333-3333-3333-3333-333333333333'
\set EN '55555555-5555-5555-5555-555555555555'
\set B1 'bbbb1111-1111-1111-1111-111111111111'

create function pg_temp.refused(p_sql text) returns text language plpgsql as $$
begin execute p_sql; return 'allowed'; exception when sqlstate 'P0001' then return sqlerrm; end $$;
grant execute on function pg_temp.refused(text) to authenticated;

select rd.id as conv from public.request_donors rd join public.donor_accounts a on a.donor_id = rd.donor_id
 where a.user_id = :'EN' and rd.state = 'Accepted' order by rd.responded_at desc nulls last limit 1 \gset
select set_config('t.conv', :'conv', false);
-- Earlier checks may have closed the request; this one needs it open.
update public.blood_requests set status = 'Confirmed' where id = (select request_id from public.request_donors where id = :'conv');

-- A stranger, an unrelated donor and a bank account cannot read or write it.
select set_config('request.jwt.claim.sub', :'O', false);
set role authenticated;
do $$ begin
  assert pg_temp.refused(format('select * from public.list_messages(%L)', current_setting('t.conv'))) = 'not_allowed', 'stranger read';
  assert pg_temp.refused(format('select public.send_message(%L, %L)', current_setting('t.conv'), 'hello there')) = 'not_allowed', 'stranger write';
  assert (select count(*) from public.my_conversations()) = 0, 'stranger lists none';
end $$;
reset role;
select set_config('request.jwt.claim.sub', :'DN', false);
set role authenticated;
do $$ begin assert pg_temp.refused(format('select * from public.list_messages(%L)', current_setting('t.conv'))) = 'not_allowed', 'other donor read'; end $$;
reset role;
select set_config('request.jwt.claim.sub', :'B1', false);
set role authenticated;
do $$ begin assert pg_temp.refused(format('select public.send_message(%L, %L)', current_setting('t.conv'), 'hello there')) = 'not_allowed', 'bank write'; end $$;
do $$ begin begin perform * from public.messages; assert false, 'direct read'; exception when insufficient_privilege then null; end; end $$;
reset role;
\echo access ok

-- The donor and the seeker talk.
select set_config('request.jwt.claim.sub', :'EN', false);
set role authenticated;
do $$ begin
  assert pg_temp.refused(format('select public.send_message(%L, %L)', current_setting('t.conv'), '   ')) = 'invalid_message_length', 'empty';
  assert pg_temp.refused(format('select public.send_message(%L, %L)', current_setting('t.conv'), repeat('x', 501))) = 'invalid_message_length', 'long';
end $$;
select public.send_message(:'conv', 'I can come at 4 pm today.');
do $$ begin
  assert (select count(*) from public.my_conversations()) = 1, 'donor lists one';
  assert (select other_name from public.my_conversations()) = 'Rae', 'seeker first name only';
end $$;
reset role;
select set_config('request.jwt.claim.sub', :'R', false);
set role authenticated;
do $$ begin
  assert (select count(*) from public.list_messages(current_setting('t.conv')::uuid)) = 1, 'seeker reads';
  assert not (select mine from public.list_messages(current_setting('t.conv')::uuid)), 'not mine';
  assert (select other_name from public.my_conversations() where id = current_setting('t.conv')::uuid) ~ '^Eli \(D-[0-9]+\)$', 'donor first name and code only';
  assert (select last_message from public.my_conversations() where id = current_setting('t.conv')::uuid) = 'I can come at 4 pm today.';
end $$;
select public.send_message(:'conv', 'Thank you, see you at 4.');
do $$ begin assert (select count(*) from public.list_messages(current_setting('t.conv')::uuid)) = 2, 'two messages'; end $$;
reset role;
do $$ begin
  assert exists (select 1 from public.notifications where user_id = '11111111-1111-1111-1111-111111111111' and kind = 'message'), 'seeker told';
  assert exists (select 1 from public.notifications where user_id = '55555555-5555-5555-5555-555555555555' and kind = 'message'), 'donor told';
end $$;
\echo conversation ok

-- Rate limit, then closing.
do $$ begin
  insert into public.messages (request_donor_id, sender_id, body)
  select current_setting('t.conv')::uuid, '11111111-1111-1111-1111-111111111111', 'filler ' || g from generate_series(1, 30) g;
end $$;
select set_config('request.jwt.claim.sub', :'R', false);
set role authenticated;
do $$ begin assert pg_temp.refused(format('select public.send_message(%L, %L)', current_setting('t.conv'), 'one too many')) = 'rate_limited'; end $$;
reset role;
update public.request_donors set state = 'Donated' where id = :'conv';
select set_config('request.jwt.claim.sub', :'EN', false);
set role authenticated;
do $$ begin
  assert pg_temp.refused(format('select public.send_message(%L, %L)', current_setting('t.conv'), 'after donation')) = 'conversation_closed', 'closed after donation';
  assert (select count(*) from public.list_messages(current_setting('t.conv')::uuid)) = 32, 'history still readable';
end $$;
reset role;
\echo MESSAGING SQL CHECKS PASSED
