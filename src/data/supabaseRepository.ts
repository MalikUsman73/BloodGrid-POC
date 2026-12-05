import type { PostgrestError, SupabaseClient } from '@supabase/supabase-js';
import type { BloodGroup, Donor, ObjectiveValues, Urgency } from '../engine';
import { compareFields, type TypedFields } from '../fraud';
import type { Role } from '../auth/types';
import { findHospital, responseDeadline, type BankKind, type BloodBank, type DocumentReading, type Flag, type PatientInput } from '../workflow';
import { daysSince } from './dates';
import { sectorDistanceKm } from './sectors';
import {
  DonorUnavailableError,
  RequestRefusedError,
  RequestRejectedError,
  type AdminAction,
  type AdminBank,
  type AdminDonor,
  type AdminMatchAudit,
  type AdminOverview,
  type AdminReport,
  type AdminRequest,
  type AdminUser,
  type AppNotification,
  type BankDonation,
  type BankOverview,
  type BankStaff,
  type Campaign,
  type CampaignResult,
  type ChatMessage,
  type ConversationSummary,
  type StockLogRow,
  type AuditRow,
  type BankInput,
  type DonorOffer,
  type DonorProfile,
  type DonorState,
  type NewRequestInput,
  type Patient,
  type PrescriptionRecord,
  type Report,
  type ReportKind,
  type Repository,
  type RequestDetail,
  type RequestRow,
  type RequestStatus,
  type ReviewCase,
  type ReviewDetail,
  type ReviewOutcome,
  type ReviewSource,
  type ReviewStatus,
  type RoundInput,
  type StaffRole,
  type SubmitResult,
  type Verification,
} from './types';

interface DonorDbRow {
  id: string;
  code: string;
  blood_group: BloodGroup;
  sector_id: string;
  last_donation_date: string;
  available: boolean;
  accepted_count: number;
  received_count: number;
  contacts_last_30d: number;
  held_by: string | null;
}

interface PoolDbRow extends Omit<DonorDbRow, 'contacts_last_30d'> {
  contacts_30: number;
  held_urgency: Urgency | null;
  held_accepted: boolean;
}

export function toDonor(row: DonorDbRow, requestSector: string): Donor {
  return {
    id: row.id,
    code: row.code,
    group: row.blood_group,
    sector: row.sector_id,
    distanceKm: sectorDistanceKm(row.sector_id, requestSector),
    daysSinceDonation: daysSince(row.last_donation_date),
    available: row.available,
    heldBy: row.held_by,
    contactsLast30d: row.contacts_last_30d,
    accepted: row.accepted_count,
    received: row.received_count,
  };
}

interface RequestDbRow {
  id: string;
  code: string;
  recipient_group: BloodGroup;
  units: number;
  urgency: Urgency;
  sector_id: string;
  k: number;
  status: RequestStatus;
  created_at: string;
  patient_id: string | null;
  hospital_id: string | null;
  verification: Verification;
  flags: Flag[];
  round: number;
  risk_score?: number;
  review_status?: ReviewStatus | null;
  appeal_note?: string | null;
  patients?: { full_name: string } | null;
}

interface PatientDbRow {
  id: string;
  full_name: string;
  mr_number: string;
  hospital_id: string;
  blood_group: BloodGroup;
  birth_year: number;
  created_at: string;
}

interface PrescriptionDbRow {
  doctor_name: string;
  pmdc_number: string;
  hospital_id: string;
  issued_on: string;
  blood_group: BloodGroup;
  units_prescribed: number;
  diagnosis: string;
  file_name: string;
  file_type: string;
  file_size: number;
  file_hash: string;
  reading?: DocumentReading | null;
}

const toPatient = (p: PatientDbRow): Patient => ({
  id: p.id, fullName: p.full_name, mrNumber: p.mr_number, hospitalId: p.hospital_id, bloodGroup: p.blood_group,
  birthYear: p.birth_year, createdAt: p.created_at,
});

const toPrescription = (p: PrescriptionDbRow): PrescriptionRecord => ({
  doctorName: p.doctor_name, pmdcNumber: p.pmdc_number, hospitalId: p.hospital_id, issuedOn: p.issued_on, bloodGroup: p.blood_group,
  unitsPrescribed: p.units_prescribed, diagnosis: p.diagnosis, fileName: p.file_name, fileType: p.file_type, fileSize: p.file_size,
  fileHash: p.file_hash, pHash: null, reading: p.reading ?? null,
});

