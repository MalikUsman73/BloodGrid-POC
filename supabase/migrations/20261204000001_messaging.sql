-- Messaging between a seeker and a donor who accepted their request.
--  * A conversation is one request_donors row. It exists for the two people on it and only once the donor accepted:
--    the donor (through donor_accounts) and the seeker (blood_requests.requester_id). Nobody else can read or write it.
--  * Sending is allowed while the donor's state is Accepted and the request is not cancelled; reading stays open
--    after a donation or a no-show, so either side can look back.
--  * Each side sees the other's first name only. 500 characters a message, 30 messages an hour per sender per conversation.
--  * The other person gets an in-app notification.

create table public.messages (
  id               uuid primary key default gen_random_uuid(),
  request_donor_id uuid not null references public.request_donors (id) on delete cascade,
  sender_id        uuid not null references auth.users (id),
  body             text not null check (char_length(body) between 1 and 500),
  created_at       timestamptz not null default now()
);
create index messages_conversation_idx on public.messages (request_donor_id, created_at);
alter table public.messages enable row level security;
revoke all on public.messages from anon, authenticated;

-- Who may use a conversation, and who the other side is. Returns nothing unless the caller is one of the two
-- people and the donor has accepted.
create function public.conversation_parties(p_request_donor uuid)
returns table (donor_user uuid, seeker_user uuid, state text, request_status text, request_code text, request_id uuid)
language sql stable security definer set search_path = '' as $$
  select a.user_id, r.requester_id, rd.state, r.status, r.code, r.id
    from public.request_donors rd
    join public.blood_requests r on r.id = rd.request_id
    join public.donor_accounts a on a.donor_id = rd.donor_id
   where rd.id = p_request_donor
     and rd.state in ('Accepted', 'Donated', 'No show')
     and (a.user_id = auth.uid() or r.requester_id = auth.uid());
$$;

create function public.first_name(p_user uuid) returns text
language sql stable security definer set search_path = '' as $$
  select split_part(full_name, ' ', 1) from public.profiles where id = p_user;
$$;

create function public.my_conversations()
returns table (id uuid, request_code text, other_name text, blood_group text, open boolean,
               last_message text, last_at timestamptz, last_mine boolean)
language sql stable security definer set search_path = '' as $$
  select rd.id, r.code,
         public.first_name(case when a.user_id = auth.uid() then r.requester_id else a.user_id end),
         r.recipient_group,
         rd.state = 'Accepted' and r.status <> 'Cancelled',
         m.body, m.created_at, m.sender_id = auth.uid()
    from public.request_donors rd
    join public.blood_requests r on r.id = rd.request_id and not r.archived
    join public.donor_accounts a on a.donor_id = rd.donor_id
    left join lateral (select body, created_at, sender_id from public.messages where request_donor_id = rd.id
                        order by created_at desc limit 1) m on true
   where rd.state in ('Accepted', 'Donated', 'No show')
     and (a.user_id = auth.uid() or r.requester_id = auth.uid())
   order by coalesce(m.created_at, rd.responded_at) desc nulls last;
$$;

create function public.list_messages(p_request_donor uuid)
returns table (id uuid, mine boolean, body text, created_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.conversation_parties(p_request_donor)) then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  return query
    select m.id, m.sender_id = auth.uid(), m.body, m.created_at
      from public.messages m where m.request_donor_id = p_request_donor order by m.created_at limit 500;
end;
$$;

create function public.send_message(p_request_donor uuid, p_body text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  c record;
  v_body text := btrim(coalesce(p_body, ''));
  v_other uuid;
begin
  select * into c from public.conversation_parties(p_request_donor);
  if not found then raise exception 'not_allowed' using errcode = 'P0001'; end if;
  if c.state <> 'Accepted' or c.request_status = 'Cancelled' then raise exception 'conversation_closed' using errcode = 'P0001'; end if;
  if char_length(v_body) not between 1 and 500 then raise exception 'invalid_message_length' using errcode = 'P0001'; end if;
  if (select count(*) from public.messages where request_donor_id = p_request_donor and sender_id = auth.uid()
        and created_at > now() - interval '1 hour') >= 30 then
    raise exception 'rate_limited' using errcode = 'P0001';
  end if;
  insert into public.messages (request_donor_id, sender_id, body) values (p_request_donor, auth.uid(), v_body);
  v_other := case when c.donor_user = auth.uid() then c.seeker_user else c.donor_user end;
  perform public.notify(v_other, 'message', 'New message from ' || public.first_name(auth.uid()),
    left(v_body, 120), case when v_other = c.donor_user then '/donor/messages/' else '/recipient/messages/' end || p_request_donor);
end;
$$;

revoke all on function public.conversation_parties(uuid), public.first_name(uuid), public.my_conversations(),
  public.list_messages(uuid), public.send_message(uuid, text) from public, anon;
grant execute on function public.my_conversations(), public.list_messages(uuid), public.send_message(uuid, text) to authenticated;
