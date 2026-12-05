-- Admin portal: an admin role, read functions for the whole system, and the few writes an administrator
-- needs (change a staff role, flag or suspend an account, cancel a request, manage blood banks and donor
-- availability). Admin accounts are made by the project owner in SQL, never by sign-up. Every admin write
-- is recorded in admin_actions. Admins can also decide review cases, so is_reviewer() includes them.

alter table public.profiles drop constraint profiles_role_check;
alter table public.profiles add constraint profiles_role_check
  check (role in ('donor','recipient','blood_bank','reviewer','admin'));

-- A suspended account cannot sign in or refresh its session (see admin_set_suspended).
alter table public.profiles add column suspended boolean not null default false;

-- Blood banks can be switched off without deleting them. Seekers are only shown active ones.
alter table public.blood_banks add column active boolean not null default true;

create table public.admin_actions (
  id          uuid primary key default gen_random_uuid(),
  admin_id    uuid not null references auth.users (id),
  action      text not null,
  target_type text not null,
  target_id   text not null,
  detail      jsonb not null default '{}',
  created_at  timestamptz not null default now()
);
create index admin_actions_created_idx on public.admin_actions (created_at desc);
alter table public.admin_actions enable row level security;
revoke all on public.admin_actions from anon, authenticated;

-- ---------- helpers ----------

create function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin' and not suspended);
$$;

create or replace function public.is_reviewer() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role in ('reviewer','admin') and not suspended);
$$;

create function public.require_admin() returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'not_allowed' using errcode = 'P0001'; end if;
end;
$$;

create function public.log_admin(p_action text, p_type text, p_target text, p_detail jsonb default '{}') returns void
language sql security definer set search_path = '' as $$
  insert into public.admin_actions (admin_id, action, target_type, target_id, detail)
  values (auth.uid(), p_action, p_type, p_target, coalesce(p_detail, '{}'));
$$;

-- ---------- reads ----------

create function public.admin_overview() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_admin();
  return jsonb_build_object(
    'users', jsonb_build_object(
      'total',     (select count(*) from public.profiles),
      'donor',     (select count(*) from public.profiles where role = 'donor'),
      'recipient', (select count(*) from public.profiles where role = 'recipient'),
      'blood_bank',(select count(*) from public.profiles where role = 'blood_bank'),
      'reviewer',  (select count(*) from public.profiles where role = 'reviewer'),
      'admin',     (select count(*) from public.profiles where role = 'admin'),
      'flagged',   (select count(*) from public.profiles where flagged),
      'suspended', (select count(*) from public.profiles where suspended)),
    'donors', jsonb_build_object(
      'total',     (select count(*) from public.donors),
      'available', (select count(*) from public.donors where available),
      'held',      (select count(*) from public.donors where held_by is not null)),
    'requests', jsonb_build_object(
      'total',     (select count(*) from public.blood_requests where not archived),
      'awaiting',  (select count(*) from public.blood_requests where not archived and status = 'Awaiting response'),
      'confirmed', (select count(*) from public.blood_requests where not archived and status = 'Confirmed'),
      'unfilled',  (select count(*) from public.blood_requests where not archived and status = 'Unfilled'),
      'cancelled', (select count(*) from public.blood_requests where not archived and status = 'Cancelled'),
      'in_review', (select count(*) from public.blood_requests where not archived and verification = 'Review'),
      'rejected',  (select count(*) from public.blood_requests where not archived and verification = 'Rejected'),
      'last_7_days', (select count(*) from public.blood_requests where not archived and created_at > now() - interval '7 days')),
    'review', jsonb_build_object(
      'open',    (select count(*) from public.review_cases where status = 'Open'),
      'decided', (select count(*) from public.review_cases where status <> 'Open')),
    'reports_last_7_days', (select count(*) from public.reports where created_at > now() - interval '7 days'),
    'banks', jsonb_build_object(
      'total',  (select count(*) from public.blood_banks),
      'active', (select count(*) from public.blood_banks where active))
  );
end;
$$;

create function public.admin_list_users()
returns table (id uuid, email text, full_name text, role text, flagged boolean, suspended boolean,
               created_at timestamptz, requests bigint, donor_code text)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_admin();
  return query
    select p.id, u.email::text, p.full_name, p.role, p.flagged, p.suspended, p.created_at,
           (select count(*) from public.blood_requests q where q.requester_id = p.id and not q.archived),
           (select d.code from public.donor_accounts a join public.donors d on d.id = a.donor_id where a.user_id = p.id)
      from public.profiles p join auth.users u on u.id = p.id
     order by p.created_at desc;
end;
$$;

create function public.admin_list_requests()
returns table (id uuid, code text, recipient_group text, units int, urgency text, sector text, status text,
               verification text, risk_score int, review_status text, round int, k int, created_at timestamptz,
               requester_id uuid, requester_name text)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_admin();
  return query
    select r.id, r.code, r.recipient_group, r.units, r.urgency, r.sector_id, r.status, r.verification, r.risk_score,
           r.review_status, r.round, r.k, r.created_at, r.requester_id, coalesce(p.full_name, '')
      from public.blood_requests r left join public.profiles p on p.id = r.requester_id
     where not r.archived
     order by r.created_at desc
     limit 500;
