-- A recipient could read every row of the donor table directly. The app gets the pool through donor_pool(), so a
-- recipient now sees a donor row only when that donor was asked about one of their own requests.
alter policy "demo read" on public.donors to authenticated using (
  exists (
    select 1
      from public.request_donors rd
      join public.blood_requests r on r.id = rd.request_id
     where rd.donor_id = donors.id and r.requester_id = auth.uid()
  )
);
