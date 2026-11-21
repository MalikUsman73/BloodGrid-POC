-- Fraud detection: server-confirmed file hashes, perceptual hashes for look-alike uploads, OCR cross-check,
-- a risk score, review cases and a reviewer role. Mirrors src/workflow/verification.ts and src/fraud.
-- Reviewer accounts are created by the project owner in SQL (see docs/FRAUD_DETECTION_PLAN.md); sign-up cannot make one.

alter table public.profiles drop constraint profiles_role_check;
alter table public.profiles add constraint profiles_role_check check (role in ('donor','recipient','blood_bank','reviewer'));

-- Written only by the process-prescription Edge Function (service role), which reads the stored file itself.
create table public.prescription_uploads (
  path       text primary key,
  owner_id   uuid not null,
  sha256     text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  phash      bit(64),
  created_at timestamptz not null default now()
);
alter table public.prescription_uploads enable row level security;
revoke all on public.prescription_uploads from anon, authenticated;

alter table public.prescriptions
  add column phash bit(64),
  add column hash_source text not null default 'client' check (hash_source in ('client','server')),
  add column reading jsonb,
  add column ocr_confidence int check (ocr_confidence between 0 and 100);
create index prescriptions_phash_idx on public.prescriptions (phash);

alter table public.blood_requests drop constraint blood_requests_verification_check;
alter table public.blood_requests add constraint blood_requests_verification_check check (verification in ('Verified','Unverified','Review','Rejected'));
alter table public.blood_requests
  add column risk_score int not null default 0,
  -- Set when the seeker appeals a rejection. A request can be appealed once.
  add column appeal_note text check (char_length(appeal_note) between 10 and 500),
  add column review_status text check (review_status in ('Open','Cleared','Refused'));

create table public.review_cases (
  id         uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.blood_requests (id) on delete cascade,
  source     text not null check (source in ('Automatic','Donor report','Appeal')),
  status     text not null default 'Open' check (status in ('Open','Cleared','Refused')),
  reason     text not null default '',
  before     text not null default 'Unverified',
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid references auth.users (id),
  note       text check (char_length(note) between 5 and 500)
);
create index review_cases_status_idx on public.review_cases (status, created_at desc);
alter table public.review_cases enable row level security;
revoke all on public.review_cases from anon, authenticated;

-- ---------- helpers ----------

create function public.is_reviewer() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'reviewer');
$$;

create function public.flag_weight(p_code text, p_severity text) returns int
language sql immutable set search_path = '' as $$
  select coalesce(
    (jsonb_build_object('document-reused',100,'document-lookalike',100,'patient-group-conflict',100,'account-flagged',100,
       'ocr-mismatch',40,'doctor-name-mismatch',30,'unregistered-doctor',30,'hospital-mismatch',25,'request-burst',25,'doctor-burst',30,
       'hash-unconfirmed',25,'ocr-unread',20,'stale-prescription',15,'ocr-skipped',5,'many-units',10,'doctor-elsewhere',10) ->> p_code)::int,
    case p_severity when 'high' then 100 when 'medium' then 25 else 10 end);
$$;

create function public.mk_flag(p_code text, p_severity text, p_message text, p_weight int default null) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object('code', p_code, 'severity', p_severity, 'message', p_message,
                            'weight', coalesce(p_weight, public.flag_weight(p_code, p_severity)));
$$;

create function public.edit_distance(a text, b text) returns int
language plpgsql immutable set search_path = '' as $$
declare
  prev int[]; cur int[]; i int; j int;
begin
  if a = b then return 0; end if;
  if char_length(a) = 0 then return char_length(b); end if;
  if char_length(b) = 0 then return char_length(a); end if;
  prev := array(select generate_series(0, char_length(b)));
  for i in 1 .. char_length(a) loop
    cur := array[i];
    for j in 1 .. char_length(b) loop
      cur[j + 1] := least(prev[j + 1] + 1, cur[j] + 1, prev[j] + case when substr(a, i, 1) = substr(b, j, 1) then 0 else 1 end);
    end loop;
    prev := cur;
  end loop;
  return prev[char_length(b) + 1];
