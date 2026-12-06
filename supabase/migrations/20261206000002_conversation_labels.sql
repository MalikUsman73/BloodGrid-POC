-- A recipient with several donors on one request saw every conversation under the same first name.
-- Show the donor's code beside the first name for the recipient; the donor still sees only the recipient's first name.
create or replace function public.my_conversations()
returns table (id uuid, request_code text, other_name text, blood_group text, open boolean,
               last_message text, last_at timestamptz, last_mine boolean)
language sql stable security definer set search_path = '' as $$
  select rd.id, r.code,
         case when a.user_id = auth.uid() then public.first_name(r.requester_id)
              else public.first_name(a.user_id) || ' (' || d.code || ')' end,
         r.recipient_group,
         rd.state = 'Accepted' and r.status <> 'Cancelled',
         m.body, m.created_at, m.sender_id = auth.uid()
    from public.request_donors rd
    join public.blood_requests r on r.id = rd.request_id and not r.archived
    join public.donor_accounts a on a.donor_id = rd.donor_id
    join public.donors d on d.id = rd.donor_id
    left join lateral (select body, created_at, sender_id from public.messages where request_donor_id = rd.id
                        order by created_at desc limit 1) m on true
   where rd.state in ('Accepted', 'Donated', 'No show')
     and (a.user_id = auth.uid() or r.requester_id = auth.uid())
   order by coalesce(m.created_at, rd.responded_at) desc nulls last;
$$;