const toRequest = (r: RequestDbRow): RequestRow => ({
  id: r.id,
  code: r.code,
  recipientGroup: r.recipient_group,
  units: r.units,
  urgency: r.urgency,
  sector: r.sector_id,
  k: r.k,
  status: r.status,
  createdAt: r.created_at,
  patientId: r.patient_id ?? '',
  patientName: r.patients?.full_name ?? '',
  hospitalId: r.hospital_id ?? '',
  verification: r.verification,
  flags: r.flags ?? [],
  round: r.round,
  riskScore: r.risk_score ?? 0,
  review: r.review_status ?? null,
  appealNote: r.appeal_note ?? null,
});

/** Database error codes raised by the functions, in words a person can act on. */
const MESSAGES: Record<string, string> = {
  not_allowed: 'Your account cannot do this.',
  not_found: 'Request not found.',
  not_ready: 'This request is not ready for another round.',
  no_rounds_left: 'This request has used every matching round.',
  nothing_to_send: 'Nothing to send.',
  too_many_donors: 'More donors than this round needs.',
  not_open: 'This offer has already been answered or closed.',
  already_closed: 'This request is already closed.',
  already_donated: 'A donation has been recorded, so this request cannot be cancelled.',
  not_waiting: 'This donor has no donation waiting to be confirmed.',
  not_confirmed: 'This request is not confirmed yet.',
  note_too_long: 'Keep the thank-you note to 200 characters.',
  invalid_kind: 'Choose what the problem is.',
  invalid_note: 'Describe what happened in 5 to 500 characters.',
  not_asked: 'You can only report requests you were asked about.',
  already_reported: 'You have already reported this request.',
  in_review: 'This request is waiting for a review before donors are contacted.',
  not_rejected: 'Only a rejected request can be appealed.',
  already_appealed: 'This request has already been appealed.',
  invalid_appeal: 'Explain in 10 to 500 characters why the document is genuine.',
  invalid_outcome: 'Choose clear, refuse or fraud.',
  already_decided: 'This case has already been decided.',
  admin_note_required: 'Write a note of 5 to 300 characters for the action log.',
  no_such_record: 'That record no longer exists.',
  invalid_role: 'Choose a staff role.',
  own_account: 'You cannot do this to your own account.',
  donor_account: 'A donor account is tied to a donor record, so its role is not changed here.',
  admin_account: 'An administrator account cannot be suspended.',
  invalid_bank_name: 'Give the bank a name of 3 to 80 characters.',
  invalid_bank_kind: 'Choose Government, Non-profit or Hospital.',
  invalid_bank_sector: 'Choose a sector from the list.',
  no_bank_assigned: 'Your account is not assigned to a blood bank yet. Ask an administrator.',
  invalid_group: 'Choose a blood group.',
  invalid_units: 'Enter a whole number of units from 0 to 10,000.',
  invalid_reason: 'Keep the reason to 200 characters.',
  group_mismatch: 'That donor has a different blood group.',
  not_eligible: 'That donor gave blood less than 90 days ago.',
  invalid_message: 'Write the message in 10 to 300 characters.',
  invalid_sector: 'Choose a sector from the list.',
  rate_limited: 'Too many in a short time. Try again in a while.',
  confirmation_required: 'Type CLOSE to confirm.',
  staff_account: 'Staff accounts are removed by an administrator.',
  conversation_closed: 'This conversation is closed.',
  invalid_message_length: 'Write a message of 1 to 500 characters.',
};

function fail(error: PostgrestError | { message: string }): never {
  const m = error.message;
  if (m.includes('donor_unavailable')) throw new DonorUnavailableError();
  const refused = /refused:(\[.*\])/s.exec(m);
  if (refused) throw new RequestRefusedError(JSON.parse(refused[1]) as Flag[]);
  const invalid = /invalid:([A-Za-z]+):(.*)/.exec(m);
  if (invalid) throw new RequestRejectedError({ [invalid[1]]: invalid[2] });
  const code = Object.keys(MESSAGES).find((k) => m.includes(k));
  throw new Error(code ? MESSAGES[code] : m);
}

