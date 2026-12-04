-- Your data, in your hands: a full export, and closing your own account.
--  * export_my_data returns everything BloodGrid holds about the caller as one JSON document. It never includes
--    other people's data, the system's risk scores or review notes, or the contact details of anyone else.
--  * close_my_account (donor and recipient accounts only) closes open requests, takes the donor out of the pool,
--    deletes the caller's notifications and messages, removes their name and email, and bans sign-in. Request,
--    patient and report records stay for the safety audit but no longer carry a name or an email.
--    Staff accounts are removed by an administrator.

create function public.export_my_data() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_donor uuid;
begin
  if v_uid is null then raise exception 'not_allowed' using errcode = 'P0001'; end if;
  select donor_id into v_donor from public.donor_accounts where user_id = v_uid;
  return jsonb_build_object(
    'exportedAt', now(),
    'account', (select jsonb_build_object('id', p.id, 'email', u.email, 'fullName', p.full_name, 'role', p.role, 'createdAt', p.created_at)
                  from public.profiles p join auth.users u on u.id = p.id where p.id = v_uid),
    'donor', (select to_jsonb(d) - 'held_by' - 'base_accepted' - 'base_received' - 'base_contacts' from public.donors d where d.id = v_donor),
    'offers', coalesce((select jsonb_agg(jsonb_build_object('request', r.code, 'state', rd.state, 'askedAt', rd.responded_at) order by r.created_at)
                          from public.request_donors rd join public.blood_requests r on r.id = rd.request_id where rd.donor_id = v_donor), '[]'),
    'patients', coalesce((select jsonb_agg(to_jsonb(p) - 'owner_id' order by p.created_at) from public.patients p where p.owner_id = v_uid), '[]'),
    'requests', coalesce((select jsonb_agg(jsonb_build_object('code', r.code, 'bloodGroup', r.recipient_group, 'units', r.units, 'urgency', r.urgency,
                            'sector', r.sector_id, 'status', r.status, 'createdAt', r.created_at) order by r.created_at)
                            from public.blood_requests r where r.requester_id = v_uid), '[]'),
    'reportsYouFiled', coalesce((select jsonb_agg(jsonb_build_object('kind', x.kind, 'note', x.note, 'createdAt', x.created_at) order by x.created_at)
                                   from public.reports x where x.raiser_id = v_uid), '[]'),
    'messagesYouSent', coalesce((select jsonb_agg(jsonb_build_object('body', m.body, 'createdAt', m.created_at) order by m.created_at)
                                   from public.messages m where m.sender_id = v_uid), '[]'),
    'notifications', coalesce((select jsonb_agg(jsonb_build_object('title', n.title, 'body', n.body, 'createdAt', n.created_at) order by n.created_at)
                                 from public.notifications n where n.user_id = v_uid), '[]'));
end;
$$;

create function public.close_my_account(p_confirm text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_role text;
  v_req uuid;
begin
  if v_uid is null then raise exception 'not_allowed' using errcode = 'P0001'; end if;
  if p_confirm is distinct from 'CLOSE' then raise exception 'confirmation_required' using errcode = 'P0001'; end if;
  select role into v_role from public.profiles where id = v_uid for update;
  if not found then raise exception 'not_allowed' using errcode = 'P0001'; end if;
  if v_role not in ('donor', 'recipient') then raise exception 'staff_account' using errcode = 'P0001'; end if;

  for v_req in select id from public.blood_requests
                where requester_id = v_uid and not archived and status in ('Awaiting response', 'Unfilled') loop
    perform public.close_request(v_req);
  end loop;
  update public.donors set available = false
   where id in (select donor_id from public.donor_accounts where user_id = v_uid);
  delete from public.donor_accounts where user_id = v_uid;
  delete from public.notifications where user_id = v_uid;
  delete from public.messages where sender_id = v_uid;
  update public.patients set full_name = 'Removed' where owner_id = v_uid;
  update public.profiles set full_name = 'Closed account', suspended = true where id = v_uid;
  update auth.users set email = 'closed-' || id::text || '@closed.invalid', raw_user_meta_data = '{}', banned_until = 'infinity'::timestamptz
   where id = v_uid;
end;
$$;

revoke all on function public.export_my_data(), public.close_my_account(text) from public, anon;
grant execute on function public.export_my_data(), public.close_my_account(text) to authenticated;
