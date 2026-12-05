-- Blood bank portal and notifications.
--  * A blood bank staff account is tied to one bank (profiles.bank_id), set by an admin. Staff see and change only
--    that bank's stock, donations and campaigns. Everything goes through functions; the tables are closed.
--  * Stock is plain counts the bank types in, with a low-stock threshold per group. It is not a forecast.
--  * Recording a donation by a registered donor starts their rest period and adds the unit to stock.
--  * A campaign asks available, eligible donors of one blood group in chosen sectors to donate. It sends
--    an in-app notification only; donors never see each other, and nobody gets more than one campaign in 14 days.
--  * notifications is the donor's and seeker's inbox. Triggers write to it when a donor is asked and when one accepts.

alter table public.profiles add column bank_id text references public.blood_banks (id);
alter table public.profiles add constraint profiles_bank_staff_check check (bank_id is null or role = 'blood_bank');

-- Leaving the blood bank role removes the bank link.
create function public.profiles_clear_bank() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.role <> 'blood_bank' then new.bank_id := null; end if;
  return new;
end;
$$;
create trigger profiles_clear_bank before update of role on public.profiles
  for each row execute function public.profiles_clear_bank();

create table public.bank_stock (
  bank_id       text not null references public.blood_banks (id),
  blood_group   text not null check (blood_group in ('O-','O+','A-','A+','B-','B+','AB-','AB+')),
  units         int  not null default 0 check (units >= 0),
  low_threshold int  not null default 5 check (low_threshold >= 0),
  updated_at    timestamptz not null default now(),
  primary key (bank_id, blood_group)
);

create table public.bank_stock_log (
  id          uuid primary key default gen_random_uuid(),
  bank_id     text not null references public.blood_banks (id),
  blood_group text not null,
  delta       int  not null,
  units_after int  not null,
  reason      text not null,
  actor       uuid references auth.users (id),
  created_at  timestamptz not null default now()
);
create index bank_stock_log_idx on public.bank_stock_log (bank_id, created_at desc);

create table public.bank_donations (
  id          uuid primary key default gen_random_uuid(),
  bank_id     text not null references public.blood_banks (id),
  donor_id    uuid references public.donors (id),
  donor_code  text,
  blood_group text not null,
  units       int  not null default 1 check (units between 1 and 2),
  donated_on  date not null default current_date,
  recorded_by uuid references auth.users (id),
  created_at  timestamptz not null default now()
);
create index bank_donations_idx on public.bank_donations (bank_id, created_at desc);

create table public.bank_campaigns (
  id          uuid primary key default gen_random_uuid(),
  bank_id     text not null references public.blood_banks (id),
  blood_group text not null,
  sectors     text[] not null default '{}',
  message     text not null,
  audience    int  not null,
  created_by  uuid references auth.users (id),
  created_at  timestamptz not null default now()
);
create index bank_campaigns_idx on public.bank_campaigns (bank_id, created_at desc);

create table public.notifications (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users (id) on delete cascade,
  kind       text not null,
  title      text not null,
  body       text not null default '',
  link       text,
  read       boolean not null default false,
  created_at timestamptz not null default now()
);
create index notifications_user_idx on public.notifications (user_id, created_at desc);

alter table public.bank_stock enable row level security;
alter table public.bank_stock_log enable row level security;
alter table public.bank_donations enable row level security;
alter table public.bank_campaigns enable row level security;
alter table public.notifications enable row level security;
revoke all on public.bank_stock, public.bank_stock_log, public.bank_donations, public.bank_campaigns, public.notifications
  from anon, authenticated;

-- ---------- helpers ----------

create function public.my_bank_id() returns text
language sql stable security definer set search_path = '' as $$
  select bank_id from public.profiles where id = auth.uid() and role = 'blood_bank' and not suspended;
$$;

create function public.require_bank() returns text
language plpgsql stable security definer set search_path = '' as $$
declare v_bank text;
begin
  select bank_id into v_bank from public.profiles where id = auth.uid() and role = 'blood_bank' and not suspended;
  if not found then raise exception 'not_allowed' using errcode = 'P0001'; end if;
  if v_bank is null then raise exception 'no_bank_assigned' using errcode = 'P0001'; end if;
  return v_bank;
end;
$$;

create function public.notify(p_user uuid, p_kind text, p_title text, p_body text, p_link text) returns void
language sql security definer set search_path = '' as $$
  insert into public.notifications (user_id, kind, title, body, link) values (p_user, p_kind, p_title, coalesce(p_body, ''), p_link);
$$;

create function public.valid_group(p text) returns boolean
language sql immutable set search_path = '' as $$
  select p in ('O-','O+','A-','A+','B-','B+','AB-','AB+');
