-- Closing a request now (1) tells donors who had said yes that they no longer need to go, and (2) closes its open review
-- cases, which used to stay open and fill the reviewer queue with requests that no longer exist.
create or replace function public.close_request(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.notify(a.user_id, 'request', 'A request you accepted was cancelled',
    'Request ' || r.code || ' is closed, so you do not need to go to the hospital. Thank you for being ready to help.', '/donor')
    from public.request_donors rd
    join public.donor_accounts a on a.donor_id = rd.donor_id
    join public.blood_requests r on r.id = rd.request_id
   where rd.request_id = p_id and rd.state = 'Accepted' and r.status <> 'Cancelled';
  update public.request_donors set state = 'Stood Down', responded_at = now()
   where request_id = p_id and state in ('Sent','Accepted');
  update public.donors set held_by = null where held_by = p_id;
  update public.blood_requests set status = 'Cancelled' where id = p_id;
  update public.review_cases
     set status = 'Refused', decided_at = now(), note = 'The request was closed before a reviewer decided.'
   where request_id = p_id and status = 'Open';
  update public.blood_requests set review_status = 'Refused' where id = p_id and review_status = 'Open';
end;
$$;
