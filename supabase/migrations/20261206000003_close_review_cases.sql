-- A request that was cancelled while held for review left its review case open, so the reviewer queue filled with
-- cases about requests that no longer exist. Closing a request now closes its open cases too.
create or replace function public.close_request(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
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