$$;

-- ---------- bank reads ----------

create function public.bank_overview() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_bank text := public.require_bank();
begin
  return jsonb_build_object(
    'bank', (select jsonb_build_object('id', b.id, 'name', b.name, 'sector', b.sector_id, 'kind', b.kind)
               from public.blood_banks b where b.id = v_bank),
    'stock', (select jsonb_agg(jsonb_build_object(
                'group', g.grp,
                'units', coalesce(s.units, 0),
                'lowThreshold', coalesce(s.low_threshold, 5),
                'updatedAt', s.updated_at) order by g.ord)
               from (values ('O-',1),('O+',2),('A-',3),('A+',4),('B-',5),('B+',6),('AB-',7),('AB+',8)) as g(grp, ord)
               left join public.bank_stock s on s.bank_id = v_bank and s.blood_group = g.grp),
    'donations30d', (select coalesce(sum(units), 0) from public.bank_donations
                      where bank_id = v_bank and created_at > now() - interval '30 days'),
    'campaigns30d', (select count(*) from public.bank_campaigns
                      where bank_id = v_bank and created_at > now() - interval '30 days'));
end;
$$;

create function public.bank_stock_history(p_group text default null)
returns table (id uuid, blood_group text, delta int, units_after int, reason text, created_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare v_bank text := public.require_bank();
begin
  return query
    select l.id, l.blood_group, l.delta, l.units_after, l.reason, l.created_at
      from public.bank_stock_log l
     where l.bank_id = v_bank and (p_group is null or l.blood_group = p_group)
     order by l.created_at desc limit 50;
end;
$$;

create function public.bank_list_donations()
returns table (id uuid, donor_code text, blood_group text, units int, donated_on date, created_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare v_bank text := public.require_bank();
begin
  return query
    select d.id, d.donor_code, d.blood_group, d.units, d.donated_on, d.created_at
      from public.bank_donations d where d.bank_id = v_bank order by d.created_at desc limit 50;
end;
$$;

create function public.bank_list_campaigns()
returns table (id uuid, blood_group text, sectors text[], message text, audience int, created_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare v_bank text := public.require_bank();
begin
  return query
    select c.id, c.blood_group, c.sectors, c.message, c.audience, c.created_at
      from public.bank_campaigns c where c.bank_id = v_bank order by c.created_at desc limit 30;
end;
$$;

-- Other active banks, read only. Inter-bank requests are a later module.
create function public.bank_partners()
returns table (id text, name text, sector text, kind text)
language plpgsql stable security definer set search_path = '' as $$
declare v_bank text := public.require_bank();
begin
  return query select b.id, b.name, b.sector_id, b.kind from public.blood_banks b where b.active and b.id <> v_bank order by b.name;
end;
$$;

-- ---------- bank writes ----------

create function public.bank_set_stock(p_group text, p_units int, p_reason text default '') returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_bank text := public.require_bank();
  v_old int;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  if not public.valid_group(p_group) then raise exception 'invalid_group' using errcode = 'P0001'; end if;
  if p_units is null or p_units < 0 or p_units > 10000 then raise exception 'invalid_units' using errcode = 'P0001'; end if;
  if char_length(v_reason) > 200 then raise exception 'invalid_reason' using errcode = 'P0001'; end if;
  if v_reason = '' then v_reason := 'Stock count'; end if;
  insert into public.bank_stock (bank_id, blood_group) values (v_bank, p_group) on conflict do nothing;
  select units into v_old from public.bank_stock where bank_id = v_bank and blood_group = p_group for update;
  if v_old = p_units then return; end if;
  update public.bank_stock set units = p_units, updated_at = now() where bank_id = v_bank and blood_group = p_group;
  insert into public.bank_stock_log (bank_id, blood_group, delta, units_after, reason, actor)
  values (v_bank, p_group, p_units - v_old, p_units, v_reason, auth.uid());
end;
$$;

create function public.bank_set_threshold(p_group text, p_threshold int) returns void
language plpgsql security definer set search_path = '' as $$
declare v_bank text := public.require_bank();
begin
  if not public.valid_group(p_group) then raise exception 'invalid_group' using errcode = 'P0001'; end if;
  if p_threshold is null or p_threshold < 0 or p_threshold > 1000 then raise exception 'invalid_units' using errcode = 'P0001'; end if;
  insert into public.bank_stock (bank_id, blood_group, low_threshold) values (v_bank, p_group, p_threshold)
  on conflict (bank_id, blood_group) do update set low_threshold = excluded.low_threshold, updated_at = now();
end;
$$;

-- A donation at this bank. With a donor code the donor must be of that group and past the 90-day rest period; the
-- donor's rest period then restarts and they get a thank-you. Without a code it is a walk-in donor and only stock changes.
create function public.bank_record_donation(p_donor_code text, p_group text, p_units int default 1) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_bank text := public.require_bank();
  v_code text := upper(btrim(coalesce(p_donor_code, '')));
  d public.donors%rowtype;
  v_name text;
  v_old int;
  v_user uuid;
begin
  if not public.valid_group(p_group) then raise exception 'invalid_group' using errcode = 'P0001'; end if;
  if p_units is null or p_units not between 1 and 2 then raise exception 'invalid_units' using errcode = 'P0001'; end if;
  if v_code <> '' then
    select * into d from public.donors where code = v_code for update;
    if not found then raise exception 'no_such_record' using errcode = 'P0001'; end if;
    if d.blood_group <> p_group then raise exception 'group_mismatch' using errcode = 'P0001'; end if;
    if d.last_donation_date > current_date - 90 then raise exception 'not_eligible' using errcode = 'P0001'; end if;
    update public.donors set last_donation_date = current_date where id = d.id;
    select user_id into v_user from public.donor_accounts where donor_id = d.id;
    select name into v_name from public.blood_banks where id = v_bank;
    if v_user is not null then
      perform public.notify(v_user, 'donation', 'Thank you for donating',
        'Your donation at ' || v_name || ' was recorded. You can donate again after ' || to_char(current_date + 90, 'DD Mon YYYY') || '.', '/donor');
    end if;
  end if;
  insert into public.bank_donations (bank_id, donor_id, donor_code, blood_group, units, recorded_by)
  values (v_bank, d.id, nullif(v_code, ''), p_group, p_units, auth.uid());
  insert into public.bank_stock (bank_id, blood_group) values (v_bank, p_group) on conflict do nothing;
  select units into v_old from public.bank_stock where bank_id = v_bank and blood_group = p_group for update;
  update public.bank_stock set units = v_old + p_units, updated_at = now() where bank_id = v_bank and blood_group = p_group;
  insert into public.bank_stock_log (bank_id, blood_group, delta, units_after, reason, actor)
  values (v_bank, p_group, p_units, v_old + p_units, 'Donation' || case when v_code <> '' then ' by ' || v_code else ' (walk-in)' end, auth.uid());
end;
$$;

-- Returns how many donors were notified. At most five campaigns a day per bank.
create function public.bank_create_campaign(p_group text, p_sectors text[], p_message text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_bank text := public.require_bank();
  v_name text;
  v_msg text := btrim(coalesce(p_message, ''));
  v_sectors text[] := coalesce(p_sectors, '{}');
  v_audience int := 0;
  v_eligible int := 0;
  v_id uuid;
begin
  if not public.valid_group(p_group) then raise exception 'invalid_group' using errcode = 'P0001'; end if;
  if char_length(v_msg) not between 10 and 300 then raise exception 'invalid_message' using errcode = 'P0001'; end if;
  if exists (select 1 from unnest(v_sectors) s where not exists (select 1 from public.sectors where id = s)) then
    raise exception 'invalid_sector' using errcode = 'P0001';
  end if;
  if (select count(*) from public.bank_campaigns where bank_id = v_bank and created_at > now() - interval '1 day') >= 5 then
    raise exception 'rate_limited' using errcode = 'P0001';
  end if;
  select name into v_name from public.blood_banks where id = v_bank;

  select count(*) into v_eligible
    from public.donors d
   where d.blood_group = p_group and d.available and d.held_by is null
     and d.last_donation_date <= current_date - 90
     and (cardinality(v_sectors) = 0 or d.sector_id = any (v_sectors));

  insert into public.bank_campaigns (bank_id, blood_group, sectors, message, audience, created_by)
  values (v_bank, p_group, v_sectors, v_msg, 0, auth.uid()) returning id into v_id;

  with targets as (
    select a.user_id
      from public.donors d join public.donor_accounts a on a.donor_id = d.id
     where d.blood_group = p_group and d.available and d.held_by is null
       and d.last_donation_date <= current_date - 90
       and (cardinality(v_sectors) = 0 or d.sector_id = any (v_sectors))
       and not exists (select 1 from public.notifications n
                        where n.user_id = a.user_id and n.kind = 'campaign' and n.created_at > now() - interval '14 days')
  ), sent as (
    insert into public.notifications (user_id, kind, title, body, link)
    select user_id, 'campaign', v_name || ' needs ' || p_group || ' donors', v_msg, '/donor' from targets
    returning 1
  )
  select count(*) into v_audience from sent;

  update public.bank_campaigns set audience = v_audience where id = v_id;
  return jsonb_build_object('id', v_id, 'audience', v_audience, 'eligible', v_eligible);
end;
$$;

-- ---------- notifications ----------

create function public.my_notifications()
returns table (id uuid, kind text, title text, body text, link text, read boolean, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select n.id, n.kind, n.title, n.body, n.link, n.read, n.created_at
    from public.notifications n where n.user_id = auth.uid() order by n.created_at desc limit 50;
$$;

-- With an id, marks that notification read; with null, all of the caller's.
create function public.notifications_mark_read(p_id uuid default null) returns void
language sql security definer set search_path = '' as $$
  update public.notifications set read = true where user_id = auth.uid() and (p_id is null or id = p_id);
$$;

-- A donor is asked about a request.
create function public.notify_donor_asked() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_user uuid; r public.blood_requests%rowtype;
begin
  if new.state <> 'Sent' then return new; end if;
  select user_id into v_user from public.donor_accounts where donor_id = new.donor_id;
  if v_user is null then return new; end if;
  select * into r from public.blood_requests where id = new.request_id;
  perform public.notify(v_user, 'request', 'Someone needs your blood group',
    r.recipient_group || ' needed in ' || r.sector_id || ' (' || r.urgency || '). Open the app to accept or decline.', '/donor');
  return new;
end;
$$;
create trigger request_donors_notify_asked after insert on public.request_donors
  for each row execute function public.notify_donor_asked();

-- A donor accepts: tell the seeker.
create function public.notify_seeker_accepted() returns trigger
language plpgsql security definer set search_path = '' as $$
declare r public.blood_requests%rowtype;
begin
  if new.state = 'Accepted' and old.state is distinct from 'Accepted' then
    select * into r from public.blood_requests where id = new.request_id;
    perform public.notify(r.requester_id, 'accepted', 'A donor accepted your request',
      'A donor accepted request ' || r.code || '. Open it to see the details.', '/recipient/requests/' || r.id);
  end if;
  return new;
end;
$$;
create trigger request_donors_notify_accepted after update of state on public.request_donors
  for each row execute function public.notify_seeker_accepted();

-- ---------- admin: bank staff ----------

create function public.admin_list_bank_staff()
returns table (user_id uuid, email text, full_name text, bank_id text, suspended boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_admin();
  return query
    select p.id, u.email::text, p.full_name, p.bank_id, p.suspended
      from public.profiles p join auth.users u on u.id = p.id
     where p.role = 'blood_bank' order by p.full_name;
end;
$$;

-- Makes an existing non-donor account staff of one bank (or moves them). Never an admin, and never yourself.
create function public.admin_set_bank_staff(p_user uuid, p_bank text, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_old text;
  v_note text := btrim(coalesce(p_note, ''));
begin
  perform public.require_admin();
  if char_length(v_note) not between 5 and 300 then raise exception 'admin_note_required' using errcode = 'P0001'; end if;
  if p_user = auth.uid() then raise exception 'own_account' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.blood_banks where id = p_bank) then raise exception 'no_such_record' using errcode = 'P0001'; end if;
  select role into v_old from public.profiles where id = p_user for update;
  if not found then raise exception 'no_such_record' using errcode = 'P0001'; end if;
  if v_old = 'donor' then raise exception 'donor_account' using errcode = 'P0001'; end if;
  if v_old = 'admin' then raise exception 'admin_account' using errcode = 'P0001'; end if;
  update public.profiles set role = 'blood_bank' where id = p_user;
  update public.profiles set bank_id = p_bank where id = p_user;
  perform public.log_admin('set-bank-staff', 'user', p_user::text, jsonb_build_object('bank', p_bank, 'from', v_old, 'note', v_note));
end;
$$;

revoke all on function public.my_bank_id(), public.require_bank(), public.notify(uuid, text, text, text, text), public.valid_group(text),
  public.bank_overview(), public.bank_stock_history(text), public.bank_list_donations(), public.bank_list_campaigns(), public.bank_partners(),
  public.bank_set_stock(text, int, text), public.bank_set_threshold(text, int), public.bank_record_donation(text, text, int),
  public.bank_create_campaign(text, text[], text), public.my_notifications(), public.notifications_mark_read(uuid),
  public.admin_list_bank_staff(), public.admin_set_bank_staff(uuid, text, text)
  from public, anon;
grant execute on function public.bank_overview(), public.bank_stock_history(text), public.bank_list_donations(), public.bank_list_campaigns(),
  public.bank_partners(), public.bank_set_stock(text, int, text), public.bank_set_threshold(text, int),
  public.bank_record_donation(text, text, int), public.bank_create_campaign(text, text[], text),
  public.my_notifications(), public.notifications_mark_read(uuid), public.admin_list_bank_staff(), public.admin_set_bank_staff(uuid, text, text)
  to authenticated;