end;
$$;

create function public.name_norm(p text) returns text
language sql immutable set search_path = '' as $$
  select btrim(regexp_replace(regexp_replace(lower(coalesce(p, '')), '\m(dr|mr|mrs|ms|prof)\M\.?', ' ', 'g'), '[^a-z0-9]+', ' ', 'g'));
$$;

-- Same test as sameName in src/fraud/compare.ts: close enough to forgive an OCR slip, or one holds the other's words.
create function public.same_name(p_a text, p_b text) returns boolean
language plpgsql immutable set search_path = '' as $$
declare
  x text := public.name_norm(p_a);
  y text := public.name_norm(p_b);
  xs text[]; ys text[]; few text[]; many text[]; w text; ok boolean;
begin
  if x = '' or y = '' then return false; end if;
  if x = y then return true; end if;
  if 1 - public.edit_distance(x, y)::numeric / greatest(char_length(x), char_length(y)) >= 0.8 then return true; end if;
  xs := string_to_array(x, ' ');
  ys := string_to_array(y, ' ');
  if array_length(xs, 1) <= array_length(ys, 1) then few := xs; many := ys; else few := ys; many := xs; end if;
  if array_length(few, 1) < 2 then return false; end if;
  foreach w in array few loop
    ok := exists (select 1 from unnest(many) m
                   where m = w or (char_length(w) > 3 and 1 - public.edit_distance(w, m)::numeric / greatest(char_length(w), char_length(m)) >= 0.8));
    if not ok then return false; end if;
  end loop;
  return true;
end;
$$;

