import { BLOOD_GROUPS, canPreempt, contactSetSize, isCompatible, type BloodGroup, type Donor, type Urgency } from '../engine';
import { NEAR_DUPLICATE_BITS, compareFields, hammingHex, isPHash, type TypedFields } from '../fraud';
import {
  CONFIRMED_HOLD_HOURS, FRAUD_REPORT_LIMIT, MAX_ROUNDS, isAppealable, RESPONSE_MINUTES, decide, detectFlags, findHospital, hashFile, matchConfigFor,
  responseDeadline, riskScore, validatePatient, validateRequest,
  BLOOD_BANKS, type BloodBank, type DocumentReading, type Flag, type PatientInput, type PrescriptionInput, type RequestHistory,
} from '../workflow';
import type { Role } from '../auth/types';
import { daysSince } from './dates';
import { SECTORS, sectorDistanceKm } from './sectors';
import { generateDonors, type DonorRow } from './synthetic';
import {
  REPORT_KINDS,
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

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Bank-scoped log rows carry the bank id for filtering; callers never see it. */
function dropBank<T extends { bankId: string }>(row: T): Omit<T, 'bankId'> {
  const copy: Partial<T> = { ...row };
  delete copy.bankId;
  return copy as Omit<T, 'bankId'>;
}

type Held = Omit<DonorRow, 'contactsLast30d'> & {
  heldBy: string | null;
  lastDonationDate: string;
  /** When each contact happened, so the 30-day cap is a true rolling window. */
  contacts: number[];
};

interface LocalRow {
  id: string;
  donorId: string;
  rank: number;
  round: number;
  state: DonorState;
  p: number;
  cost: number;
  sentAt: string;
  respondedAt: string | null;
  feedback: string | null;
}

interface LocalPatient extends Patient {
  ownerId: string;
}

interface LocalRequest {
  id: string;
  code: string;
  requesterId: string;
  archived: boolean;
  patientId: string;
  recipientGroup: BloodGroup;
  units: number;
  urgency: Urgency;
  sector: string;
  hospitalId: string;
  k: number;
  status: RequestStatus;
  createdAt: string;
  confirmedAt: string | null;
  verification: Verification;
  flags: Flag[];
  round: number;
  riskScore: number;
  appealNote: string | null;
  prescription: PrescriptionRecord;
  fileUrl: string | null;
  rows: LocalRow[];
  audit: AuditRow | null;
}

interface LocalCase {
  id: string;
  requestId: string;
  source: ReviewSource;
  status: ReviewStatus;
  reason: string;
  createdAt: string;
  decidedAt: string | null;
  note: string | null;
  /** What the request was before the case put it under review, restored if the case is cleared. */
  before: Verification;
}

interface LocalReport {
  id: string;
  requestId: string;
  raiserId: string;
  kind: ReportKind;
  note: string;
  createdAt: string;
}

/** What the repository knows about an account: the auth service tells it, so the admin screens can list people. */
export interface LocalAccountInfo {
  email: string;
  fullName: string;
  role: Role;
  createdAt: string;
}

export interface LocalDonorSeed {
  group: BloodGroup;
  sector: string;
  /** ISO date; absent means the donor has never given, so they are eligible straight away. */
  lastDonation?: string;
}

const toPatient = (p: LocalPatient): Patient => ({
  id: p.id, fullName: p.fullName, mrNumber: p.mrNumber, hospitalId: p.hospitalId, bloodGroup: p.bloodGroup, birthYear: p.birthYear, createdAt: p.createdAt,
});

/** Requests that can still change. */
const OPEN: RequestStatus[] = ['Awaiting response', 'Unfilled'];
const FRAUD_KINDS: ReportKind[] = ['Suspected fraud', 'Asked for payment'];

/**
 * In-memory stand-in used when no database is configured or it cannot be reached, so a demo never
 * dies on a network problem. State lasts until the page is reloaded. It follows the same rules as the
 * database functions: recipients raise and read their own requests, donors answer for themselves,
 * seekers confirm donations, and every hard rule is checked again on save, whatever the screen sent.
 */
export class LocalRepository implements Repository {
  readonly source = 'local' as const;
  private donors = new Map<string, Held>();
  private requests: LocalRequest[] = [];
  private patients: LocalPatient[] = [];
  private reports: LocalReport[] = [];
  private cases: LocalCase[] = [];
  private reviewers = new Set<string>();
  private accounts = new Map<string, string>(); // user id -> donor code
  private flagged = new Set<string>();
  private profiles = new Map<string, LocalAccountInfo>();
  private admins = new Set<string>();
  private bankStaff = new Set<string>();
  private suspended = new Set<string>();
  private banks: AdminBank[] = BLOOD_BANKS.map((b) => ({ ...b, active: true }));
  private actions: AdminAction[] = [];
  private bankSeq = 1;
  private bankOf = new Map<string, string>(); // staff user id -> bank id
  private stock = new Map<string, { units: number; low: number; updatedAt: string | null }>(); // `${bank}|${group}`
  private stockLog: (StockLogRow & { bankId: string })[] = [];
  private bankDonationLog: (BankDonation & { bankId: string })[] = [];
  private campaignLog: (Campaign & { bankId: string })[] = [];
  private inbox = new Map<string, AppNotification[]>();
  private chat = new Map<string, { id: string; senderId: string; body: string; at: number }[]>();
  /** Set by the auth service, so a role change or suspension reaches the stored demo accounts. */
  onAccountChange: ((userId: string, change: { role?: Role; suspended?: boolean; bankId?: string }) => void) | null = null;
  private user: string | null = null;
  private seq = 1001;
  private donorSeq = 1001;
  private idSeq = 1;

  /** `clock` lets tests move time forward to check expiry. */
  constructor(private readonly clock: () => number = () => Date.now()) {
    const now = this.clock();
    for (const d of generateDonors()) {
      const { contactsLast30d, ...rest } = d;
      // Seeded contacts are spread over the last four weeks.
      const contacts = Array.from({ length: contactsLast30d }, (_, i) => now - (4 + i * 8) * DAY);
      this.donors.set(d.code, { ...rest, heldBy: null, lastDonationDate: this.isoDaysAgo(d.daysSinceDonation), contacts });
    }
  }

  private iso(t = this.clock()) {
    return new Date(t).toISOString();
  }

  private isoDaysAgo(days: number) {
    return new Date(this.clock() - days * DAY).toISOString().slice(0, 10);
  }

  private nextId(prefix: string) {
    this.idSeq += 1;
    return `${prefix}-${this.idSeq}`;
  }

  /** Who is signed in. The auth service keeps this in step. */
  setUser(userId: string | null) {
    this.user = userId;
  }

  /** Adds a signed-up donor to the pool and returns their donor code. Idempotent per user. */
  registerDonor(userId: string, seed: LocalDonorSeed): string {
    const existing = this.accounts.get(userId);
    if (existing) return existing;
    const code = `D-${this.donorSeq}`;
    this.donorSeq += 1;
    const last = seed.lastDonation ?? this.isoDaysAgo(365);
    this.donors.set(code, {
      code, group: seed.group, sector: seed.sector, daysSinceDonation: daysSince(last, this.clock()), available: true,
      accepted: 0, received: 0, contacts: [], heldBy: null, lastDonationDate: last,
    });
    this.accounts.set(userId, code);
    return code;
  }

  /** Marks an account as a reviewer. Reviewer accounts are created by the project, never by sign-up. */
  registerReviewer(userId: string, info?: Omit<LocalAccountInfo, 'role'>) {
    this.reviewers.add(userId);
    this.admins.delete(userId);
    this.bankStaff.delete(userId);
    this.noteAccount(userId, 'reviewer', info);
  }

  /** Marks an account as an administrator. Admin accounts are created by the project, never by sign-up. */
  registerAdmin(userId: string, info?: Omit<LocalAccountInfo, 'role'>) {
    this.admins.add(userId);
    this.reviewers.delete(userId);
    this.bankStaff.delete(userId);
    this.noteAccount(userId, 'admin', info);
  }

  /** Records who an account is, for the admin screens. */
  registerAccount(userId: string, info: LocalAccountInfo) {
    this.profiles.set(userId, info);
    if (info.role === 'reviewer') this.reviewers.add(userId);
    if (info.role === 'admin') this.admins.add(userId);
    if (info.role === 'blood_bank') this.bankStaff.add(userId);
  }

  /** Restores a blood bank staff account's bank after a reload, or sets up the demo bank account. */
  assignBank(userId: string, bankId: string) {
    if (this.banks.some((b) => b.id === bankId)) this.bankOf.set(userId, bankId);
  }

  /** Accounts the auth service stored as suspended stay suspended after a reload. */
  markSuspended(userId: string) {
    this.suspended.add(userId);
  }

  /** The role an account currently has, which an administrator may have changed. */
  accountRole(userId: string): Role | undefined {
    return this.profiles.get(userId)?.role;
  }

  isSuspended(userId: string): boolean {
    return this.suspended.has(userId);
  }

  private noteAccount(userId: string, role: Role, info?: Omit<LocalAccountInfo, 'role'>) {
    const known = this.profiles.get(userId);
    if (info || known) this.profiles.set(userId, { ...(known ?? (info as Omit<LocalAccountInfo, 'role'>)), ...(info ?? {}), role });
  }

  private userOfDonor(code: string): string | undefined {
    for (const [user, c] of this.accounts) if (c === code) return user;
    return undefined;
  }

  private notify(userId: string, kind: string, title: string, body: string, link: string | null) {
    const list = this.inbox.get(userId) ?? [];
    list.unshift({ id: this.nextId('nt'), kind, title, body, link, read: false, createdAt: this.iso() });
    this.inbox.set(userId, list.slice(0, 50));
  }

  /** The bank the signed-in staff account belongs to. */
  private requireBank(): string {
    if (this.role() !== 'blood_bank') throw new Error('Your account cannot do this.');
    const bank = this.bankOf.get(this.user as string);
    if (!bank) throw new Error('Your account is not assigned to a blood bank yet. Ask an administrator.');
    return bank;
  }

  private group(g: string): BloodGroup {
    if (!BLOOD_GROUPS.includes(g as BloodGroup)) throw new Error('Choose a blood group.');
    return g as BloodGroup;
  }

  private stockCell(bank: string, group: BloodGroup) {
    const key = `${bank}|${group}`;
    let cell = this.stock.get(key);
    if (!cell) {
      cell = { units: 0, low: 5, updatedAt: null };
      this.stock.set(key, cell);
    }
    return cell;
  }

  private addStock(bank: string, group: BloodGroup, units: number, reason: string) {
    const cell = this.stockCell(bank, group);
    const before = cell.units;
    cell.units = units;
    cell.updatedAt = this.iso();
    if (units !== before) {
      this.stockLog.unshift({ id: this.nextId('sl'), bankId: bank, group, delta: units - before, unitsAfter: units, reason, createdAt: this.iso() });
    }
  }

  // ---------- roles ----------

  private role(): Role | null {
    if (!this.user || this.suspended.has(this.user)) return null;
    if (this.admins.has(this.user)) return 'admin';
    if (this.reviewers.has(this.user)) return 'reviewer';
    if (this.bankStaff.has(this.user)) return 'blood_bank';
    return this.accounts.has(this.user) ? 'donor' : 'recipient';
  }

  /** Reviewers and administrators work the review queue. */
  private requireReviewer() {
    const role = this.role();
    if (role !== 'reviewer' && role !== 'admin') throw new Error('Only reviewer accounts can do this.');
  }

  private requireAdmin() {
    if (this.role() !== 'admin') throw new Error('Your account cannot do this.');
  }

  private requireRecipient(): string {
    if (this.role() !== 'recipient') throw new Error('Only recipient accounts can do this.');
    return this.user as string;
  }

  private ownRequest(id: string): LocalRequest {
    const r = this.requests.find((x) => x.id === id && !x.archived);
    if (!r || r.requesterId !== this.user) throw new Error('Request not found.');
    return r;
  }

  // ---------- state rules shared by every write ----------

  private contacts30(d: Held): number {
    const since = this.clock() - 30 * DAY;
    return d.contacts.filter((t) => t > since).length;
  }

  private release(donorId: string, requestId: string) {
    const d = this.donors.get(donorId);
    if (d && d.heldBy === requestId) d.heldBy = null;
  }

  private covered(r: LocalRequest): number {
    return r.rows.filter((x) => x.state === 'Accepted' || x.state === 'Donated').length;
  }

  /** Work out a request's status from its donor rows. */
  private refresh(r: LocalRequest) {
    if (r.status === 'Cancelled') return;
    if (this.covered(r) >= r.units) {
      for (const x of r.rows.filter((y) => y.state === 'Sent')) {
        x.state = 'Stood Down';
        x.respondedAt = this.iso();
        this.release(x.donorId, r.id);
      }
      if (r.status !== 'Confirmed') r.confirmedAt = this.iso();
      r.status = 'Confirmed';
      return;
    }
    r.confirmedAt = null;
    r.status = r.round === 0 || r.rows.some((x) => x.state === 'Sent') ? 'Awaiting response' : 'Unfilled';
  }

  /** Lapse unanswered offers and release donors held too long after confirmation. Runs before every read and write. */
  private sweep() {
    const now = this.clock();
    for (const r of this.requests) {
      if (r.archived) continue;
      let changed = false;
      for (const x of r.rows) {
        if (x.state === 'Sent' && Date.parse(x.sentAt) + RESPONSE_MINUTES[r.urgency] * 60_000 <= now) {
          x.state = 'Expired';
          x.respondedAt = this.iso();
          this.release(x.donorId, r.id);
          changed = true;
        }
      }
      if (r.status === 'Confirmed' && r.confirmedAt && Date.parse(r.confirmedAt) + CONFIRMED_HOLD_HOURS * HOUR <= now) {
        for (const x of r.rows) this.release(x.donorId, r.id);
      }
      if (changed) this.refresh(r);
    }
  }

  private closeRequest(r: LocalRequest) {
    for (const x of r.rows) {
      if (x.state === 'Sent' || x.state === 'Accepted') {
        x.state = 'Stood Down';
        x.respondedAt = this.iso();
      }
      this.release(x.donorId, r.id);
    }
    r.status = 'Cancelled';
  }

  // ---------- mapping ----------

  private toDonor(row: Held, sector: string): Donor {
    const holder = row.heldBy ? this.requests.find((r) => r.id === row.heldBy) : undefined;
    return {
      id: row.code,
      code: row.code,
      group: row.group,
      sector: row.sector,
      distanceKm: sectorDistanceKm(row.sector, sector),
      daysSinceDonation: daysSince(row.lastDonationDate, this.clock()),
      available: row.available,
      heldBy: row.heldBy,
      heldUrgency: holder?.urgency ?? null,
      heldAccepted: holder?.rows.some((x) => x.donorId === row.code && x.state === 'Accepted') ?? false,
      contactsLast30d: this.contacts30(row),
      accepted: row.accepted,
      received: row.received,
    };
  }

  private toRow(r: LocalRequest): RequestRow {
    const patient = this.patients.find((p) => p.id === r.patientId);
    return {
      id: r.id, code: r.code, recipientGroup: r.recipientGroup, units: r.units, urgency: r.urgency, sector: r.sector, k: r.k,
      status: r.status, createdAt: r.createdAt, patientId: r.patientId, patientName: patient?.fullName ?? '', hospitalId: r.hospitalId,
      verification: r.verification, flags: r.flags, round: r.round, riskScore: r.riskScore,
      review: this.cases.filter((c) => c.requestId === r.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]?.status ?? null,
      appealNote: r.appealNote,
    };
  }

  // ---------- pool ----------

  async getPool(sector: string) {
    this.sweep();
    return { donors: [...this.donors.values()].map((d) => this.toDonor(d, sector)), source: this.source };
  }

  // ---------- patients and requests ----------

  async listPatients(): Promise<Patient[]> {
    const me = this.requireRecipient();
    return this.patients.filter((p) => p.ownerId === me).map(toPatient);
  }

  async savePatient(input: PatientInput): Promise<Patient> {
    const me = this.requireRecipient();
    const errors = validatePatient(input, new Date(this.clock()));
    if (Object.keys(errors).length > 0) throw new RequestRejectedError(errors);
    const mr = input.mrNumber.trim().toUpperCase();
    const fields = {
      fullName: input.fullName.trim(), mrNumber: mr, hospitalId: input.hospitalId,
      bloodGroup: input.bloodGroup as BloodGroup, birthYear: input.birthYear as number,
    };
    let p = this.patients.find((x) => x.ownerId === me && x.hospitalId === input.hospitalId && x.mrNumber === mr);
    if (p) Object.assign(p, fields);
    else {
      p = { id: this.nextId('pt'), ownerId: me, createdAt: this.iso(), ...fields };
      this.patients.push(p);
    }
    return toPatient(p);
  }

  /** Earlier requests whose picture looks the same: with the same details (same prescription) and with other details (a template). */
  private nearCounts(me: string, patient: LocalPatient, hash: string, pHash: string | null, rx: PrescriptionInput, reading: DocumentReading | null) {
    if (!pHash) return { nearDuplicateUses: 0, nearTemplateUses: 0 };
    const near = this.requests.filter((r) =>
      r.prescription.fileHash !== hash && r.prescription.pHash !== null && hammingHex(r.prescription.pHash, pHash) <= NEAR_DUPLICATE_BITS
      && (r.requesterId !== me || r.patientId !== patient.id));
    // The record number read off each page decides when both gave one; otherwise the typed details do.
    const idLike = (v: string | undefined) => (v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '') || null;
    const mine = idLike(reading?.fields.mrNumber);
    const verdict = (r: (typeof near)[number]): 'same' | 'other' | 'template' => {
      const theirs = idLike(r.prescription.reading?.fields.mrNumber);
      if (mine && theirs) return mine === theirs ? 'same' : 'other';
      const typedSame = r.prescription.pmdcNumber === rx.pmdcNumber.trim().toUpperCase() && r.prescription.issuedOn === rx.issuedOn
        && r.prescription.bloodGroup === rx.bloodGroup && r.prescription.unitsPrescribed === rx.unitsPrescribed;
      return typedSame ? 'same' : 'template';
    };
    const kinds = near.map(verdict);
    const nearDuplicateUses = kinds.filter((k) => k === 'same').length;
    return { nearDuplicateUses, nearTemplateUses: kinds.filter((k) => k === 'template').length };
  }

  private history(me: string, patient: LocalPatient, hash: string, pHash: string | null, rx: PrescriptionInput, reading: DocumentReading | null): RequestHistory {
    const pmdc = rx.pmdcNumber.trim().toUpperCase();
    const now = this.clock();
    return {
      ...this.nearCounts(me, patient, hash, pHash, rx, reading),
      // A follow-up by the same account for the same patient is not reuse.
      documentUses: this.requests.filter((r) => r.prescription.fileHash === hash && (r.requesterId !== me || r.patientId !== patient.id)).length,
      patientGroups: this.patients
        .filter((p) => p.hospitalId === patient.hospitalId && p.mrNumber === patient.mrNumber)
        .map((p) => p.bloodGroup),
      requestsLast24h: this.requests.filter((r) => r.requesterId === me && Date.parse(r.createdAt) > now - DAY).length,
      doctorAccountsLast24h: new Set(this.requests
        .filter((r) => r.requesterId !== me && r.prescription.pmdcNumber === pmdc && Date.parse(r.createdAt) > now - DAY)
        .map((r) => r.requesterId)).size,
      openForPatient: this.requests.filter((r) => r.patientId === patient.id && !r.archived && OPEN.includes(r.status)).length,
      accountFlagged: this.flagged.has(me),
    };
  }

  async submitRequest(input: NewRequestInput): Promise<SubmitResult> {
    this.sweep();
    const me = this.requireRecipient();
    const patient = this.patients.find((p) => p.id === input.patientId && p.ownerId === me);
    if (!patient) throw new RequestRejectedError({ patientName: 'Choose one of your patients.' });
    const doc = input.prescription.document;
    if (!input.file || !doc || (await hashFile(input.file)) !== doc.hash || input.file.size !== doc.size) {
      throw new RequestRejectedError({ document: 'The attached file does not match its details. Attach it again.' });
    }
    const pHash = isPHash(doc.pHash) ? doc.pHash : null;
    const request = { patient, prescription: input.prescription, units: input.units, urgency: input.urgency, reading: input.reading ?? null };
    const history = this.history(me, patient, doc.hash, pHash, input.prescription, input.reading ?? null);
    const now = new Date(this.clock());
    const errors = validateRequest(request, history, now);
    if (Object.keys(errors).length > 0) throw new RequestRejectedError(errors);

    const flags = detectFlags(request, history, now);
    const decision = decide(flags);
    // A look-alike file is saved, closed and can be appealed; any other serious flag is refused and nothing is saved.
    if (decision === 'Rejected' && !isAppealable(flags)) throw new RequestRefusedError(flags);
    const hospital = findHospital(patient.hospitalId)!;
    const rx = input.prescription;
    const id = `local-${this.seq}`;
    const r: LocalRequest = {
      id,
      code: `BR-${this.seq}`,
      requesterId: me,
      archived: false,
      patientId: patient.id,
      recipientGroup: patient.bloodGroup,
      units: input.units,
      urgency: input.urgency,
      sector: hospital.sector,
      hospitalId: hospital.id,
      k: 0,
      status: decision === 'Rejected' ? 'Cancelled' : 'Awaiting response',
      createdAt: this.iso(),
      confirmedAt: null,
      verification: decision,
      flags,
      round: 0,
      riskScore: riskScore(flags),
      appealNote: null,
      prescription: {
        doctorName: rx.doctorName.trim(), pmdcNumber: rx.pmdcNumber.trim().toUpperCase(), hospitalId: rx.hospitalId,
        issuedOn: rx.issuedOn, bloodGroup: rx.bloodGroup as BloodGroup, unitsPrescribed: rx.unitsPrescribed,
        diagnosis: rx.diagnosis.trim(), fileName: doc.name, fileType: doc.type, fileSize: doc.size, fileHash: doc.hash,
        pHash, reading: input.reading ?? null,
      },
      fileUrl: typeof URL.createObjectURL === 'function' ? URL.createObjectURL(input.file) : null,
      rows: [],
      audit: null,
    };
    this.seq += 1;
    this.requests.unshift(r);
    if (decision === 'Review') {
      this.cases.unshift({
        id: this.nextId('rc'), requestId: id, source: 'Automatic', status: 'Open', createdAt: this.iso(), decidedAt: null, note: null,
        reason: flags.filter((f) => (f.weight ?? 0) > 0).sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0)).slice(0, 2).map((f) => f.message).join(' '),
        before: 'Unverified',
      });
    }
    return { id, verification: decision, flags };
  }

  async recordRound(input: RoundInput): Promise<RequestStatus> {
    this.sweep();
    this.requireRecipient();
    const r = this.ownRequest(input.requestId);
    if (r.verification === 'Review') throw new Error('This request is waiting for a review before donors are contacted.');
    if (!(r.status === 'Unfilled' || (r.status === 'Awaiting response' && r.round === 0))) {
      throw new Error('This request is not ready for another round.');
    }
    const round = r.round + 1;
    if (round > MAX_ROUNDS[r.urgency]) throw new Error('This request has used every matching round.');
    if (input.donors.length === 0) throw new Error('Nothing to send.');

    const need = r.units - this.covered(r);
    // Donors: every hard rule again, whatever the screen sent.
    const config = matchConfigFor({ urgency: r.urgency, round });
    const k = contactSetSize(Math.max(1, need), r.urgency);
    if (input.donors.length > k) throw new Error('More donors than this round needs.');
    const takenFrom: LocalRequest[] = [];
    for (const d of input.donors) {
      const row = this.donors.get(d.donorId);
      if (!row) throw new DonorUnavailableError();
      const donor = this.toDonor(row, r.sector);
      const free = donor.heldBy === null || (donor.heldBy !== r.id && canPreempt(r.urgency, donor.heldUrgency, donor.heldAccepted));
      if (
        !isCompatible(r.recipientGroup, donor.group) ||
        !donor.available ||
        !free ||
        r.rows.some((x) => x.donorId === d.donorId) ||
        donor.daysSinceDonation < config.cooldownDays ||
        donor.distanceKm > config.radiusKm ||
        donor.contactsLast30d >= config.contactCap
      ) {
        throw new DonorUnavailableError();
      }
      if (donor.heldBy) takenFrom.push(this.requests.find((x) => x.id === donor.heldBy)!);
    }

    for (const other of takenFrom) {
      for (const x of other.rows) {
        if (x.state === 'Sent' && input.donors.some((d) => d.donorId === x.donorId)) {
          x.state = 'Reassigned';
          x.respondedAt = this.iso();
          this.release(x.donorId, other.id);
        }
      }
      this.refresh(other);
    }
    const sentAt = this.iso();
    for (const d of input.donors) {
      r.rows.push({ id: `${r.id}:${d.donorId}`, ...d, round, state: 'Sent', sentAt, respondedAt: null, feedback: null });
      const row = this.donors.get(d.donorId)!;
      row.heldBy = r.id;
      row.contacts.push(this.clock());
      row.received += 1;
      const asked = this.userOfDonor(d.donorId);
      if (asked) this.notify(asked, 'request', 'Someone needs your blood group', `${r.recipientGroup} needed in ${r.sector} (${r.urgency}). Open the app to accept or decline.`, '/donor');
    }
    r.round = round;
    r.k += input.donors.length;
    if (input.audit.objectives) r.audit = { ...input.audit, objectives: input.audit.objectives };
    this.refresh(r);
    return r.status;
  }

  async listRequests(): Promise<RequestRow[]> {
    this.sweep();
    return this.requests.filter((r) => r.requesterId === this.user && !r.archived).map((r) => this.toRow(r));
  }

  async getRequest(id: string): Promise<RequestDetail | null> {
    this.sweep();
    const r = this.requests.find((x) => x.id === id && !x.archived && x.requesterId === this.user);
    if (!r) return null;
    return {
      ...this.toRow(r),
      audit: r.audit,
      prescription: r.prescription,
      donors: r.rows.map((row) => ({
        id: row.id,
        rank: row.rank,
        round: row.round,
        state: row.state,
        p: row.p,
        cost: row.cost,
        sentAt: row.sentAt,
        deadline: responseDeadline(row.sentAt, r.urgency),
        feedback: row.feedback,
        donor: this.toDonor(this.donors.get(row.donorId) as Held, r.sector),
      })),
    };
  }

  async cancelRequest(id: string) {
    this.sweep();
    this.requireRecipient();
    const r = this.ownRequest(id);
    if (r.status === 'Cancelled') throw new Error('This request is already closed.');
    if (r.rows.some((x) => x.state === 'Donated')) throw new Error('A donation has been confirmed, so this request cannot be cancelled.');
    this.closeRequest(r);
  }

  async respond(requestDonorId: string, state: 'Accepted' | 'Declined'): Promise<RequestStatus> {
    this.sweep();
    if (!this.user) throw new Error('Sign in to respond.');
    const r = this.requests.find((x) => requestDonorId.startsWith(`${x.id}:`));
    const row = r?.rows.find((x) => x.id === requestDonorId);
    if (!r || !row || row.state !== 'Sent' || r.status !== 'Awaiting response') {
      throw new Error('This offer has already been answered or closed.');
    }

    const own = this.accounts.get(this.user) === row.donorId;
    const claimed = [...this.accounts.values()].includes(row.donorId);
    if (!own && !(r.requesterId === this.user && !claimed)) throw new Error('This donor answers from their own account.');

    row.state = state;
    row.respondedAt = this.iso();
    const donor = this.donors.get(row.donorId);
    if (donor) {
      if (state === 'Accepted') donor.accepted += 1;
      else this.release(row.donorId, r.id);
    }
    if (state === 'Accepted') this.notify(r.requesterId, 'accepted', 'A donor accepted your request', `A donor accepted request ${r.code}. Open it to see the details.`, `/recipient/requests/${r.id}`);
    this.refresh(r);
    return r.status;
  }

  async reset() {
    if (!this.user) throw new Error('Sign in first.');
    for (const r of this.requests.filter((x) => x.requesterId === this.user && !x.archived)) {
      if (OPEN.includes(r.status)) this.closeRequest(r);
      for (const row of r.rows) this.release(row.donorId, r.id);
      r.archived = true;
    }
  }

  // ---------- donor ----------

  private ownDonor(): Held | null {
    const code = this.user ? this.accounts.get(this.user) : undefined;
    return code ? (this.donors.get(code) ?? null) : null;
  }

  private donorRows(code: string) {
    return this.requests.flatMap((r) => r.rows.filter((x) => x.donorId === code).map((row) => ({ r, row })));
  }

  async donorProfile(): Promise<DonorProfile | null> {
    this.sweep();
    const d = this.ownDonor();
    if (!d) return null;
    return {
      code: d.code, group: d.group, sector: d.sector, lastDonationDate: d.lastDonationDate,
      daysSinceDonation: daysSince(d.lastDonationDate, this.clock()), available: d.available, accepted: d.accepted,
      received: d.received, onHold: d.heldBy !== null,
      donated: this.donorRows(d.code).filter((x) => x.row.state === 'Donated').length,
      thanks: this.donorRows(d.code)
        .filter((x) => x.row.feedback)
        .map((x) => ({ note: x.row.feedback as string, at: x.row.respondedAt ?? x.row.sentAt }))
        .sort((a, b) => b.at.localeCompare(a.at)),
    };
  }

  async donorOffers(): Promise<DonorOffer[]> {
    this.sweep();
    const d = this.ownDonor();
    if (!d) return [];
    const out: DonorOffer[] = [];
    for (const r of this.requests) {
      if (r.archived) continue;
      const row = r.rows.find((x) => x.donorId === d.code);
      if (!row) continue;
      out.push({
        id: row.id, requestId: r.id, requestCode: r.code, group: r.recipientGroup, units: r.units, urgency: r.urgency,
        sector: r.sector, state: row.state, requestStatus: r.status, offeredAt: row.sentAt,
        deadline: responseDeadline(row.sentAt, r.urgency), hospitalId: r.hospitalId, verification: r.verification,
      });
    }
    return out;
  }

  async setAvailability(available: boolean) {
    const d = this.ownDonor();
    if (!d) throw new Error('Only donor accounts have availability.');
    d.available = available;
  }

  // ---------- reports and confirmation ----------

  async reportRequest(input: { requestId: string; kind: ReportKind; note: string }) {
    this.sweep();
    if (this.role() !== 'donor') throw new Error('Only donors can report a request.');
    const note = input.note.trim();
    if (!REPORT_KINDS.includes(input.kind)) throw new Error('Choose what went wrong.');
    if (note.length < 5 || note.length > 500) throw new Error('Describe what happened in 5 to 500 characters.');
    const code = this.accounts.get(this.user as string);
    const r = this.requests.find((x) => x.id === input.requestId && !x.archived);
    if (!r || !r.rows.some((x) => x.donorId === code)) throw new Error('You can only report requests you were asked about.');
    if (this.reports.some((d) => d.requestId === r.id && d.raiserId === this.user && d.kind === input.kind)) {
      throw new Error('You have already reported this.');
    }
    this.reports.unshift({ id: this.nextId('rp'), requestId: r.id, raiserId: this.user as string, kind: input.kind, note, createdAt: this.iso() });

    // Reports never flag an account by themselves. Several different donors reporting fraud or payment
    // demands against one account open a review case and put the request under review; a reviewer decides.
    const mine = this.requests.filter((x) => x.requesterId === r.requesterId).map((x) => x.id);
    const reporters = new Set(this.reports.filter((d) => FRAUD_KINDS.includes(d.kind) && mine.includes(d.requestId)).map((d) => d.raiserId));
    if (reporters.size >= FRAUD_REPORT_LIMIT) {
      for (const x of this.requests.filter((q) => q.requesterId === r.requesterId && OPEN.includes(q.status) && q.verification !== 'Review')) {
        if (this.cases.some((c) => c.requestId === x.id && c.status === 'Open')) continue;
        this.cases.unshift({
          id: this.nextId('rc'), requestId: x.id, source: 'Donor report', status: 'Open', createdAt: this.iso(), decidedAt: null, note: null,
          reason: `${reporters.size} different donors reported this account for fraud or payment demands.`, before: x.verification,
        });
        x.verification = 'Review';
      }
    }
  }

  async myReports(): Promise<Report[]> {
    if (!this.user) throw new Error('Sign in first.');
    return this.reports
      .filter((d) => d.raiserId === this.user)
      .map((d) => ({ id: d.id, requestId: d.requestId, requestCode: this.requests.find((r) => r.id === d.requestId)?.code ?? '', kind: d.kind, note: d.note, createdAt: d.createdAt }));
  }

  async prescriptionUrl(requestId: string): Promise<string | null> {
    const r = this.requests.find((x) => x.id === requestId && x.requesterId === this.user);
    return r?.fileUrl ?? null;
  }

  // ---------- reviewer ----------

  private toCase(c: LocalCase): ReviewCase {
    const r = this.requests.find((x) => x.id === c.requestId) as LocalRequest;
    return {
      id: c.id, requestId: c.requestId, requestCode: r.code, source: c.source, status: c.status, riskScore: r.riskScore, reason: c.reason,
      urgency: r.urgency, createdAt: c.createdAt, decidedAt: c.decidedAt, note: c.note,
    };
  }

  async listReviewCases(): Promise<ReviewCase[]> {
    this.sweep();
    this.requireReviewer();
    return this.cases.map((c) => this.toCase(c));
  }

  async getReviewCase(id: string): Promise<ReviewDetail | null> {
    this.sweep();
    this.requireReviewer();
    const c = this.cases.find((x) => x.id === id);
    if (!c) return null;
    const r = this.requests.find((x) => x.id === c.requestId) as LocalRequest;
    const patient = this.patients.find((p) => p.id === r.patientId) as LocalPatient;
    const rx = r.prescription;
    const typed: TypedFields = {
      patientName: patient.fullName, mrNumber: patient.mrNumber, doctorName: rx.doctorName, pmdcNumber: rx.pmdcNumber,
      hospitalId: rx.hospitalId, issuedOn: rx.issuedOn, bloodGroup: rx.bloodGroup, unitsPrescribed: rx.unitsPrescribed,
    };
    const theirs = this.requests.filter((x) => x.requesterId === r.requesterId);
    return {
      ...this.toCase(c),
      flags: r.flags,
      patient: { fullName: patient.fullName, mrNumber: patient.mrNumber, hospitalId: patient.hospitalId, bloodGroup: patient.bloodGroup, birthYear: patient.birthYear },
      prescription: rx,
      comparison: rx.reading ? compareFields(typed, rx.reading.fields, (h) => findHospital(h)?.name ?? h) : [],
      reports: this.reports.filter((d) => d.requestId === r.id).map((d) => ({ kind: d.kind, note: d.note, createdAt: d.createdAt })),
      accountHistory: {
        requests: theirs.length,
        refused: this.cases.filter((x) => x.status === 'Refused' && theirs.some((t) => t.id === x.requestId)).length,
        flagged: this.flagged.has(r.requesterId),
      },
      fileUrl: r.fileUrl,
    };
  }

  async decideReview(id: string, outcome: ReviewOutcome, note: string) {
    this.sweep();
    this.requireReviewer();
    const c = this.cases.find((x) => x.id === id);
    if (!c) throw new Error('Case not found.');
    if (c.status !== 'Open') throw new Error('This case has already been decided.');
    const text = note.trim();
    if (text.length < 5 || text.length > 500) throw new Error('Write a note of 5 to 500 characters for the record.');
    const r = this.requests.find((x) => x.id === c.requestId) as LocalRequest;
    if (outcome === 'Clear') {
      c.status = 'Cleared';
      r.verification = c.source === 'Donor report' ? c.before : 'Verified';
    } else {
      c.status = 'Refused';
      this.closeRequest(r);
      if (outcome === 'Fraud') this.flagged.add(r.requesterId);
    }
    c.decidedAt = this.iso();
    c.note = text;
  }

  async appealRequest(id: string, note: string): Promise<void> {
    this.sweep();
    this.requireRecipient();
    const r = this.ownRequest(id);
    if (r.verification !== 'Rejected') throw new Error('Only a rejected request can be appealed.');
    if (r.appealNote !== null) throw new Error('This request has already been appealed.');
    const text = note.trim();
    if (text.length < 10 || text.length > 500) throw new Error('Explain in 10 to 500 characters why the document is genuine.');
    if (this.requests.some((x) => x.patientId === r.patientId && x.id !== r.id && !x.archived && OPEN.includes(x.status))) {
      throw new RequestRejectedError({ duplicate: 'This patient already has an open request. Follow that one, or cancel it before appealing.' });
    }
    r.appealNote = text;
    r.verification = 'Review';
    r.status = 'Awaiting response';
    this.cases.unshift({
      id: this.nextId('rc'), requestId: r.id, source: 'Appeal', status: 'Open', createdAt: this.iso(), decidedAt: null, note: null,
      reason: `${r.flags.filter((f) => f.severity === 'high').map((f) => f.message).join(' ')} Seeker's appeal: ${text}`, before: 'Rejected',
    });
  }

  async confirmDonation(requestDonorId: string, outcome: 'Donated' | 'No show', thanks = '') {
    this.sweep();
    this.requireRecipient();
    const r = this.requests.find((x) => x.requesterId === this.user && !x.archived && requestDonorId.startsWith(`${x.id}:`));
    const row = r?.rows.find((y) => y.id === requestDonorId);
    if (!r || !row || row.state !== 'Accepted') throw new Error('This donor is not waiting to be confirmed.');
    if (r.status !== 'Confirmed') throw new Error('Confirm donors once enough have accepted.');
    const note = thanks.trim();
    if (note.length > 200) throw new Error('Keep the thank-you note to 200 characters.');
    const donor = this.donors.get(row.donorId)!;
    row.state = outcome;
    row.respondedAt = this.iso();
    if (outcome === 'Donated') {
      donor.lastDonationDate = this.iso().slice(0, 10);
      row.feedback = note || null;
    } else {
      donor.accepted = Math.max(0, donor.accepted - 1);
    }
    this.release(row.donorId, r.id);
    if (this.covered(r) < r.units) r.status = 'Unfilled';
    this.refresh(r);
  }

  // ---------- banks and admin ----------

  async listBanks(): Promise<BloodBank[]> {
    return this.banks.filter((b) => b.active).map(({ id, name, sector, kind }) => ({ id, name, sector, kind }));
  }

  private log(action: string, targetType: string, targetId: string, detail: Record<string, unknown>) {
    const who = this.user ? this.profiles.get(this.user)?.fullName ?? '' : '';
    this.actions.unshift({ id: this.nextId('aa'), adminName: who, action, targetType, targetId, detail, createdAt: this.iso() });
  }

  private adminNote(note: string): string {
    const text = note.trim();
    if (text.length < 5 || text.length > 300) throw new Error('Write a note of 5 to 300 characters for the action log.');
    return text;
  }

  private liveRequests() {
    return this.requests.filter((r) => !r.archived);
  }

  async adminOverview(): Promise<AdminOverview> {
    this.sweep();
    this.requireAdmin();
    const roleOf = (id: string): Role => this.profiles.get(id)?.role ?? 'recipient';
    const users = [...this.profiles.keys()];
    const count = (role: Role) => users.filter((u) => roleOf(u) === role).length;
    const live = this.liveRequests();
    const donors = [...this.donors.values()];
    return {
      users: {
        total: users.length, donor: count('donor'), recipient: count('recipient'), bloodBank: count('blood_bank'), reviewer: count('reviewer'),
        admin: count('admin'), flagged: users.filter((u) => this.flagged.has(u)).length, suspended: this.suspended.size,
      },
      donors: { total: donors.length, available: donors.filter((d) => d.available).length, held: donors.filter((d) => d.heldBy !== null).length },
      requests: {
        total: live.length,
        awaiting: live.filter((r) => r.status === 'Awaiting response').length,
        confirmed: live.filter((r) => r.status === 'Confirmed').length,
        unfilled: live.filter((r) => r.status === 'Unfilled').length,
        cancelled: live.filter((r) => r.status === 'Cancelled').length,
        inReview: live.filter((r) => r.verification === 'Review').length,
        rejected: live.filter((r) => r.verification === 'Rejected').length,
        last7Days: live.filter((r) => Date.parse(r.createdAt) > this.clock() - 7 * DAY).length,
      },
      review: { open: this.cases.filter((c) => c.status === 'Open').length, decided: this.cases.filter((c) => c.status !== 'Open').length },
      reportsLast7Days: this.reports.filter((r) => Date.parse(r.createdAt) > this.clock() - 7 * DAY).length,
      banks: { total: this.banks.length, active: this.banks.filter((b) => b.active).length },
    };
  }

  async adminUsers(): Promise<AdminUser[]> {
    this.sweep();
    this.requireAdmin();
    return [...this.profiles.entries()]
      .map(([id, p]) => ({
        id, email: p.email, fullName: p.fullName, role: p.role, flagged: this.flagged.has(id), suspended: this.suspended.has(id),
        createdAt: p.createdAt, requests: this.liveRequests().filter((r) => r.requesterId === id).length,
        donorCode: this.accounts.get(id) ?? null,
      }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async adminSetRole(userId: string, role: StaffRole, note: string) {
    this.sweep();
    this.requireAdmin();
    if (!['recipient', 'blood_bank', 'reviewer', 'admin'].includes(role)) throw new Error('Choose a staff role.');
    const text = this.adminNote(note);
    if (userId === this.user) throw new Error('You cannot do this to your own account.');
    const p = this.profiles.get(userId);
    if (!p) throw new Error('That record no longer exists.');
    if (p.role === 'donor') throw new Error('A donor account is tied to a donor record, so its role is not changed here.');
    if (p.role === role) return;
    this.reviewers.delete(userId);
    this.admins.delete(userId);
    this.bankStaff.delete(userId);
    if (role !== 'blood_bank') this.bankOf.delete(userId);
    if (role === 'reviewer') this.reviewers.add(userId);
    if (role === 'admin') this.admins.add(userId);
    if (role === 'blood_bank') this.bankStaff.add(userId);
    this.profiles.set(userId, { ...p, role });
    this.onAccountChange?.(userId, { role });
    this.log('set-role', 'user', userId, { from: p.role, to: role, note: text });
  }

  async adminSetFlagged(userId: string, flagged: boolean, note: string) {
    this.sweep();
    this.requireAdmin();
    const text = this.adminNote(note);
    if (!this.profiles.has(userId)) throw new Error('That record no longer exists.');
    if (flagged) this.flagged.add(userId);
    else this.flagged.delete(userId);
    this.log(flagged ? 'flag' : 'unflag', 'user', userId, { note: text });
  }

  async adminSetSuspended(userId: string, suspended: boolean, note: string) {
    this.sweep();
    this.requireAdmin();
    const text = this.adminNote(note);
    if (userId === this.user) throw new Error('You cannot do this to your own account.');
    const p = this.profiles.get(userId);
    if (!p) throw new Error('That record no longer exists.');
    if (p.role === 'admin') throw new Error('An administrator account cannot be suspended.');
    if (suspended) {
      this.suspended.add(userId);
      const code = this.accounts.get(userId);
      const donor = code ? this.donors.get(code) : undefined;
      if (donor) donor.available = false;
      for (const r of this.liveRequests().filter((x) => x.requesterId === userId && OPEN.includes(x.status))) this.closeRequest(r);
    } else {
      this.suspended.delete(userId);
    }
    this.onAccountChange?.(userId, { suspended });
    this.log(suspended ? 'suspend' : 'unsuspend', 'user', userId, { note: text });
  }

  async adminRequests(): Promise<AdminRequest[]> {
    this.sweep();
    this.requireAdmin();
    return this.liveRequests()
      .map((r) => ({
        id: r.id, code: r.code, recipientGroup: r.recipientGroup, units: r.units, urgency: r.urgency, sector: r.sector, status: r.status,
        verification: r.verification, riskScore: r.riskScore,
        review: this.cases.filter((c) => c.requestId === r.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]?.status ?? null,
        round: r.round, k: r.k, createdAt: r.createdAt, requesterId: r.requesterId, requesterName: this.profiles.get(r.requesterId)?.fullName ?? '',
      }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async adminCancelRequest(id: string, note: string) {
    this.sweep();
    this.requireAdmin();
    const text = this.adminNote(note);
    const r = this.requests.find((x) => x.id === id && !x.archived);
    if (!r) throw new Error('That record no longer exists.');
    if (r.status === 'Cancelled') throw new Error('This request is already closed.');
    if (r.rows.some((x) => x.state === 'Donated')) throw new Error('A donation has been confirmed, so this request cannot be cancelled.');
    this.closeRequest(r);
    this.log('cancel-request', 'request', r.code, { note: text });
  }

  async adminDonors(): Promise<AdminDonor[]> {
    this.sweep();
    this.requireAdmin();
    const claimed = new Set(this.accounts.values());
    return [...this.donors.values()]
      .map((d) => ({
        id: d.code, code: d.code, group: d.group, sector: d.sector, lastDonationDate: d.lastDonationDate, available: d.available,
        accepted: d.accepted, received: d.received, contacts30d: this.contacts30(d), onHold: d.heldBy !== null, hasAccount: claimed.has(d.code),
      }))
      .sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));
  }

  async adminSetDonorAvailable(id: string, available: boolean, note: string) {
    this.sweep();
    this.requireAdmin();
    const text = this.adminNote(note);
    const d = this.donors.get(id);
    if (!d) throw new Error('That record no longer exists.');
    d.available = available;
    this.log('donor-availability', 'donor', d.code, { available, note: text });
  }

  async adminReports(): Promise<AdminReport[]> {
    this.sweep();
    this.requireAdmin();
    return this.reports
      .map((x) => ({
        id: x.id, requestId: x.requestId, requestCode: this.requests.find((r) => r.id === x.requestId)?.code ?? '', kind: x.kind, note: x.note,
        createdAt: x.createdAt,
      }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async adminMatchAudit(): Promise<AdminMatchAudit[]> {
    this.sweep();
    this.requireAdmin();
    return this.liveRequests()
      .filter((r) => r.audit)
      .map((r) => {
        const a = r.audit as AuditRow;
        return {
          id: `audit-${r.id}`, requestCode: r.code, algorithm: a.algorithm, engineVersion: a.engineVersion, poolSize: a.poolSize,
          eligibleSize: a.eligibleSize, frontSize: a.frontSize, evaluated: a.evaluated, shortlisted: a.shortlisted, createdAt: r.createdAt,
        };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async adminActions(): Promise<AdminAction[]> {
    this.requireAdmin();
    return [...this.actions];
  }

  async adminBanks(): Promise<AdminBank[]> {
    this.requireAdmin();
    return [...this.banks].sort((a, b) => a.name.localeCompare(b.name));
  }

  async adminSaveBank(input: BankInput): Promise<string> {
    this.requireAdmin();
    const name = input.name.trim();
    if (name.length < 3 || name.length > 80) throw new Error('Give the bank a name of 3 to 80 characters.');
    if (!['Government', 'Non-profit', 'Hospital'].includes(input.kind)) throw new Error('Choose Government, Non-profit or Hospital.');
    if (!SECTORS.some((x) => x.id === input.sector)) throw new Error('Choose a sector from the list.');
    const existing = input.id ? this.banks.find((b) => b.id === input.id) : undefined;
    if (existing) {
      Object.assign(existing, { name, sector: input.sector, kind: input.kind, active: input.active });
    } else {
      this.bankSeq += 1;
      this.banks.push({ id: input.id || `BB-L${this.bankSeq}`, name, sector: input.sector, kind: input.kind, active: input.active });
    }
    const id = existing?.id ?? this.banks[this.banks.length - 1].id;
    this.log(existing ? 'update-bank' : 'add-bank', 'bank', id, { name, sector: input.sector, kind: input.kind, active: input.active });
    return id;
  }

  // ---------- bank staff ----------

  async adminBankStaff(): Promise<BankStaff[]> {
    this.requireAdmin();
    return [...this.profiles.entries()]
      .filter(([, p]) => p.role === 'blood_bank')
      .map(([id, p]) => ({ userId: id, email: p.email, fullName: p.fullName, bankId: this.bankOf.get(id) ?? null, suspended: this.suspended.has(id) }))
      .sort((a, b) => a.fullName.localeCompare(b.fullName));
  }

  async adminSetBankStaff(userId: string, bankId: string, note: string) {
    this.requireAdmin();
    const text = this.adminNote(note);
    if (userId === this.user) throw new Error('You cannot do this to your own account.');
    if (!this.banks.some((b) => b.id === bankId)) throw new Error('That record no longer exists.');
    const p = this.profiles.get(userId);
    if (!p) throw new Error('That record no longer exists.');
    if (p.role === 'donor') throw new Error('A donor account is tied to a donor record, so its role is not changed here.');
    if (p.role === 'admin') throw new Error('An administrator account cannot be suspended.');
    this.reviewers.delete(userId);
    this.bankStaff.add(userId);
    this.bankOf.set(userId, bankId);
    this.profiles.set(userId, { ...p, role: 'blood_bank' });
    this.onAccountChange?.(userId, { role: 'blood_bank', bankId });
    this.log('set-bank-staff', 'user', userId, { bank: bankId, from: p.role, note: text });
  }

  async bankOverview(): Promise<BankOverview> {
    const id = this.requireBank();
    const bank = this.banks.find((b) => b.id === id)!;
    const since = this.clock() - 30 * DAY;
    return {
      bank: { id: bank.id, name: bank.name, sector: bank.sector, kind: bank.kind },
      stock: BLOOD_GROUPS.map((g) => {
        const c = this.stock.get(`${id}|${g}`);
        return { group: g, units: c?.units ?? 0, lowThreshold: c?.low ?? 5, updatedAt: c?.updatedAt ?? null };
      }),
      donations30d: this.bankDonationLog.filter((d) => d.bankId === id && Date.parse(d.createdAt) > since).reduce((n, d) => n + d.units, 0),
      campaigns30d: this.campaignLog.filter((c) => c.bankId === id && Date.parse(c.createdAt) > since).length,
    };
  }

  async bankStockHistory(group?: BloodGroup): Promise<StockLogRow[]> {
    const id = this.requireBank();
    return this.stockLog.filter((l) => l.bankId === id && (!group || l.group === group)).slice(0, 50).map(dropBank);
  }

  async bankSetStock(group: BloodGroup, units: number, reason = '') {
    const id = this.requireBank();
    this.group(group);
    if (!Number.isInteger(units) || units < 0 || units > 10000) throw new Error('Enter a whole number of units from 0 to 10,000.');
    const text = reason.trim();
    if (text.length > 200) throw new Error('Keep the reason to 200 characters.');
    this.addStock(id, group, units, text || 'Stock count');
  }

  async bankSetThreshold(group: BloodGroup, threshold: number) {
    const id = this.requireBank();
    this.group(group);
    if (!Number.isInteger(threshold) || threshold < 0 || threshold > 1000) throw new Error('Enter a whole number of units from 0 to 10,000.');
    this.stockCell(id, group).low = threshold;
  }

  async bankRecordDonation(input: { donorCode: string; group: BloodGroup; units: number }) {
    const id = this.requireBank();
    const group = this.group(input.group);
    if (!Number.isInteger(input.units) || input.units < 1 || input.units > 2) throw new Error('Enter a whole number of units from 0 to 10,000.');
    const code = input.donorCode.trim().toUpperCase();
    if (code) {
      const d = this.donors.get(code);
      if (!d) throw new Error('That record no longer exists.');
      if (d.group !== group) throw new Error('That donor has a different blood group.');
      if (daysSince(d.lastDonationDate, this.clock()) < 90) throw new Error('That donor gave blood less than 90 days ago.');
      d.lastDonationDate = this.isoDaysAgo(0);
      d.daysSinceDonation = 0;
      const user = this.userOfDonor(code);
      const bankName = this.banks.find((b) => b.id === id)?.name ?? 'the bank';
      if (user) this.notify(user, 'donation', 'Thank you for donating', `Your donation at ${bankName} was recorded. You can donate again in 90 days.`, '/donor');
    }
    this.bankDonationLog.unshift({
      id: this.nextId('bd'), bankId: id, donorCode: code || null, group, units: input.units,
      donatedOn: this.isoDaysAgo(0), createdAt: this.iso(),
    });
    this.addStock(id, group, this.stockCell(id, group).units + input.units, `Donation${code ? ` by ${code}` : ' (walk-in)'}`);
  }

  async bankDonations(): Promise<BankDonation[]> {
    const id = this.requireBank();
    return this.bankDonationLog.filter((d) => d.bankId === id).slice(0, 50).map(dropBank);
  }

  async bankCampaigns(): Promise<Campaign[]> {
    const id = this.requireBank();
    return this.campaignLog.filter((c) => c.bankId === id).slice(0, 30).map(dropBank);
  }

  async bankCreateCampaign(input: { group: BloodGroup; sectors: string[]; message: string }): Promise<CampaignResult> {
    const id = this.requireBank();
    const group = this.group(input.group);
    const message = input.message.trim();
    if (message.length < 10 || message.length > 300) throw new Error('Write the message in 10 to 300 characters.');
    if (input.sectors.some((x) => !SECTORS.some((sec) => sec.id === x))) throw new Error('Choose a sector from the list.');
    const today = this.clock() - DAY;
    if (this.campaignLog.filter((c) => c.bankId === id && Date.parse(c.createdAt) > today).length >= 5) {
      throw new Error('This bank has sent 5 campaigns today. Try again tomorrow.');
    }
    const bankName = this.banks.find((b) => b.id === id)?.name ?? 'A blood bank';
    const eligible = [...this.donors.values()].filter(
      (d) => d.group === group && d.available && !d.heldBy && daysSince(d.lastDonationDate, this.clock()) >= 90
        && (input.sectors.length === 0 || input.sectors.includes(d.sector)),
    );
    const cutoff = this.clock() - 14 * DAY;
    let audience = 0;
    for (const d of eligible) {
      const user = this.userOfDonor(d.code);
      if (!user) continue;
      if ((this.inbox.get(user) ?? []).some((n) => n.kind === 'campaign' && Date.parse(n.createdAt) > cutoff)) continue;
      this.notify(user, 'campaign', `${bankName} needs ${group} donors`, message, '/donor');
      audience += 1;
    }
    const campaign = { id: this.nextId('cp'), bankId: id, group, sectors: [...input.sectors], message, audience, createdAt: this.iso() };
    this.campaignLog.unshift(campaign);
    return { id: campaign.id, audience, eligible: eligible.length };
  }

  async bankPartners(): Promise<BloodBank[]> {
    const id = this.requireBank();
    return this.banks.filter((b) => b.active && b.id !== id).map((b) => ({ id: b.id, name: b.name, sector: b.sector, kind: b.kind })).sort((a, b) => a.name.localeCompare(b.name));
  }

  // ---------- messaging ----------

  private firstName(userId: string): string {
    return (this.profiles.get(userId)?.fullName ?? '').split(' ')[0] || 'Someone';
  }

  /** The two people on an accepted offer. Throws unless the caller is one of them and the donor accepted. */
  private party(rowId: string) {
    if (!this.user) throw new Error('Sign in first.');
    const r = this.requests.find((x) => rowId.startsWith(`${x.id}:`));
    const row = r?.rows.find((x) => x.id === rowId);
    const donorUser = row ? this.userOfDonor(row.donorId) : undefined;
    if (!r || !row || !donorUser || !['Accepted', 'Donated', 'No show'].includes(row.state) || (this.user !== donorUser && this.user !== r.requesterId)) {
      throw new Error('Your account cannot do this.');
    }
    return { r, row, donorUser, seekerUser: r.requesterId };
  }

  async myConversations(): Promise<ConversationSummary[]> {
    if (!this.user) throw new Error('Sign in first.');
    const out: (ConversationSummary & { sort: number })[] = [];
    for (const r of this.requests) {
      if (r.archived) continue;
      for (const row of r.rows) {
        const donorUser = this.userOfDonor(row.donorId);
        if (!donorUser || !['Accepted', 'Donated', 'No show'].includes(row.state)) continue;
        if (this.user !== donorUser && this.user !== r.requesterId) continue;
        const last = (this.chat.get(row.id) ?? []).at(-1);
        out.push({
          id: row.id, requestCode: r.code, otherName: this.firstName(this.user === donorUser ? r.requesterId : donorUser), group: r.recipientGroup,
          open: row.state === 'Accepted' && r.status !== 'Cancelled', lastMessage: last?.body ?? null,
          lastAt: last ? new Date(last.at).toISOString() : null, lastMine: last ? last.senderId === this.user : null,
          sort: last?.at ?? Date.parse(row.respondedAt ?? row.sentAt),
        });
      }
    }
    return out.sort((a, b) => b.sort - a.sort).map((c) => ({
      id: c.id, requestCode: c.requestCode, otherName: c.otherName, group: c.group, open: c.open,
      lastMessage: c.lastMessage, lastAt: c.lastAt, lastMine: c.lastMine,
    }));
  }

  async listMessages(requestDonorId: string): Promise<ChatMessage[]> {
    this.party(requestDonorId);
    return (this.chat.get(requestDonorId) ?? []).slice(0, 500).map((m) => ({ id: m.id, mine: m.senderId === this.user, body: m.body, createdAt: new Date(m.at).toISOString() }));
  }

  async sendMessage(requestDonorId: string, body: string) {
    const { r, row, donorUser, seekerUser } = this.party(requestDonorId);
    if (row.state !== 'Accepted' || r.status === 'Cancelled') throw new Error('This conversation is closed.');
    const text = body.trim();
    if (text.length < 1 || text.length > 500) throw new Error('Write a message of 1 to 500 characters.');
    const list = this.chat.get(requestDonorId) ?? [];
    if (list.filter((m) => m.senderId === this.user && m.at > this.clock() - HOUR).length >= 30) throw new Error('You are sending messages too fast. Try again in a while.');
    list.push({ id: this.nextId('ms'), senderId: this.user as string, body: text, at: this.clock() });
    this.chat.set(requestDonorId, list);
    const other = this.user === donorUser ? seekerUser : donorUser;
    this.notify(other, 'message', `New message from ${this.firstName(this.user as string)}`, text.slice(0, 120),
      `${other === donorUser ? '/donor' : '/recipient'}/messages/${requestDonorId}`);
  }

  // ---------- your own data ----------

  async exportMyData(): Promise<Record<string, unknown>> {
    if (!this.user) throw new Error('Sign in first.');
    const me = this.profiles.get(this.user);
    const donor = this.ownDonor();
    const mine = this.requests.filter((r) => r.requesterId === this.user);
    return {
      exportedAt: this.iso(),
      account: me ? { id: this.user, email: me.email, fullName: me.fullName, role: me.role, createdAt: me.createdAt } : { id: this.user },
      donor: donor ? { code: donor.code, blood_group: donor.group, sector_id: donor.sector, last_donation_date: donor.lastDonationDate, available: donor.available, accepted_count: donor.accepted, received_count: donor.received } : null,
      patients: this.patients.filter((p) => p.ownerId === this.user).map((p) => ({ fullName: p.fullName, mrNumber: p.mrNumber, hospitalId: p.hospitalId, bloodGroup: p.bloodGroup, birthYear: p.birthYear })),
      requests: mine.map((r) => ({ code: r.code, bloodGroup: r.recipientGroup, units: r.units, urgency: r.urgency, sector: r.sector, status: r.status, createdAt: r.createdAt })),
      reportsYouFiled: this.reports.filter((x) => x.raiserId === this.user).map((x) => ({ kind: x.kind, note: x.note, createdAt: x.createdAt })),
      messagesYouSent: [...this.chat.values()].flat().filter((m) => m.senderId === this.user).map((m) => ({ body: m.body, createdAt: new Date(m.at).toISOString() })),
      notifications: (this.inbox.get(this.user) ?? []).map((n) => ({ title: n.title, body: n.body, createdAt: n.createdAt })),
    };
  }

  async closeMyAccount() {
    if (!this.user) throw new Error('Sign in first.');
    const role = this.role();
    if (role !== 'donor' && role !== 'recipient') throw new Error('Staff accounts are removed by an administrator.');
    const me = this.user;
    for (const r of this.requests.filter((x) => x.requesterId === me && !x.archived)) {
      if (OPEN.includes(r.status)) this.closeRequest(r);
    }
    const code = this.accounts.get(me);
    if (code) {
      const d = this.donors.get(code);
      if (d) d.available = false;
      this.accounts.delete(me);
    }
    this.inbox.delete(me);
    for (const [k, list] of this.chat) this.chat.set(k, list.filter((m) => m.senderId !== me));
    for (const p of this.patients) if (p.ownerId === me) p.fullName = 'Removed';
    const info = this.profiles.get(me);
    if (info) this.profiles.set(me, { ...info, fullName: 'Closed account' });
    this.suspended.add(me);
    this.onAccountChange?.(me, { suspended: true });
  }

  // ---------- notifications ----------

  async myNotifications(): Promise<AppNotification[]> {
    if (!this.user) throw new Error('Sign in first.');
    return [...(this.inbox.get(this.user) ?? [])];
  }

  async markNotificationsRead(id?: string) {
    if (!this.user) throw new Error('Sign in first.');
    for (const n of this.inbox.get(this.user) ?? []) if (!id || n.id === id) n.read = true;
  }
}