end;
$$;

create function public.admin_list_donors()
returns table (id uuid, code text, blood_group text, sector text, last_donation_date date, available boolean,
               accepted int, received int, contacts_30d int, on_hold boolean, has_account boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_admin();
  return query
    select d.id, d.code, d.blood_group, d.sector_id, d.last_donation_date, d.available, d.accepted_count, d.received_count,
           public.contacts_30(d.id), d.held_by is not null,
           exists (select 1 from public.donor_accounts a where a.donor_id = d.id)
      from public.donors d
     order by d.code;
end;
$$;

create function public.admin_list_reports()
returns table (id uuid, request_id uuid, request_code text, kind text, note text, created_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_admin();
  -- The donor who reported is never named, as everywhere else.
  return query
    select x.id, x.request_id, r.code, x.kind, x.note, x.created_at
      from public.reports x join public.blood_requests r on r.id = x.request_id
     order by x.created_at desc
     limit 500;
end;
$$;

create function public.admin_list_match_audit()
returns table (id uuid, request_code text, algorithm text, engine_version text, pool_size int, eligible_size int,
               front_size int, evaluated int, shortlisted boolean, created_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_admin();
  return query
    select a.id, r.code, a.algorithm, a.engine_version, a.pool_size, a.eligible_size, a.front_size, a.evaluated, a.shortlisted, a.created_at
      from public.match_audit a join public.blood_requests r on r.id = a.request_id
     order by a.created_at desc
     limit 500;
end;
$$;

create function public.admin_list_actions()
returns table (id uuid, admin_name text, action text, target_type text, target_id text, detail jsonb, created_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_admin();
  return query
    select a.id, coalesce(p.full_name, ''), a.action, a.target_type, a.target_id, a.detail, a.created_at
      from public.admin_actions a left join public.profiles p on p.id = a.admin_id
     order by a.created_at desc
     limit 500;
end;
$$;

create function public.admin_list_banks()
returns table (id text, name text, sector text, kind text, active boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_admin();
  return query select b.id, b.name, b.sector_id, b.kind, b.active from public.blood_banks b order by b.name;
end;
$$;

-- ---------- writes ----------

-- Staff roles only. A donor account is tied to a donor record, so its role is not changed here, and an
-- admin cannot change their own role (which also keeps at least one admin).
create function public.admin_set_role(p_user uuid, p_role text, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_old text;
  v_note text := btrim(coalesce(p_note, ''));
begin
  perform public.require_admin();
  if p_role not in ('recipient','blood_bank','reviewer','admin') then raise exception 'invalid_role' using errcode = 'P0001'; end if;
  if char_length(v_note) not between 5 and 300 then raise exception 'admin_note_required' using errcode = 'P0001'; end if;
  if p_user = auth.uid() then raise exception 'own_account' using errcode = 'P0001'; end if;
  select role into v_old from public.profiles where id = p_user for update;
  if not found then raise exception 'no_such_record' using errcode = 'P0001'; end if;
  if v_old = 'donor' then raise exception 'donor_account' using errcode = 'P0001'; end if;
  if v_old = p_role then return; end if;
  update public.profiles set role = p_role where id = p_user;
  perform public.log_admin('set-role', 'user', p_user::text, jsonb_build_object('from', v_old, 'to', p_role, 'note', v_note));
end;
$$;

create function public.admin_set_flagged(p_user uuid, p_flagged boolean, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_note text := btrim(coalesce(p_note, ''));
begin
  perform public.require_admin();
  if char_length(v_note) not between 5 and 300 then raise exception 'admin_note_required' using errcode = 'P0001'; end if;
  update public.profiles set flagged = p_flagged where id = p_user;
  if not found then raise exception 'no_such_record' using errcode = 'P0001'; end if;
  perform public.log_admin(case when p_flagged then 'flag' else 'unflag' end, 'user', p_user::text, jsonb_build_object('note', v_note));
end;
$$;

-- Suspending also bans the auth user, so Supabase refuses sign-in and token refresh. An access token already
-- issued stays valid until it expires (an hour by default); the role checks in the database and the app
-- treat a suspended admin or reviewer as having no role straight away. A suspended donor leaves the pool.
create function public.admin_set_suspended(p_user uuid, p_suspended boolean, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_role text;
  v_req uuid;
  v_note text := btrim(coalesce(p_note, ''));
begin
  perform public.require_admin();
  if char_length(v_note) not between 5 and 300 then raise exception 'admin_note_required' using errcode = 'P0001'; end if;
  if p_user = auth.uid() then raise exception 'own_account' using errcode = 'P0001'; end if;
  select role into v_role from public.profiles where id = p_user for update;
  if not found then raise exception 'no_such_record' using errcode = 'P0001'; end if;
  if v_role = 'admin' then raise exception 'admin_account' using errcode = 'P0001'; end if;
  update public.profiles set suspended = p_suspended where id = p_user;
  update auth.users set banned_until = case when p_suspended then 'infinity'::timestamptz else null end where id = p_user;
  if p_suspended then
    update public.donors set available = false
     where id in (select donor_id from public.donor_accounts where user_id = p_user);
    for v_req in select id from public.blood_requests
                  where requester_id = p_user and not archived and status in ('Awaiting response','Unfilled') loop
      perform public.close_request(v_req);
    end loop;
  end if;
  perform public.log_admin(case when p_suspended then 'suspend' else 'unsuspend' end, 'user', p_user::text, jsonb_build_object('note', v_note));
end;
$$;

create function public.admin_cancel_request(p_id uuid, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  r public.blood_requests%rowtype;
  v_note text := btrim(coalesce(p_note, ''));
begin
  perform public.require_admin();
  if char_length(v_note) not between 5 and 300 then raise exception 'admin_note_required' using errcode = 'P0001'; end if;
  select * into r from public.blood_requests where id = p_id and not archived for update;
  if not found then raise exception 'no_such_record' using errcode = 'P0001'; end if;
  if r.status = 'Cancelled' then raise exception 'already_closed' using errcode = 'P0001'; end if;
  if exists (select 1 from public.request_donors where request_id = p_id and state = 'Donated') then
    raise exception 'already_donated' using errcode = 'P0001';
  end if;
  perform public.close_request(p_id);
  perform public.log_admin('cancel-request', 'request', r.code, jsonb_build_object('note', v_note));
end;
$$;

create function public.admin_set_donor_available(p_id uuid, p_available boolean, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_code text;
  v_note text := btrim(coalesce(p_note, ''));
begin
  perform public.require_admin();
  if char_length(v_note) not between 5 and 300 then raise exception 'admin_note_required' using errcode = 'P0001'; end if;
  update public.donors set available = p_available where id = p_id returning code into v_code;
  if not found then raise exception 'no_such_record' using errcode = 'P0001'; end if;
  perform public.log_admin('donor-availability', 'donor', v_code, jsonb_build_object('available', p_available, 'note', v_note));
end;
$$;

create function public.admin_save_bank(p jsonb) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_id text := btrim(coalesce(p ->> 'id', ''));
  v_name text := btrim(coalesce(p ->> 'name', ''));
  v_sector text := p ->> 'sector';
  v_kind text := p ->> 'kind';
  v_active boolean := coalesce((p ->> 'active')::boolean, true);
  v_new boolean;
begin
  perform public.require_admin();
  if char_length(v_name) not between 3 and 80 then raise exception 'invalid_bank_name' using errcode = 'P0001'; end if;
  if v_kind not in ('Government','Non-profit','Hospital') then raise exception 'invalid_bank_kind' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.sectors where id = v_sector) then raise exception 'invalid_bank_sector' using errcode = 'P0001'; end if;
  if v_id = '' then
    v_id := 'BB-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));
    v_new := true;
  else
    v_new := not exists (select 1 from public.blood_banks where id = v_id);
  end if;
  insert into public.blood_banks (id, name, sector_id, kind, active) values (v_id, v_name, v_sector, v_kind, v_active)
  on conflict (id) do update set name = excluded.name, sector_id = excluded.sector_id, kind = excluded.kind, active = excluded.active;
  perform public.log_admin(case when v_new then 'add-bank' else 'update-bank' end, 'bank', v_id,
                           jsonb_build_object('name', v_name, 'sector', v_sector, 'kind', v_kind, 'active', v_active));
  return v_id;
end;
$$;

-- Seekers read banks through this, so a switched-off bank is not shown to them.
alter policy "reference" on public.blood_banks using (active or public.is_admin());

revoke all on function public.is_admin(), public.require_admin(), public.log_admin(text, text, text, jsonb),
  public.admin_overview(), public.admin_list_users(), public.admin_list_requests(), public.admin_list_donors(),
  public.admin_list_reports(), public.admin_list_match_audit(), public.admin_list_actions(), public.admin_list_banks(),
  public.admin_set_role(uuid, text, text), public.admin_set_flagged(uuid, boolean, text), public.admin_set_suspended(uuid, boolean, text),
  public.admin_cancel_request(uuid, text), public.admin_set_donor_available(uuid, boolean, text), public.admin_save_bank(jsonb)
  from public, anon;
grant execute on function public.is_admin(),
  public.admin_overview(), public.admin_list_users(), public.admin_list_requests(), public.admin_list_donors(),
  public.admin_list_reports(), public.admin_list_match_audit(), public.admin_list_actions(), public.admin_list_banks(),
  public.admin_set_role(uuid, text, text), public.admin_set_flagged(uuid, boolean, text), public.admin_set_suspended(uuid, boolean, text),
  public.admin_cancel_request(uuid, text), public.admin_set_donor_available(uuid, boolean, text), public.admin_save_bank(jsonb)
  to authenticated;
