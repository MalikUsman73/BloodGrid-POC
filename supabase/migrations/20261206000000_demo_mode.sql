-- Demo mode. The seeded pool of donors has no real people behind it. With demo mode off (the default), matching
-- only considers donors who have an account, and a recipient can no longer answer on a donor's behalf.
-- To turn the demo pool back on for a presentation: update public.app_settings set value = 'on' where key = 'demo_mode';

create table if not exists public.app_settings (
  key text primary key,
  value text not null
);
alter table public.app_settings enable row level security;
revoke all on public.app_settings from anon, authenticated;
insert into public.app_settings (key, value) values ('demo_mode', 'off') on conflict (key) do nothing;

create or replace function public.demo_mode() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select value = 'on' from public.app_settings where key = 'demo_mode'), false);
$$;
revoke all on function public.demo_mode() from public, anon, authenticated;

-- A donor accepts or declines. A recipient may answer for a pool donor with no account only while demo mode is on.
create or replace function public.respond_to_request(p_request_donor uuid, p_state text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rd public.request_donors%rowtype;
  v_req public.blood_requests%rowtype;
  v_own boolean;
  v_claimed boolean;
begin
  if auth.uid() is null then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  if p_state not in ('Accepted','Declined') then
    raise exception 'invalid_state' using errcode = 'P0001';
  end if;
  perform public.sweep();

  select * into v_rd from public.request_donors where id = p_request_donor for update;
  if not found or v_rd.state <> 'Sent' then
    raise exception 'not_open' using errcode = 'P0001';
  end if;
  select * into v_req from public.blood_requests where id = v_rd.request_id for update;
  if v_req.status <> 'Awaiting response' then
    raise exception 'not_open' using errcode = 'P0001';
  end if;

  v_own := exists (select 1 from public.donor_accounts where user_id = auth.uid() and donor_id = v_rd.donor_id);
  v_claimed := exists (select 1 from public.donor_accounts where donor_id = v_rd.donor_id);
  if not v_own and not (public.demo_mode() and v_req.requester_id = auth.uid() and not v_claimed) then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;

  update public.request_donors set state = p_state, responded_at = now() where id = v_rd.id;
  if p_state = 'Accepted' then
    update public.donors set accepted_count = accepted_count + 1 where id = v_rd.donor_id;
  else
    update public.donors set held_by = null where id = v_rd.donor_id and held_by = v_req.id;
  end if;
  return public.refresh_request(v_req.id);
end;
$$;


-- The donor pool as matching sees it, with rolling contact counts and who holds each donor.
create or replace function public.donor_pool()
returns table (id uuid, code text, blood_group text, sector_id text, last_donation_date date, available boolean,
               accepted_count int, received_count int, contacts_30 int, held_by uuid, held_urgency text, held_accepted boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.profiles where profiles.id = auth.uid() and role = 'recipient') then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  return query
    select d.id, d.code, d.blood_group, d.sector_id, d.last_donation_date, d.available, d.accepted_count, d.received_count,
           public.contacts_30(d.id), d.held_by, r.urgency,
           coalesce((select rd.state = 'Accepted' from public.request_donors rd where rd.request_id = d.held_by and rd.donor_id = d.id), false)
      from public.donors d left join public.blood_requests r on r.id = d.held_by
     where public.demo_mode() or exists (select 1 from public.donor_accounts a where a.donor_id = d.id)
     order by d.code;
end;
$$;


-- Matching rounds only accept donors who are real (have an account) unless demo mode is on.
create or replace function public.record_round(p_request uuid, p_donors jsonb, p_audit jsonb) returns text
language plpgsql security definer set search_path = '' as $$
declare
  r public.blood_requests%rowtype;
  v_round int;
  v_need int;
  v_k int;
  v_ids uuid[];
  v_radius numeric;
  v_bad int;
  v_other uuid;
begin
  if not exists (select 1 from public.profiles where id = auth.uid() and role = 'recipient') then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  select * into r from public.blood_requests where id = p_request and requester_id = auth.uid() and not archived for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if r.verification = 'Review' then
    raise exception 'in_review' using errcode = 'P0001';
  end if;
  if not (r.status = 'Unfilled' or (r.status = 'Awaiting response' and r.round = 0)) then
    raise exception 'not_ready' using errcode = 'P0001';
  end if;
  v_round := r.round + 1;
  if v_round > public.max_rounds(r.urgency) then
    raise exception 'no_rounds_left' using errcode = 'P0001';
  end if;
  if jsonb_array_length(coalesce(p_donors, '[]')) = 0 then
    raise exception 'nothing_to_send' using errcode = 'P0001';
  end if;

  select r.units - count(*) filter (where state in ('Accepted','Donated')) into v_need from public.request_donors where request_id = r.id;

  select array_agg((d ->> 'donor_id')::uuid) into v_ids from jsonb_array_elements(p_donors) d;
  v_k := ceil(round((case r.urgency when 'Routine' then 1.3 when 'Urgent' then 1.6 else 2.0 end) * greatest(1, v_need), 6));
  if array_length(v_ids, 1) > v_k then
    raise exception 'too_many_donors' using errcode = 'P0001';
  end if;
  v_radius := greatest(15, (array[15, 25, 40])[least(v_round, public.max_rounds(r.urgency))]);

  perform 1 from public.donors where id = any (v_ids) for update;
  select count(*) into v_bad
    from unnest(v_ids) as want(id)
    left join public.donors d on d.id = want.id
   where d.id is null
      or not (public.demo_mode() or exists (select 1 from public.donor_accounts a where a.donor_id = d.id))
      or not public.is_compatible(r.recipient_group, d.blood_group)
      or not d.available
      or d.last_donation_date > current_date - 90
      or public.sector_km(d.sector_id, r.sector_id) > v_radius
      or public.contacts_30(d.id) >= 3
      or exists (select 1 from public.request_donors x where x.request_id = r.id and x.donor_id = d.id)
      or (d.held_by is not null and not (
            r.urgency = 'Critical'
            and d.held_by <> r.id
            and exists (select 1 from public.blood_requests h where h.id = d.held_by and h.urgency <> 'Critical')
            and exists (select 1 from public.request_donors x where x.request_id = d.held_by and x.donor_id = d.id and x.state = 'Sent')));
  if v_bad > 0 or (select count(distinct x) from unnest(v_ids) x) <> array_length(v_ids, 1) then
    raise exception 'donor_unavailable' using errcode = 'P0001';
  end if;

  -- Conflicts: a critical request takes donors a less urgent request was still waiting on.
  for v_other in
    update public.request_donors set state = 'Reassigned', responded_at = now()
     where donor_id = any (v_ids) and state = 'Sent' and request_id <> r.id
    returning request_id
  loop
    perform public.refresh_request(v_other);
  end loop;

  insert into public.request_donors (request_id, donor_id, rank, p, cost, round, sent_at)
  select r.id, (d ->> 'donor_id')::uuid, (d ->> 'rank')::int, (d ->> 'p')::numeric, (d ->> 'cost')::numeric, v_round, now()
    from jsonb_array_elements(p_donors) d;
  update public.donors set held_by = r.id, received_count = received_count + 1, contacts_last_30d = contacts_last_30d + 1
   where id = any (v_ids);
  insert into public.donor_contacts (donor_id, request_id) select x, r.id from unnest(v_ids) x;

  update public.blood_requests set round = v_round, k = k + array_length(v_ids, 1) where id = r.id;

  insert into public.match_audit
    (request_id, algorithm, engine_version, pool_hash, pool_size, eligible_size, front_size, evaluated, shortlisted, objectives)
  values (
    r.id, p_audit ->> 'algorithm', p_audit ->> 'engine_version', p_audit ->> 'pool_hash',
    (p_audit ->> 'pool_size')::int, (p_audit ->> 'eligible_size')::int, (p_audit ->> 'front_size')::int,
    (p_audit ->> 'evaluated')::int, coalesce((p_audit ->> 'shortlisted')::boolean, false), p_audit -> 'objectives'
  );

  return public.refresh_request(r.id);
end;
$$;

-- Look-alike files only reject when the typed details also match; a shared form layout is just noted.
create or replace function public.submit_request(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_pt public.patients%rowtype;
  v_rx jsonb := p -> 'prescription';
  v_reading jsonb := p -> 'reading';
  v_fields jsonb := v_reading -> 'fields';
  v_units int;
  v_urgency text := p ->> 'urgency';
  v_issued date;
  v_age int;
  v_prescribed int;
  v_pmdc text := upper(btrim(coalesce(v_rx ->> 'pmdc_number', '')));
  v_hash text := v_rx ->> 'file_hash';
  v_path text := v_rx ->> 'file_path';
  v_phash bit(64);
  v_source text := 'client';
  v_up public.prescription_uploads%rowtype;
  v_doctor public.doctors%rowtype;
  v_flags jsonb := '[]';
  v_uses int;
  v_near int;
  v_template int;
  v_recent int;
  v_doctor_accts int;
  v_score int;
  v_conf int;
  v_unread int := 0;
  v_decision text;
  v_sector text;
  v_id uuid;
  v_code text;
  v_mismatch text;
  v_appealable boolean;
begin
  if not exists (select 1 from public.profiles where id = auth.uid() and role = 'recipient') then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  select * into v_pt from public.patients where id = (p ->> 'patient_id')::uuid and owner_id = auth.uid();
  if not found then
    raise exception 'invalid:patientName:Choose one of your patients.' using errcode = 'P0001';
  end if;
  begin
    v_units := (p ->> 'units')::int;
    v_prescribed := (v_rx ->> 'units_prescribed')::int;
    v_issued := (v_rx ->> 'issued_on')::date;
  exception when others then
    raise exception 'invalid:issuedOn:Check the prescription date and units.' using errcode = 'P0001';
  end;
  if v_urgency not in ('Routine','Urgent','Critical') then
    raise exception 'invalid:units:Choose the urgency.' using errcode = 'P0001';
  end if;

  -- Blocking checks.
  if char_length(btrim(coalesce(v_rx ->> 'doctor_name', ''))) < 3 then
    raise exception 'invalid:doctorName:Enter the prescribing doctor''s name.' using errcode = 'P0001';
  end if;
  if v_pmdc !~ '^\d{4,6}-[A-Z]$' then
    raise exception 'invalid:pmdcNumber:Enter the PMDC registration number, like 12345-P.' using errcode = 'P0001';
  end if;
  if v_issued is null then
    raise exception 'invalid:issuedOn:Enter the date on the prescription.' using errcode = 'P0001';
  end if;
  v_age := current_date - v_issued;
  if v_age < 0 then
    raise exception 'invalid:issuedOn:The prescription date cannot be in the future.' using errcode = 'P0001';
  end if;
  if v_age > 30 then
    raise exception 'invalid:issuedOn:The prescription is older than 30 days. Ask the doctor for a current one.' using errcode = 'P0001';
  end if;
  if v_rx ->> 'blood_group' is distinct from v_pt.blood_group then
    raise exception 'invalid:prescriptionGroup:The prescription blood group does not match the patient record.' using errcode = 'P0001';
  end if;
  if v_prescribed is null or v_prescribed not between 1 and 10 then
    raise exception 'invalid:unitsPrescribed:Enter the units prescribed, 1 to 10.' using errcode = 'P0001';
  end if;
  if v_units is null or v_units not between 1 and 4 then
    raise exception 'invalid:units:Request 1 to 4 units.' using errcode = 'P0001';
  end if;
  if v_units > v_prescribed then
    raise exception 'invalid:units:You cannot request more units than the prescription allows.' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.hospitals where id = v_rx ->> 'hospital_id') then
    raise exception 'invalid:hospitalId:Choose the hospital on the prescription.' using errcode = 'P0001';
  end if;
  if coalesce(v_rx ->> 'file_type', '') not in ('application/pdf','image/jpeg','image/png')
     or coalesce((v_rx ->> 'file_size')::int, 0) not between 1 and 5242880
     or coalesce(v_hash, '') !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid:document:Attach a PDF, JPG or PNG file of up to 5 MB.' using errcode = 'P0001';
  end if;
  -- The file must really be in storage, in the caller's own folder.
  if v_path is null or split_part(v_path, '/', 1) <> auth.uid()::text
     or not exists (select 1 from storage.objects where bucket_id = 'prescriptions' and name = v_path) then
    raise exception 'invalid:document:The prescription file was not uploaded. Attach it again.' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.blood_requests
              where patient_id = v_pt.id and not archived and status in ('Awaiting response','Unfilled')) then
    raise exception 'invalid:duplicate:This patient already has an open request. Follow that one, or cancel it before raising another.' using errcode = 'P0001';
  end if;

  -- The hash the Edge Function computed from the stored file wins over the one the browser sent.
  select * into v_up from public.prescription_uploads where path = v_path and owner_id = auth.uid();
  if found then
    v_hash := v_up.sha256;
    v_phash := v_up.phash;
    v_source := 'server';
  else
    if coalesce(v_rx ->> 'phash', '') ~ '^[0-9a-f]{16}$' then
      v_phash := ('x' || (v_rx ->> 'phash'))::bit(64);
    end if;
    v_flags := v_flags || public.mk_flag('hash-unconfirmed', 'medium',
      'The server could not confirm the file''s fingerprint, so it relied on the one your browser sent.');
  end if;

  -- Fraud and misuse flags.
  -- A follow-up by the same account for the same patient is not reuse.
  select count(*) into v_uses
    from public.prescriptions pr join public.blood_requests br on br.id = pr.request_id
   where pr.file_hash = v_hash and (br.requester_id <> auth.uid() or br.patient_id <> v_pt.id);
  if v_uses > 0 then
    v_flags := v_flags || public.mk_flag('document-reused', 'high',
      format('The same prescription file was already used on %s other %s.', v_uses, case when v_uses = 1 then 'request' else 'requests' end));
  end if;
  if v_phash is not null then
    -- A page that looks the same AND carries the same doctor, date, group and units is the same prescription.
    -- One that only looks similar (same hospital form, other details) is a template, which is normal.
    select count(*) filter (where pr.pmdc_number = v_pmdc and pr.issued_on = v_issued
                              and pr.blood_group = v_rx ->> 'blood_group' and pr.units_prescribed = v_prescribed),
           count(*) filter (where not (pr.pmdc_number = v_pmdc and pr.issued_on = v_issued
                              and pr.blood_group = v_rx ->> 'blood_group' and pr.units_prescribed = v_prescribed))
      into v_near, v_template
      from public.prescriptions pr join public.blood_requests br on br.id = pr.request_id
     where pr.file_hash <> v_hash and pr.phash is not null and public.phash_bits(pr.phash, v_phash) <= 3
       and (br.requester_id <> auth.uid() or br.patient_id <> v_pt.id);
    if v_near > 0 then
      v_flags := v_flags || public.mk_flag('document-lookalike', 'high',
        'This prescription looks like one already used on another request, though the file is not identical.');
    elsif v_template > 0 then
      v_flags := v_flags || public.mk_flag('document-lookalike', 'medium',
        'This prescription uses the same form layout as one on another request, but the details differ.', 30);
    end if;
  end if;
  -- Says nothing about which group is on record, so it cannot be used to read another account's data.
  if exists (select 1 from public.patients where hospital_id = v_pt.hospital_id and mr_number = v_pt.mr_number and blood_group <> v_pt.blood_group) then
    v_flags := v_flags || public.mk_flag('patient-group-conflict', 'high', 'This hospital record number conflicts with a record already on file.');
  end if;
  if (select flagged from public.profiles where id = auth.uid()) then
    v_flags := v_flags || public.mk_flag('account-flagged', 'high', 'This account was flagged after a review of earlier requests.');
  end if;
  select count(*) into v_recent from public.blood_requests where requester_id = auth.uid() and created_at > now() - interval '24 hours';
  if v_recent >= 3 then
    -- Five or more earlier requests in a day is an attack, not a nuisance: the weight alone reaches the review line (60).
    v_flags := v_flags || public.mk_flag('request-burst', 'medium', format('This account raised %s requests in the last 24 hours.', v_recent),
      case when v_recent >= 5 then 60 end);
  end if;
  select count(distinct br.requester_id) into v_doctor_accts
    from public.prescriptions pr join public.blood_requests br on br.id = pr.request_id
   where pr.pmdc_number = v_pmdc and br.requester_id <> auth.uid() and br.created_at > now() - interval '24 hours';
  if v_doctor_accts >= 3 then
    v_flags := v_flags || public.mk_flag('doctor-burst', 'medium',
      format('PMDC number %s was used by %s other accounts in the last 24 hours.', v_pmdc, v_doctor_accts));
  end if;
  if v_age > 7 then
    v_flags := v_flags || public.mk_flag('stale-prescription', 'medium', format('The prescription is %s days old.', v_age));
  end if;
  select * into v_doctor from public.doctors where pmdc = v_pmdc;
  if not found then
    v_flags := v_flags || public.mk_flag('unregistered-doctor', 'medium', format('PMDC number %s is not in the doctor registry.', v_pmdc));
  else
    if not public.same_name(v_doctor.name, v_rx ->> 'doctor_name') then
      v_flags := v_flags || public.mk_flag('doctor-name-mismatch', 'medium',
        format('PMDC number %s is registered to a different doctor than the name entered.', v_doctor.pmdc));
    end if;
    if v_doctor.hospital_id <> v_rx ->> 'hospital_id' then
      v_flags := v_flags || public.mk_flag('doctor-elsewhere', 'low', format('%s is registered at another hospital.', v_doctor.name));
    end if;
  end if;
  if v_rx ->> 'hospital_id' <> v_pt.hospital_id then
    v_flags := v_flags || public.mk_flag('hospital-mismatch', 'medium', 'The prescription is from a different hospital than the patient record.');
  end if;
  if v_units >= 3 and v_urgency = 'Routine' then
    v_flags := v_flags || public.mk_flag('many-units', 'low', format('%s units for a routine request is unusual.', v_units));
  end if;

  -- OCR cross-check. The reading came from the browser, so it is advisory: it is recorded and compared with the typed values.
  if v_reading is null or jsonb_typeof(v_fields) <> 'object' then
    -- A photo could have been read in the browser, so skipping it costs more than a PDF, which is never read there.
    v_flags := v_flags || public.mk_flag('ocr-skipped', 'low', 'The document could not be read automatically, so its contents were not cross-checked.',
      case when v_rx ->> 'file_type' in ('image/jpeg','image/png') then 20 end);
  else
    v_conf := coalesce((v_reading ->> 'confidence')::numeric, 0)::int;
    v_unread := (case when v_fields ->> 'bloodGroup' is null then 1 else 0 end)
              + (case when v_fields ->> 'unitsPrescribed' is null then 1 else 0 end)
              + (case when v_fields ->> 'pmdcNumber' is null then 1 else 0 end)
              + (case when v_fields ->> 'issuedOn' is null then 1 else 0 end);
    if v_conf < 45 or v_unread >= 3 then
      v_flags := v_flags || public.mk_flag('ocr-unread', 'medium', 'The document was too unclear to check against the details entered. A clearer photo would help.');
    else
      if v_fields ->> 'bloodGroup' is not null and v_fields ->> 'bloodGroup' <> v_rx ->> 'blood_group' then
        v_flags := v_flags || public.mk_flag('ocr-mismatch', 'medium',
          format('Blood group: you entered %s, the document appears to say %s.', v_rx ->> 'blood_group', v_fields ->> 'bloodGroup'), 60);
      end if;
      if v_fields ->> 'unitsPrescribed' is not null and (v_fields ->> 'unitsPrescribed')::int <> v_prescribed then
        v_flags := v_flags || public.mk_flag('ocr-mismatch', 'medium',
          format('Units: you entered %s, the document appears to say %s.', v_prescribed, v_fields ->> 'unitsPrescribed'), 40);
      end if;
      if v_fields ->> 'pmdcNumber' is not null
         and regexp_replace(upper(v_fields ->> 'pmdcNumber'), '[^A-Z0-9]', '', 'g') <> regexp_replace(v_pmdc, '[^A-Z0-9]', '', 'g') then
        v_flags := v_flags || public.mk_flag('ocr-mismatch', 'medium',
          format('PMDC number: you entered %s, the document appears to say %s.', v_pmdc, v_fields ->> 'pmdcNumber'), 60);
      end if;
      if v_fields ->> 'issuedOn' is not null and v_fields ->> 'issuedOn' <> v_issued::text then
        v_flags := v_flags || public.mk_flag('ocr-mismatch', 'medium',
          format('Date: you entered %s, the document appears to say %s.', v_issued, v_fields ->> 'issuedOn'), 30);
      end if;
    end if;
  end if;

  select coalesce(sum((f ->> 'weight')::int), 0) into v_score from jsonb_array_elements(v_flags) f;
  v_decision := case
    when exists (select 1 from jsonb_array_elements(v_flags) f where f ->> 'severity' = 'high') then 'Rejected'
    when v_score >= 100 then 'Rejected'
    when v_score >= 60 then 'Review'
    when v_score >= 25 then 'Unverified'
    else 'Verified' end;
  -- A rejection caused only by a look-alike file can be appealed (the picture hash can match an honest photo
  -- of the same page), so that request is saved, closed, and shown to the seeker with an Appeal button.
  -- Every other rejection is refused outright and nothing is saved.
  v_appealable := v_decision = 'Rejected'
    and not exists (select 1 from jsonb_array_elements(v_flags) f where f ->> 'severity' = 'high' and f ->> 'code' <> 'document-lookalike');
  if v_decision = 'Rejected' and not v_appealable then
    raise exception 'refused:%', v_flags::text using errcode = 'P0001';
  end if;

  select sector_id into v_sector from public.hospitals where id = v_pt.hospital_id;
  v_code := 'BR-' || nextval('public.blood_request_seq');
  insert into public.blood_requests
    (code, recipient_group, units, urgency, sector_id, k, requester_id, patient_id, hospital_id, verification, flags, round, status,
     risk_score, review_status)
  values
    (v_code, v_pt.blood_group, v_units, v_urgency, v_sector, 0, auth.uid(), v_pt.id, v_pt.hospital_id, v_decision, v_flags, 0,
     case when v_decision = 'Rejected' then 'Cancelled' else 'Awaiting response' end, v_score, case when v_decision = 'Review' then 'Open' end)
  returning id into v_id;

  insert into public.prescriptions
    (request_id, doctor_name, pmdc_number, hospital_id, issued_on, blood_group, units_prescribed, diagnosis,
     file_path, file_name, file_type, file_size, file_hash, phash, hash_source, reading, ocr_confidence)
  values
    (v_id, btrim(v_rx ->> 'doctor_name'), v_pmdc, v_rx ->> 'hospital_id', v_issued, v_rx ->> 'blood_group', v_prescribed,
     left(btrim(coalesce(v_rx ->> 'diagnosis', '')), 200), v_path, left(coalesce(v_rx ->> 'file_name', 'prescription'), 120),
     v_rx ->> 'file_type', (v_rx ->> 'file_size')::int, v_hash, v_phash, v_source,
     case when v_reading is not null and jsonb_typeof(v_fields) = 'object'
          then jsonb_build_object('fields', v_fields, 'confidence', v_conf, 'engine', left(coalesce(v_reading ->> 'engine', ''), 40)) end,
     v_conf);

  if v_decision = 'Review' then
    insert into public.review_cases (request_id, source, reason, before)
    select v_id, 'Automatic',
           coalesce((select string_agg(f ->> 'message', ' ') from (
                       select f from jsonb_array_elements(v_flags) f order by (f ->> 'weight')::int desc limit 2) t), ''),
           'Unverified';
  end if;

  return jsonb_build_object('id', v_id, 'verification', v_decision, 'flags', v_flags, 'risk_score', v_score);
end;
$$;