create function public.phash_bits(p_a bit(64), p_b bit(64)) returns int
language sql immutable set search_path = '' as $$ select bit_count(p_a # p_b)::int; $$;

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

-- Validate the request, score it, decide, and save. Mirrors src/workflow/verification.ts.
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
    select count(*) into v_near
      from public.prescriptions pr join public.blood_requests br on br.id = pr.request_id
     where pr.file_hash <> v_hash and pr.phash is not null and public.phash_bits(pr.phash, v_phash) <= 3
       and (br.requester_id <> auth.uid() or br.patient_id <> v_pt.id);
    if v_near > 0 then
      v_flags := v_flags || public.mk_flag('document-lookalike', 'high',
        'This prescription looks like one already used on another request, though the file is not identical.');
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

-- The seeker appeals a rejected request with a note. It becomes a review case and waits for a reviewer.
create function public.appeal_request(p_id uuid, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  r public.blood_requests%rowtype;
  v_note text := btrim(coalesce(p_note, ''));
begin
  select * into r from public.blood_requests where id = p_id and requester_id = auth.uid() for update;
  if not found then raise exception 'not_found' using errcode = 'P0001'; end if;
  if r.verification <> 'Rejected' then raise exception 'not_rejected' using errcode = 'P0001'; end if;
  if r.appeal_note is not null then raise exception 'already_appealed' using errcode = 'P0001'; end if;
  if char_length(v_note) not between 10 and 500 then raise exception 'invalid_appeal' using errcode = 'P0001'; end if;
  if exists (select 1 from public.blood_requests
              where patient_id = r.patient_id and id <> r.id and not archived and status in ('Awaiting response','Unfilled')) then
    raise exception 'invalid:duplicate:This patient already has an open request. Follow that one, or cancel it before appealing.' using errcode = 'P0001';
  end if;
  update public.blood_requests
     set verification = 'Review', status = 'Awaiting response', review_status = 'Open', appeal_note = v_note
   where id = r.id;
  insert into public.review_cases (request_id, source, reason, before)
  values (r.id, 'Appeal',
          coalesce((select string_agg(f ->> 'message', ' ') from jsonb_array_elements(r.flags) f where f ->> 'severity' = 'high'), '')
            || ' Seeker''s appeal: ' || v_note,
          'Rejected');
end;
$$;

-- A donor reports a request they were asked about. Several different donors reporting fraud or payment
-- demands against one account open a review case and put its open requests under review; a reviewer
-- decides whether the account is flagged. Reports never flag an account by themselves.
create or replace function public.report_request(p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  r public.blood_requests%rowtype;
  v_kind text := p ->> 'kind';
  v_note text := btrim(coalesce(p ->> 'note', ''));
  v_n int;
  x public.blood_requests%rowtype;
begin
  if not exists (select 1 from public.donor_accounts where user_id = auth.uid()) then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;
  if v_kind not in ('Asked for payment','Suspected fraud','Wrong details','Other') then
    raise exception 'invalid_kind' using errcode = 'P0001';
  end if;
  if char_length(v_note) not between 5 and 500 then
    raise exception 'invalid_note' using errcode = 'P0001';
  end if;
  select * into r from public.blood_requests
   where id = (p ->> 'request_id')::uuid and not archived
     and exists (select 1 from public.request_donors rd join public.donor_accounts a on a.donor_id = rd.donor_id
                  where rd.request_id = blood_requests.id and a.user_id = auth.uid());
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  begin
    insert into public.reports (request_id, raiser_id, kind, note) values (r.id, auth.uid(), v_kind, v_note);
  exception when unique_violation then
    raise exception 'already_reported' using errcode = 'P0001';
  end;

  select count(distinct y.raiser_id) into v_n from public.reports y join public.blood_requests br on br.id = y.request_id
   where br.requester_id = r.requester_id and y.kind in ('Asked for payment','Suspected fraud');
  if v_n >= 2 then
    for x in
      select * from public.blood_requests
       where requester_id = r.requester_id and not archived and status in ('Awaiting response','Unfilled') and verification <> 'Review'
    loop
      if exists (select 1 from public.review_cases c where c.request_id = x.id and c.status = 'Open') then continue; end if;
      insert into public.review_cases (request_id, source, reason, before)
      values (x.id, 'Donor report', format('%s different donors reported this account for fraud or payment demands.', v_n), x.verification);
      update public.blood_requests set verification = 'Review', review_status = 'Open' where id = x.id;
    end loop;
  end if;
end;
$$;

-- ---------- reviewer ----------

create function public.list_review_cases()
returns table (id uuid, request_id uuid, request_code text, source text, status text, risk_score int, reason text,
               urgency text, created_at timestamptz, decided_at timestamptz, note text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_reviewer() then raise exception 'not_allowed' using errcode = 'P0001'; end if;
  return query
    select c.id, c.request_id, r.code, c.source, c.status, r.risk_score, c.reason, r.urgency, c.created_at, c.decided_at, c.note
      from public.review_cases c join public.blood_requests r on r.id = c.request_id
     order by (c.status = 'Open') desc, c.created_at desc;
end;
$$;

create function public.get_review_case(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  c public.review_cases%rowtype;
  r public.blood_requests%rowtype;
  v_pt public.patients%rowtype;
  v_rx public.prescriptions%rowtype;
begin
  if not public.is_reviewer() then raise exception 'not_allowed' using errcode = 'P0001'; end if;
  select * into c from public.review_cases where id = p_id;
  if not found then return null; end if;
  select * into r from public.blood_requests where id = c.request_id;
  select * into v_pt from public.patients where id = r.patient_id;
  select * into v_rx from public.prescriptions where request_id = r.id;
  return jsonb_build_object(
    'case', to_jsonb(c),
    'request', jsonb_build_object('id', r.id, 'code', r.code, 'urgency', r.urgency, 'risk_score', r.risk_score, 'flags', r.flags, 'appeal_note', r.appeal_note),
    'patient', jsonb_build_object('full_name', v_pt.full_name, 'mr_number', v_pt.mr_number, 'hospital_id', v_pt.hospital_id,
                                  'blood_group', v_pt.blood_group, 'birth_year', v_pt.birth_year),
    'prescription', jsonb_build_object('doctor_name', v_rx.doctor_name, 'pmdc_number', v_rx.pmdc_number, 'hospital_id', v_rx.hospital_id,
                                       'issued_on', v_rx.issued_on, 'blood_group', v_rx.blood_group, 'units_prescribed', v_rx.units_prescribed,
                                       'diagnosis', v_rx.diagnosis, 'file_path', v_rx.file_path, 'file_name', v_rx.file_name,
                                       'file_type', v_rx.file_type, 'file_size', v_rx.file_size, 'file_hash', v_rx.file_hash,
                                       'phash', case when v_rx.phash is null then null else lpad(to_hex(v_rx.phash::bigint), 16, '0') end,
                                       'reading', v_rx.reading),
    'reports', coalesce((select jsonb_agg(jsonb_build_object('kind', x.kind, 'note', x.note, 'created_at', x.created_at) order by x.created_at)
                           from public.reports x where x.request_id = r.id), '[]'),
    'account', jsonb_build_object(
      'requests', (select count(*) from public.blood_requests q where q.requester_id = r.requester_id),
      'refused', (select count(*) from public.review_cases k join public.blood_requests q on q.id = k.request_id
                   where q.requester_id = r.requester_id and k.status = 'Refused'),
      'flagged', (select flagged from public.profiles where id = r.requester_id))
  );
end;
$$;

-- Reviewers open the prescription file through a signed link, so storage lets them read the bucket.
create policy "reviewer reads prescriptions" on storage.objects for select to authenticated
  using (bucket_id = 'prescriptions' and public.is_reviewer());

create function public.decide_review(p_id uuid, p_outcome text, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  c public.review_cases%rowtype;
  r public.blood_requests%rowtype;
  v_note text := btrim(coalesce(p_note, ''));
begin
  if not public.is_reviewer() then raise exception 'not_allowed' using errcode = 'P0001'; end if;
  if p_outcome not in ('Clear','Refuse','Fraud') then raise exception 'invalid_outcome' using errcode = 'P0001'; end if;
  if char_length(v_note) not between 5 and 500 then raise exception 'invalid_note' using errcode = 'P0001'; end if;
  select * into c from public.review_cases where id = p_id for update;
  if not found then raise exception 'not_found' using errcode = 'P0001'; end if;
  if c.status <> 'Open' then raise exception 'already_decided' using errcode = 'P0001'; end if;
  select * into r from public.blood_requests where id = c.request_id for update;

  if p_outcome = 'Clear' then
    update public.blood_requests
       set verification = case when c.source in ('Automatic','Appeal') then 'Verified' else c.before end, review_status = 'Cleared'
     where id = r.id;
    update public.review_cases set status = 'Cleared', decided_at = now(), decided_by = auth.uid(), note = v_note where id = c.id;
  else
    perform public.close_request(r.id);
    update public.blood_requests set review_status = 'Refused' where id = r.id;
    update public.review_cases set status = 'Refused', decided_at = now(), decided_by = auth.uid(), note = v_note where id = c.id;
    if p_outcome = 'Fraud' then
      update public.profiles set flagged = true where id = r.requester_id;
    end if;
  end if;
end;
$$;

revoke all on function public.is_reviewer(), public.flag_weight(text, text), public.mk_flag(text, text, text, int),
  public.edit_distance(text, text), public.name_norm(text), public.same_name(text, text), public.phash_bits(bit, bit),
  public.list_review_cases(), public.get_review_case(uuid), public.decide_review(uuid, text, text),
  public.submit_request(jsonb), public.appeal_request(uuid, text), public.report_request(jsonb), public.record_round(uuid, jsonb, jsonb) from public, anon;
grant execute on function public.is_reviewer(), public.list_review_cases(), public.get_review_case(uuid), public.decide_review(uuid, text, text),
  public.submit_request(jsonb), public.appeal_request(uuid, text), public.report_request(jsonb), public.record_round(uuid, jsonb, jsonb) to authenticated;