const extension = (type: string) => (type === 'application/pdf' ? 'pdf' : type === 'image/png' ? 'png' : 'jpg');

export class SupabaseRepository implements Repository {
  readonly source = 'supabase' as const;

  /**
   * `userId` is for a server acting for a signed-in user with their token and no stored session: the
   * client cannot look the user up itself, so the caller says who it is.
   */
  constructor(private readonly client: SupabaseClient, private readonly userId?: string) {}

  private async uid(): Promise<string | undefined> {
    if (this.userId) return this.userId;
    const { data } = await this.client.auth.getUser();
    return data.user?.id;
  }

  private async rpc<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
    const { data, error } = await this.client.rpc(fn, args);
    if (error) fail(error);
    return data as T;
  }

  /** Lapse unanswered offers before reading, so every screen sees current state. */
  private sweep() {
    return this.rpc<void>('sweep');
  }

  async getPool(sector: string) {
    await this.sweep();
    const rows = await this.rpc<PoolDbRow[]>('donor_pool');
    return {
      donors: rows.map((r) => ({
        ...toDonor({ ...r, contacts_last_30d: r.contacts_30 }, sector),
        heldUrgency: r.held_urgency,
        heldAccepted: r.held_accepted,
      })),
      source: this.source,
    };
  }

  async listPatients(): Promise<Patient[]> {
    const { data, error } = await this.client
      .from('patients').select('*').eq('owner_id', (await this.uid()) ?? '').order('created_at', { ascending: false });
    if (error) fail(error);
    return (data as PatientDbRow[]).map(toPatient);
  }

  async savePatient(input: PatientInput): Promise<Patient> {
    const row = await this.rpc<PatientDbRow>('save_patient', {
      p: { full_name: input.fullName, mr_number: input.mrNumber, hospital_id: input.hospitalId, blood_group: input.bloodGroup, birth_year: input.birthYear },
    });
    return toPatient(row);
  }

  async submitRequest(input: NewRequestInput): Promise<SubmitResult> {
    const doc = input.prescription.document;
    if (!input.file || !doc) throw new RequestRejectedError({ document: 'Attach the doctor’s prescription or requisition form.' });
    const userId = await this.uid();
    if (!userId) throw new Error('Sign in again to continue.');
    // Files are stored by content hash in the account's own folder, so the same file is stored once.
    const path = `${userId}/${doc.hash}.${extension(doc.type)}`;
    const upload = await this.client.storage.from('prescriptions').upload(path, input.file, { contentType: doc.type, upsert: false });
    if (upload.error && !/exists|duplicate/i.test(upload.error.message)) throw new Error(`The file could not be uploaded: ${upload.error.message}`);
    // Asks the Edge Function to read the stored file and record its fingerprint. Best effort: when it is
    // not deployed or fails, the request still goes ahead, but only as Unverified (hash-unconfirmed).
    try {
      await this.client.functions.invoke('process-prescription', { body: { path } });
    } catch {
      /* the database notes the missing confirmation */
    }
    const rx = input.prescription;
    const result = await this.rpc<{ id: string; verification: Verification; flags: Flag[]; risk_score?: number }>('submit_request', {
      p: {
        patient_id: input.patientId,
        units: input.units,
        urgency: input.urgency,
        reading: input.reading ?? null,
        prescription: {
          doctor_name: rx.doctorName, pmdc_number: rx.pmdcNumber, hospital_id: rx.hospitalId, issued_on: rx.issuedOn,
          blood_group: rx.bloodGroup, units_prescribed: rx.unitsPrescribed, diagnosis: rx.diagnosis,
          file_path: path, file_name: doc.name, file_type: doc.type, file_size: doc.size, file_hash: doc.hash, phash: doc.pHash ?? null,
        },
      },
    });
    return result;
  }

  async recordRound(input: RoundInput): Promise<RequestStatus> {
    const a = input.audit;
    return this.rpc<RequestStatus>('record_round', {
      p_request: input.requestId,
      p_donors: input.donors.map((d) => ({ donor_id: d.donorId, rank: d.rank, p: d.p, cost: d.cost })),
      p_audit: {
        algorithm: a.algorithm, engine_version: a.engineVersion, pool_hash: a.poolHash, pool_size: a.poolSize,
        eligible_size: a.eligibleSize, front_size: a.frontSize, evaluated: a.evaluated, shortlisted: a.shortlisted,
        ...(a.objectives ? { objectives: a.objectives } : {}),
      },
    });
  }

  async listRequests() {
    await this.sweep();
    const { data, error } = await this.client
      .from('blood_requests')
      .select('*, patients(full_name)')
      .eq('archived', false)
      .order('created_at', { ascending: false });
    if (error) fail(error);
    return (data as RequestDbRow[]).map(toRequest);
  }

  async getRequest(id: string): Promise<RequestDetail | null> {
    await this.sweep();
    const { data: req, error } = await this.client
      .from('blood_requests').select('*, patients(full_name), prescriptions(*)').eq('id', id).eq('archived', false).maybeSingle();
    if (error) fail(error);
    if (!req) return null;
    const [rds, audit] = await Promise.all([
      this.client.from('request_donors').select('*, donors(*)').eq('request_id', id).order('round').order('rank'),
      this.client.from('match_audit').select('*').eq('request_id', id).order('created_at', { ascending: false }).limit(1),
    ]);
    for (const r of [rds, audit]) if (r.error) fail(r.error);
    const row = req as RequestDbRow & { prescriptions: PrescriptionDbRow | PrescriptionDbRow[] | null };
    const request = toRequest(row);
    const donors = (
      rds.data as { id: string; rank: number; round: number; state: DonorState; p: number; cost: number; sent_at: string; feedback: string | null; donors: DonorDbRow }[]
    ).map((r) => ({
      id: r.id,
      rank: r.rank,
      round: r.round,
      state: r.state,
      p: Number(r.p),
      cost: Number(r.cost),
      sentAt: r.sent_at,
      deadline: responseDeadline(r.sent_at, request.urgency),
      feedback: r.feedback,
      donor: toDonor(r.donors, request.sector),
    }));
    const a = (audit.data as Record<string, unknown>[])[0] ?? null;
    const auditRow: AuditRow | null = a
      ? {
          algorithm: String(a.algorithm),
          engineVersion: String(a.engine_version),
          poolSize: Number(a.pool_size),
          eligibleSize: Number(a.eligible_size),
          frontSize: Number(a.front_size),
          evaluated: Number(a.evaluated),
          shortlisted: Boolean(a.shortlisted),
          objectives: a.objectives as ObjectiveValues,
        }
      : null;
    const rx = Array.isArray(row.prescriptions) ? row.prescriptions[0] : row.prescriptions;
    return {
      ...request,
      donors,
      audit: auditRow,
      prescription: rx ? toPrescription(rx) : emptyPrescription(request),
    };
  }

  async cancelRequest(id: string) {
    await this.rpc('cancel_request', { p_id: id });
  }

  async appealRequest(id: string, note: string) {
    await this.rpc('appeal_request', { p_id: id, p_note: note.trim() });
  }

  async respond(requestDonorId: string, state: 'Accepted' | 'Declined') {
    const { data, error } = await this.client.rpc('respond_to_request', {
      p_request_donor: requestDonorId,
      p_state: state,
    });
    if (error) {
      if (error.message.includes('not_allowed')) throw new Error('This donor answers from their own account.');
      fail(error);
    }
    return data as RequestStatus;
  }

  async confirmDonation(requestDonorId: string, outcome: 'Donated' | 'No show', thanks = '') {
    await this.rpc('confirm_donation', { p_request_donor: requestDonorId, p_outcome: outcome, p_thanks: thanks.trim() });
  }

  async reset() {
    await this.rpc('reset_demo');
  }

  async donorProfile(): Promise<DonorProfile | null> {
    await this.sweep();
    const data = await this.rpc<Record<string, unknown>[] | null>('donor_profile');
    const r = data?.[0];
    if (!r) return null;
    const thanks = await this.rpc<{ donated: number; note: string | null; at: string }[]>('donor_thanks');
    return {
      code: String(r.code),
      group: r.blood_group as BloodGroup,
      sector: String(r.sector_id),
      lastDonationDate: String(r.last_donation_date),
      daysSinceDonation: daysSince(String(r.last_donation_date)),
      available: Boolean(r.available),
      accepted: Number(r.accepted_count),
      received: Number(r.received_count),
      onHold: Boolean(r.on_hold),
      donated: thanks[0]?.donated ?? 0,
      thanks: thanks.filter((t) => t.note).map((t) => ({ note: t.note as string, at: t.at })),
    };
  }

  async donorOffers(): Promise<DonorOffer[]> {
    const data = await this.rpc<Record<string, unknown>[]>('donor_offers');
    return data.map((r) => ({
      id: String(r.request_donor_id),
      requestId: String(r.request_id),
      requestCode: String(r.request_code),
      group: r.recipient_group as BloodGroup,
      units: Number(r.units),
      urgency: r.urgency as Urgency,
      sector: String(r.sector_id),
      state: r.state as DonorState,
      requestStatus: r.request_status as RequestStatus,
      offeredAt: String(r.offered_at),
      deadline: String(r.deadline),
      hospitalId: String(r.hospital_id ?? ''),
      verification: r.verification as Verification,
    }));
  }

  async setAvailability(available: boolean) {
    await this.rpc('set_availability', { p_available: available });
  }

  async reportRequest(input: { requestId: string; kind: ReportKind; note: string }) {
    await this.rpc('report_request', { p: { request_id: input.requestId, kind: input.kind, note: input.note } });
  }

  async myReports(): Promise<Report[]> {
    const rows = await this.rpc<{ id: string; request_id: string; request_code: string; kind: ReportKind; note: string; created_at: string }[]>('my_reports');
    return rows.map((x) => ({ id: x.id, requestId: x.request_id, requestCode: x.request_code, kind: x.kind, note: x.note, createdAt: x.created_at }));
  }

  async listReviewCases(): Promise<ReviewCase[]> {
    const rows = await this.rpc<Record<string, unknown>[]>('list_review_cases');
    return rows.map((r) => ({
      id: String(r.id), requestId: String(r.request_id), requestCode: String(r.request_code), source: r.source as ReviewSource,
      status: r.status as ReviewStatus, riskScore: Number(r.risk_score), reason: String(r.reason), urgency: r.urgency as Urgency,
      createdAt: String(r.created_at), decidedAt: (r.decided_at as string | null) ?? null, note: (r.note as string | null) ?? null,
    }));
  }

  async getReviewCase(id: string): Promise<ReviewDetail | null> {
    const j = await this.rpc<Record<string, any> | null>('get_review_case', { p_id: id }); // eslint-disable-line @typescript-eslint/no-explicit-any
    if (!j) return null;
    const c = j.case;
    const rq = j.request;
    const pt = j.patient;
    const rx = j.prescription;
    const prescription: PrescriptionRecord = {
      doctorName: rx.doctor_name, pmdcNumber: rx.pmdc_number, hospitalId: rx.hospital_id, issuedOn: rx.issued_on, bloodGroup: rx.blood_group,
      unitsPrescribed: rx.units_prescribed, diagnosis: rx.diagnosis, fileName: rx.file_name, fileType: rx.file_type, fileSize: rx.file_size,
      fileHash: rx.file_hash, pHash: rx.phash ?? null, reading: rx.reading ?? null,
    };
    const typed: TypedFields = {
      patientName: pt.full_name, mrNumber: pt.mr_number, doctorName: prescription.doctorName, pmdcNumber: prescription.pmdcNumber,
      hospitalId: prescription.hospitalId, issuedOn: prescription.issuedOn, bloodGroup: prescription.bloodGroup, unitsPrescribed: prescription.unitsPrescribed,
    };
    const { data: signed } = await this.client.storage.from('prescriptions').createSignedUrl(rx.file_path, 600);
    return {
      id: c.id, requestId: c.request_id, requestCode: rq.code, source: c.source, status: c.status, riskScore: rq.risk_score, reason: c.reason,
      urgency: rq.urgency, createdAt: c.created_at, decidedAt: c.decided_at ?? null, note: c.note ?? null,
      flags: rq.flags ?? [],
      patient: { fullName: pt.full_name, mrNumber: pt.mr_number, hospitalId: pt.hospital_id, bloodGroup: pt.blood_group, birthYear: pt.birth_year },
      prescription,
      comparison: prescription.reading ? compareFields(typed, prescription.reading.fields, (h) => findHospital(h)?.name ?? h) : [],
      reports: (j.reports ?? []).map((x: { kind: ReportKind; note: string; created_at: string }) => ({ kind: x.kind, note: x.note, createdAt: x.created_at })),
      accountHistory: { requests: Number(j.account.requests), refused: Number(j.account.refused), flagged: Boolean(j.account.flagged) },
      fileUrl: signed?.signedUrl ?? null,
    };
  }

  async decideReview(id: string, outcome: ReviewOutcome, note: string) {
    await this.rpc('decide_review', { p_id: id, p_outcome: outcome, p_note: note.trim() });
  }

  // ---------- banks and admin ----------

  async listBanks(): Promise<BloodBank[]> {
    const { data, error } = await this.client.from('blood_banks').select('id, name, sector_id, kind').eq('active', true).order('name');
    if (error) fail(error);
    return (data as { id: string; name: string; sector_id: string; kind: BankKind }[]).map((b) => ({ id: b.id, name: b.name, sector: b.sector_id, kind: b.kind }));
  }

  async adminOverview(): Promise<AdminOverview> {
    const j = await this.rpc<Record<string, Record<string, number>> & { reports_last_7_days: number }>('admin_overview');
    const n = (v: unknown) => Number(v ?? 0);
    return {
      users: {
        total: n(j.users.total), donor: n(j.users.donor), recipient: n(j.users.recipient), bloodBank: n(j.users.blood_bank),
        reviewer: n(j.users.reviewer), admin: n(j.users.admin), flagged: n(j.users.flagged), suspended: n(j.users.suspended),
      },
      donors: { total: n(j.donors.total), available: n(j.donors.available), held: n(j.donors.held) },
      requests: {
        total: n(j.requests.total), awaiting: n(j.requests.awaiting), confirmed: n(j.requests.confirmed), unfilled: n(j.requests.unfilled),
        cancelled: n(j.requests.cancelled), inReview: n(j.requests.in_review), rejected: n(j.requests.rejected), last7Days: n(j.requests.last_7_days),
      },
      review: { open: n(j.review.open), decided: n(j.review.decided) },
      reportsLast7Days: n(j.reports_last_7_days),
      banks: { total: n(j.banks.total), active: n(j.banks.active) },
    };
  }

  async adminUsers(): Promise<AdminUser[]> {
    const rows = await this.rpc<{ id: string; email: string; full_name: string; role: Role; flagged: boolean; suspended: boolean; created_at: string; requests: number; donor_code: string | null }[]>('admin_list_users');
    return rows.map((r) => ({
      id: r.id, email: r.email, fullName: r.full_name, role: r.role, flagged: r.flagged, suspended: r.suspended, createdAt: r.created_at,
      requests: Number(r.requests), donorCode: r.donor_code,
    }));
  }

  async adminSetRole(userId: string, role: StaffRole, note: string) {
    await this.rpc('admin_set_role', { p_user: userId, p_role: role, p_note: note });
  }

  async adminSetFlagged(userId: string, flagged: boolean, note: string) {
    await this.rpc('admin_set_flagged', { p_user: userId, p_flagged: flagged, p_note: note });
  }

  async adminSetSuspended(userId: string, suspended: boolean, note: string) {
    await this.rpc('admin_set_suspended', { p_user: userId, p_suspended: suspended, p_note: note });
  }

  async adminRequests(): Promise<AdminRequest[]> {
    const rows = await this.rpc<{
      id: string; code: string; recipient_group: BloodGroup; units: number; urgency: Urgency; sector: string; status: RequestStatus;
      verification: Verification; risk_score: number; review_status: ReviewStatus | null; round: number; k: number; created_at: string;
      requester_id: string; requester_name: string;
    }[]>('admin_list_requests');
    return rows.map((r) => ({
      id: r.id, code: r.code, recipientGroup: r.recipient_group, units: r.units, urgency: r.urgency, sector: r.sector, status: r.status,
      verification: r.verification, riskScore: r.risk_score, review: r.review_status, round: r.round, k: r.k, createdAt: r.created_at,
      requesterId: r.requester_id, requesterName: r.requester_name,
    }));
  }

  async adminCancelRequest(id: string, note: string) {
    await this.rpc('admin_cancel_request', { p_id: id, p_note: note });
  }

  async adminDonors(): Promise<AdminDonor[]> {
    const rows = await this.rpc<{
      id: string; code: string; blood_group: BloodGroup; sector: string; last_donation_date: string; available: boolean; accepted: number;
      received: number; contacts_30d: number; on_hold: boolean; has_account: boolean;
    }[]>('admin_list_donors');
    return rows.map((r) => ({
      id: r.id, code: r.code, group: r.blood_group, sector: r.sector, lastDonationDate: r.last_donation_date, available: r.available,
      accepted: r.accepted, received: r.received, contacts30d: r.contacts_30d, onHold: r.on_hold, hasAccount: r.has_account,
    }));
  }

  async adminSetDonorAvailable(id: string, available: boolean, note: string) {
    await this.rpc('admin_set_donor_available', { p_id: id, p_available: available, p_note: note });
  }

  async adminReports(): Promise<AdminReport[]> {
    const rows = await this.rpc<{ id: string; request_id: string; request_code: string; kind: ReportKind; note: string; created_at: string }[]>('admin_list_reports');
    return rows.map((r) => ({ id: r.id, requestId: r.request_id, requestCode: r.request_code, kind: r.kind, note: r.note, createdAt: r.created_at }));
  }

  async adminMatchAudit(): Promise<AdminMatchAudit[]> {
    const rows = await this.rpc<{
      id: string; request_code: string; algorithm: string; engine_version: string; pool_size: number; eligible_size: number;
      front_size: number; evaluated: number; shortlisted: boolean; created_at: string;
    }[]>('admin_list_match_audit');
    return rows.map((r) => ({
      id: r.id, requestCode: r.request_code, algorithm: r.algorithm, engineVersion: r.engine_version, poolSize: r.pool_size,
      eligibleSize: r.eligible_size, frontSize: r.front_size, evaluated: r.evaluated, shortlisted: r.shortlisted, createdAt: r.created_at,
    }));
  }

  async adminActions(): Promise<AdminAction[]> {
    const rows = await this.rpc<{ id: string; admin_name: string; action: string; target_type: string; target_id: string; detail: Record<string, unknown>; created_at: string }[]>('admin_list_actions');
    return rows.map((r) => ({
      id: r.id, adminName: r.admin_name, action: r.action, targetType: r.target_type, targetId: r.target_id, detail: r.detail ?? {}, createdAt: r.created_at,
    }));
  }

  async adminBanks(): Promise<AdminBank[]> {
    const rows = await this.rpc<{ id: string; name: string; sector: string; kind: BankKind; active: boolean }[]>('admin_list_banks');
    return rows.map((r) => ({ id: r.id, name: r.name, sector: r.sector, kind: r.kind, active: r.active }));
  }

  async adminSaveBank(input: BankInput): Promise<string> {
    return this.rpc<string>('admin_save_bank', { p: { id: input.id ?? '', name: input.name, sector: input.sector, kind: input.kind, active: input.active } });
  }

  async adminBankStaff(): Promise<BankStaff[]> {
    const rows = await this.rpc<{ user_id: string; email: string; full_name: string; bank_id: string | null; suspended: boolean }[]>('admin_list_bank_staff');
    return rows.map((r) => ({ userId: r.user_id, email: r.email, fullName: r.full_name, bankId: r.bank_id, suspended: r.suspended }));
  }

  async adminSetBankStaff(userId: string, bankId: string, note: string) {
    await this.rpc('admin_set_bank_staff', { p_user: userId, p_bank: bankId, p_note: note });
  }

  bankOverview(): Promise<BankOverview> {
    return this.rpc<BankOverview>('bank_overview');
  }

  async bankStockHistory(group?: BloodGroup): Promise<StockLogRow[]> {
    const rows = await this.rpc<{ id: string; blood_group: BloodGroup; delta: number; units_after: number; reason: string; created_at: string }[]>(
      'bank_stock_history', { p_group: group ?? null });
    return rows.map((r) => ({ id: r.id, group: r.blood_group, delta: r.delta, unitsAfter: r.units_after, reason: r.reason, createdAt: r.created_at }));
  }

  async bankSetStock(group: BloodGroup, units: number, reason = '') {
    await this.rpc('bank_set_stock', { p_group: group, p_units: units, p_reason: reason });
  }

  async bankSetThreshold(group: BloodGroup, threshold: number) {
    await this.rpc('bank_set_threshold', { p_group: group, p_threshold: threshold });
  }

  async bankRecordDonation(input: { donorCode: string; group: BloodGroup; units: number }) {
    await this.rpc('bank_record_donation', { p_donor_code: input.donorCode, p_group: input.group, p_units: input.units });
  }

  async bankDonations(): Promise<BankDonation[]> {
    const rows = await this.rpc<{ id: string; donor_code: string | null; blood_group: BloodGroup; units: number; donated_on: string; created_at: string }[]>('bank_list_donations');
    return rows.map((r) => ({ id: r.id, donorCode: r.donor_code, group: r.blood_group, units: r.units, donatedOn: r.donated_on, createdAt: r.created_at }));
  }

  async bankCampaigns(): Promise<Campaign[]> {
    const rows = await this.rpc<{ id: string; blood_group: BloodGroup; sectors: string[]; message: string; audience: number; created_at: string }[]>('bank_list_campaigns');
    return rows.map((r) => ({ id: r.id, group: r.blood_group, sectors: r.sectors, message: r.message, audience: r.audience, createdAt: r.created_at }));
  }

  bankCreateCampaign(input: { group: BloodGroup; sectors: string[]; message: string }): Promise<CampaignResult> {
    return this.rpc<CampaignResult>('bank_create_campaign', { p_group: input.group, p_sectors: input.sectors, p_message: input.message });
  }

  async bankPartners(): Promise<BloodBank[]> {
    const rows = await this.rpc<{ id: string; name: string; sector: string; kind: BloodBank['kind'] }[]>('bank_partners');
    return rows.map((r) => ({ id: r.id, name: r.name, sector: r.sector, kind: r.kind }));
  }

  async myConversations(): Promise<ConversationSummary[]> {
    const rows = await this.rpc<{ id: string; request_code: string; other_name: string; blood_group: BloodGroup; open: boolean; last_message: string | null; last_at: string | null; last_mine: boolean | null }[]>('my_conversations');
    return rows.map((r) => ({ id: r.id, requestCode: r.request_code, otherName: r.other_name, group: r.blood_group, open: r.open, lastMessage: r.last_message, lastAt: r.last_at, lastMine: r.last_mine }));
  }

  async listMessages(requestDonorId: string): Promise<ChatMessage[]> {
    const rows = await this.rpc<{ id: string; mine: boolean; body: string; created_at: string }[]>('list_messages', { p_request_donor: requestDonorId });
    return rows.map((r) => ({ id: r.id, mine: r.mine, body: r.body, createdAt: r.created_at }));
  }

  async sendMessage(requestDonorId: string, body: string) {
    await this.rpc('send_message', { p_request_donor: requestDonorId, p_body: body });
  }

  exportMyData(): Promise<Record<string, unknown>> {
    return this.rpc<Record<string, unknown>>('export_my_data');
  }

  async closeMyAccount() {
    await this.rpc('close_my_account', { p_confirm: 'CLOSE' });
  }

  async myNotifications(): Promise<AppNotification[]> {
    const rows = await this.rpc<{ id: string; kind: string; title: string; body: string; link: string | null; read: boolean; created_at: string }[]>('my_notifications');
    return rows.map((r) => ({ id: r.id, kind: r.kind, title: r.title, body: r.body, link: r.link, read: r.read, createdAt: r.created_at }));
  }

  async markNotificationsRead(id?: string) {
    await this.rpc('notifications_mark_read', { p_id: id ?? null });
  }

  async prescriptionUrl(requestId: string): Promise<string | null> {
    const { data: rx, error } = await this.client.from('prescriptions').select('file_path').eq('request_id', requestId).maybeSingle();
    if (error) fail(error);
    const path = (rx as { file_path: string } | null)?.file_path;
    if (!path) return null;
    const { data, error: signError } = await this.client.storage.from('prescriptions').createSignedUrl(path, 600);
    if (signError) fail(signError);
    return data.signedUrl;
  }
}

/** Requests raised before prescriptions were required have no prescription record. */
function emptyPrescription(r: RequestRow): PrescriptionRecord {
  return {
    doctorName: '', pmdcNumber: '', hospitalId: r.hospitalId, issuedOn: '', bloodGroup: r.recipientGroup, unitsPrescribed: r.units,
    diagnosis: '', fileName: '', fileType: '', fileSize: 0, fileHash: '', pHash: null, reading: null,
  };
}
