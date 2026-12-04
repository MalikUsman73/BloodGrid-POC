import type { MatchOutcome } from '../engine';
import type { Role } from '../auth/types';
import type { BloodGroup, Donor, ObjectiveValues, Urgency } from '../engine';
import type { FieldComparison } from '../fraud';
import type { BankKind, BloodBank, DocumentReading, Flag, PatientInput, PrescriptionInput } from '../workflow';

export type DataSource = 'supabase' | 'local';
/**
 * Awaiting response: donors are being asked. Confirmed: enough donors accepted. Unfilled: the round
 * ended short, and another round can run. Cancelled: withdrawn, or closed after fraud reports.
 */
export type RequestStatus = 'Awaiting response' | 'Confirmed' | 'Unfilled' | 'Cancelled';
/**
 * Expired: no answer in time. Reassigned: taken by a critical request before answering. Donated and
 * No show: confirmed by the seeker after the donor was due.
 */
export type DonorState = 'Sent' | 'Accepted' | 'Declined' | 'Stood Down' | 'Expired' | 'Reassigned' | 'Donated' | 'No show';
/**
 * Unverified: the request went ahead, but BloodGrid's checks found something minor, and donors are told.
 * Review: held for a reviewer, and donors are not contacted until it is cleared.
 */
export type Verification = 'Verified' | 'Unverified' | 'Review' | 'Rejected';
/** What a donor can report about a request. Reports open a review case; a reviewer decides whether the account is flagged. */
export const REPORT_KINDS = ['Asked for payment', 'Suspected fraud', 'Wrong details', 'Other'] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];

export interface Pool {
  donors: Donor[];
  source: DataSource;
}

export interface Patient {
  id: string;
  fullName: string;
  mrNumber: string;
  hospitalId: string;
  bloodGroup: BloodGroup;
  birthYear: number;
  createdAt: string;
}

/** The prescription as stored. The file itself is kept in private storage; only its details are here. */
export interface PrescriptionRecord {
  doctorName: string;
  pmdcNumber: string;
  hospitalId: string;
  issuedOn: string;
  bloodGroup: BloodGroup;
  unitsPrescribed: number;
  diagnosis: string;
  fileName: string;
  fileType: string;
  fileSize: number;
  fileHash: string;
  /** Perceptual hash of an image file, used to find look-alike uploads. */
  pHash: string | null;
  /** What OCR read from the document when it was attached, if it could be read. */
  reading: DocumentReading | null;
}

export interface RequestRow {
  id: string;
  code: string;
  recipientGroup: BloodGroup;
  units: number;
  urgency: Urgency;
  sector: string;
  /** Donors notified across all rounds. */
  k: number;
  status: RequestStatus;
  createdAt: string;
  patientId: string;
  patientName: string;
  hospitalId: string;
  verification: Verification;
  flags: Flag[];
  /** Matching rounds run so far. Zero until the first round. */
  round: number;
  /** Sum of the weights of the flags found when the request was submitted. */
  riskScore: number;
  /** State of the review case for this request, if one was opened. */
  review: ReviewStatus | null;
  /** The seeker's note when they appealed a rejection; null if not appealed. */
  appealNote: string | null;
}

export interface RequestDonorRow {
  id: string;
  rank: number;
  round: number;
  state: DonorState;
  p: number;
  cost: number;
  sentAt: string;
  /** When an unanswered offer lapses. */
  deadline: string;
  /** The seeker's thank-you note, once they confirmed the donation. */
  feedback: string | null;
  donor: Omit<Donor, 'distanceKm'> & { distanceKm: number };
}

/** A donor's report about a request, kept as a record. The requester is never named. */
export interface Report {
  id: string;
  requestId: string;
  requestCode: string;
  kind: ReportKind;
  note: string;
  createdAt: string;
}

export interface AuditRow {
  algorithm: string;
  engineVersion: string;
  poolSize: number;
  eligibleSize: number;
  frontSize: number;
  evaluated: number;
  shortlisted: boolean;
  objectives: ObjectiveValues;
}

export interface RequestDetail extends RequestRow {
  donors: RequestDonorRow[];
  audit: AuditRow | null;
  prescription: PrescriptionRecord;
}

/** A donor's own record, as the donor sees it. Never includes anyone else's details. */
export interface DonorProfile {
  code: string;
  group: BloodGroup;
  sector: string;
  lastDonationDate: string;
  daysSinceDonation: number;
  available: boolean;
  accepted: number;
  received: number;
  onHold: boolean;
  /** Donations the seekers confirmed. */
  donated: number;
  /** Thank-you notes from seekers, newest first. The seeker is never named. */
  thanks: { note: string; at: string }[];
}

/** A request that asked this donor to help. The recipient's identity is never included. */
export interface DonorOffer {
  id: string;
  requestId: string;
  requestCode: string;
  group: BloodGroup;
  units: number;
  urgency: Urgency;
  sector: string;
  state: DonorState;
  requestStatus: RequestStatus;
  offeredAt: string;
  deadline: string;
  hospitalId: string;
  /** Unverified means BloodGrid could not check every detail of the request. */
  verification: Verification;
}

export interface NewRequestInput {
  patientId: string;
  prescription: PrescriptionInput;
  /** OCR result for the file. Advisory: the browser produced it. */
  reading?: DocumentReading | null;
  /** The prescription file. Its hash must match prescription.document.hash. */
  file: Blob | null;
  units: number;
  urgency: Urgency;
}

export interface SubmitResult {
  id: string;
  verification: Verification;
  flags: Flag[];
}

export interface RoundInput {
  requestId: string;
  donors: { donorId: string; rank: number; p: number; cost: number }[];
  audit: Omit<AuditRow, 'objectives'> & { poolHash: string; objectives: ObjectiveValues | null };
}

export type ReviewStatus = 'Open' | 'Cleared' | 'Refused';
/** Why a case was opened: the risk score put it there, or donors reported the request. */
export type ReviewSource = 'Automatic' | 'Donor report' | 'Appeal';
/** A reviewer's decision. Fraud refuses the request and flags the requester's account. */
export type ReviewOutcome = 'Clear' | 'Refuse' | 'Fraud';

export interface ReviewCase {
  id: string;
  requestId: string;
  requestCode: string;
  source: ReviewSource;
  status: ReviewStatus;
  riskScore: number;
  /** One line on why the case exists. */
  reason: string;
  urgency: Urgency;
  createdAt: string;
  decidedAt: string | null;
  note: string | null;
}

/** Everything a reviewer needs on one case. Only reviewers can read it. */
export interface ReviewDetail extends ReviewCase {
  flags: Flag[];
  patient: Pick<Patient, 'fullName' | 'mrNumber' | 'hospitalId' | 'bloodGroup' | 'birthYear'>;
  prescription: PrescriptionRecord;
  /** Typed against read, field by field. Empty when the document was not read. */
  comparison: FieldComparison[];
  /** Donor reports on this request. The donor is never named. */
  reports: { kind: ReportKind; note: string; createdAt: string }[];
  /** The same account's other requests, as counts. */
  accountHistory: { requests: number; refused: number; flagged: boolean };
  fileUrl: string | null;
}


// ---------- admin ----------

/** Roles an administrator can give. Donor accounts are tied to a donor record, so they are not changed here. */
export type StaffRole = Exclude<Role, 'donor'>;

export interface AdminOverview {
  users: { total: number; donor: number; recipient: number; bloodBank: number; reviewer: number; admin: number; flagged: number; suspended: number };
  donors: { total: number; available: number; held: number };
  requests: { total: number; awaiting: number; confirmed: number; unfilled: number; cancelled: number; inReview: number; rejected: number; last7Days: number };
  review: { open: number; decided: number };
  reportsLast7Days: number;
  banks: { total: number; active: number };
}

export interface AdminUser {
  id: string;
  email: string;
  fullName: string;
  role: Role;
  flagged: boolean;
  suspended: boolean;
  createdAt: string;
  requests: number;
  /** Donor code, for donor accounts. */
  donorCode: string | null;
}

export interface AdminRequest {
  id: string;
  code: string;
  recipientGroup: BloodGroup;
  units: number;
  urgency: Urgency;
  sector: string;
  status: RequestStatus;
  verification: Verification;
  riskScore: number;
  review: ReviewStatus | null;
  round: number;
  k: number;
  createdAt: string;
  requesterId: string;
  requesterName: string;
}

export interface AdminDonor {
  id: string;
  code: string;
  group: BloodGroup;
  sector: string;
  lastDonationDate: string;
  available: boolean;
  accepted: number;
  received: number;
  contacts30d: number;
  onHold: boolean;
  hasAccount: boolean;
}

/** A donor report seen by an administrator. The donor who reported is not named. */
export interface AdminReport {
  id: string;
  requestId: string;
  requestCode: string;
  kind: ReportKind;
  note: string;
  createdAt: string;
}

export interface AdminMatchAudit {
  id: string;
  requestCode: string;
  algorithm: string;
  engineVersion: string;
  poolSize: number;
  eligibleSize: number;
  frontSize: number;
  evaluated: number;
  shortlisted: boolean;
  createdAt: string;
}

export interface AdminAction {
  id: string;
  adminName: string;
  action: string;
  targetType: string;
  targetId: string;
  detail: Record<string, unknown>;
  createdAt: string;
}

export interface AdminBank extends BloodBank {
  active: boolean;
}

export interface BankInput {
  /** Absent for a new bank. */
  id?: string;
  name: string;
  sector: string;
  kind: BankKind;
  active: boolean;
}

/** One blood group in a bank's stock. Plain counts typed in by the bank; not a forecast. */
export interface BankStockRow {
  group: BloodGroup;
  units: number;
  /** At or below this many units the group shows as low. */
  lowThreshold: number;
  updatedAt: string | null;
}

export interface BankOverview {
  bank: { id: string; name: string; sector: string; kind: BankKind };
  stock: BankStockRow[];
  donations30d: number;
  campaigns30d: number;
}

export interface StockLogRow {
  id: string;
  group: BloodGroup;
  delta: number;
  unitsAfter: number;
  reason: string;
  createdAt: string;
}

export interface BankDonation {
  id: string;
  /** Absent for a walk-in donor who is not registered. */
  donorCode: string | null;
  group: BloodGroup;
  units: number;
  donatedOn: string;
  createdAt: string;
}

export interface Campaign {
  id: string;
  group: BloodGroup;
  sectors: string[];
  message: string;
  /** How many donors were notified. */
  audience: number;
  createdAt: string;
}

export interface CampaignResult {
  id: string;
  audience: number;
  /** Donors of that group who are available and past the rest period in those sectors, whether or not they have an account. */
  eligible: number;
}

export interface BankStaff {
  userId: string;
  email: string;
  fullName: string;
  bankId: string | null;
  suspended: boolean;
}

export interface AppNotification {
  id: string;
  kind: string;
  title: string;
  body: string;
  link: string | null;
  read: boolean;
  createdAt: string;
}

/** A conversation between a seeker and a donor who accepted. Each side sees the other's first name only. */
export interface ConversationSummary {
  /** The accepted offer the conversation belongs to. */
  id: string;
  requestCode: string;
  otherName: string;
  group: BloodGroup;
  /** False once the donor has donated, did not come, or the request was cancelled: readable, not writable. */
  open: boolean;
  lastMessage: string | null;
  lastAt: string | null;
  lastMine: boolean | null;
}

export interface ChatMessage {
  id: string;
  mine: boolean;
  body: string;
  createdAt: string;
}

/** The bank's own status for a group: Low at or under its threshold, Empty at zero. */
export const stockStatus = (row: Pick<BankStockRow, 'units' | 'lowThreshold'>): 'Empty' | 'Low' | 'OK' =>
  row.units === 0 ? 'Empty' : row.units <= row.lowThreshold ? 'Low' : 'OK';

/**
 * Everything the screens read and write. Both implementations enforce the same rules: the in-memory
 * one in TypeScript, the Supabase one in database functions, so the browser can never skip a check.
 */
export interface Repository {
  readonly source: DataSource;
  getPool(sector: string): Promise<Pool>;

  // Recipient: patients and requests
  listPatients(): Promise<Patient[]>;
  /** Adds a patient, or updates the caller's record with the same hospital and record number. */
  savePatient(input: PatientInput): Promise<Patient>;
  /** Checks the request by the verification rules and saves it, or throws RequestRefusedError. */
  submitRequest(input: NewRequestInput): Promise<SubmitResult>;
  /** Saves one matching round: the donors to notify. Returns the request status after it. */
  recordRound(input: RoundInput): Promise<RequestStatus>;
  /**
   * Present only where the server picks the donors (the API). The caller asks for a round and gets back what the server
   * chose; it cannot name donors itself. Without it, the round runs here with `recordRound`.
   */
  runMatching?(requestId: string): Promise<{ status: RequestStatus; outcome: MatchOutcome }>;
  listRequests(): Promise<RequestRow[]>;
  getRequest(id: string): Promise<RequestDetail | null>;
  cancelRequest(id: string): Promise<void>;
  /**
   * Appeals a rejected request (one the look-alike check refused). The note says why the document is genuine; the
   * request goes to a reviewer and can be appealed once.
   */
  appealRequest(id: string, note: string): Promise<void>;
  respond(requestDonorId: string, state: 'Accepted' | 'Declined'): Promise<RequestStatus>;
  /**
   * The seeker confirms whether an accepted donor came. "Donated" starts the donor's rest period and may
   * carry a thank-you note; "No show" frees the place so another round can run.
   */
  confirmDonation(requestDonorId: string, outcome: 'Donated' | 'No show', thanks?: string): Promise<void>;
  /** Archives the caller's own requests and releases the donors they held. */
  reset(): Promise<void>;

  // Donor
  donorProfile(): Promise<DonorProfile | null>;
  donorOffers(): Promise<DonorOffer[]>;
  setAvailability(available: boolean): Promise<void>;

  /** A donor reports a request they were asked about. Several donors reporting fraud flags the account. */
  reportRequest(input: { requestId: string; kind: ReportKind; note: string }): Promise<void>;
  /** The caller's own reports. */
  myReports(): Promise<Report[]>;
  /** Prescription file of the caller's own request, for them to view again. */
  prescriptionUrl(requestId: string): Promise<string | null>;

  // Reviewer
  /** Open and decided cases, newest first. Reviewer accounts only. */
  listReviewCases(): Promise<ReviewCase[]>;
  getReviewCase(id: string): Promise<ReviewDetail | null>;
  /** Clears a case (the request goes ahead), refuses it, or refuses it and flags the account. */
  decideReview(id: string, outcome: ReviewOutcome, note: string): Promise<void>;

  /** Registered, active blood banks, shown to seekers on a critical request. */
  listBanks(): Promise<BloodBank[]>;

  // Admin. Every call below is for administrator accounts only, and every write needs a note for the action log.
  adminOverview(): Promise<AdminOverview>;
  adminUsers(): Promise<AdminUser[]>;
  /** Changes a staff role. Not for donor accounts, and never your own. */
  adminSetRole(userId: string, role: StaffRole, note: string): Promise<void>;
  adminSetFlagged(userId: string, flagged: boolean, note: string): Promise<void>;
  /** Suspending bans sign-in, closes the account's open requests and takes a donor out of the pool. */
  adminSetSuspended(userId: string, suspended: boolean, note: string): Promise<void>;
  adminRequests(): Promise<AdminRequest[]>;
  adminCancelRequest(id: string, note: string): Promise<void>;
  adminDonors(): Promise<AdminDonor[]>;
  adminSetDonorAvailable(id: string, available: boolean, note: string): Promise<void>;
  adminReports(): Promise<AdminReport[]>;
  adminMatchAudit(): Promise<AdminMatchAudit[]>;
  adminActions(): Promise<AdminAction[]>;
  adminBanks(): Promise<AdminBank[]>;
  /** Adds a bank, or updates the one with the given id. Returns the bank's id. */
  adminSaveBank(input: BankInput): Promise<string>;
  adminBankStaff(): Promise<BankStaff[]>;
  /** Makes an existing non-donor account staff of one bank, or moves them to another. */
  adminSetBankStaff(userId: string, bankId: string, note: string): Promise<void>;

  // Blood bank staff. Every call below is for blood bank accounts assigned to a bank, and only reaches that bank's data.
  bankOverview(): Promise<BankOverview>;
  bankStockHistory(group?: BloodGroup): Promise<StockLogRow[]>;
  bankSetStock(group: BloodGroup, units: number, reason?: string): Promise<void>;
  bankSetThreshold(group: BloodGroup, threshold: number): Promise<void>;
  /**
   * Records a donation at this bank and adds it to stock. With a donor code the donor must be of that group and past the
   * 90-day rest period, and their rest period restarts; without one it is a walk-in donor.
   */
  bankRecordDonation(input: { donorCode: string; group: BloodGroup; units: number }): Promise<void>;
  bankDonations(): Promise<BankDonation[]>;
  bankCampaigns(): Promise<Campaign[]>;
  /** Notifies available, eligible donors of one group in the chosen sectors (none chosen means every sector). */
  bankCreateCampaign(input: { group: BloodGroup; sectors: string[]; message: string }): Promise<CampaignResult>;
  /** Other active banks, read only. */
  bankPartners(): Promise<BloodBank[]>;

  // Messaging, once a donor has accepted. Only the donor and the seeker on that offer can read or write.
  myConversations(): Promise<ConversationSummary[]>;
  listMessages(requestDonorId: string): Promise<ChatMessage[]>;
  sendMessage(requestDonorId: string, body: string): Promise<void>;

  // Your own data
  /** Everything held about the caller, as one document they can download. */
  exportMyData(): Promise<Record<string, unknown>>;
  /** Closes the caller's own donor or recipient account. Staff accounts are removed by an administrator. */
  closeMyAccount(): Promise<void>;

  // Notifications for any signed-in account
  myNotifications(): Promise<AppNotification[]>;
  /** Marks one notification read, or all of the caller's when no id is given. */
  markNotificationsRead(id?: string): Promise<void>;
}

/** A request that failed the checks. Field errors use the same keys as validateRequest. */
export class RequestRejectedError extends Error {
  constructor(readonly fields: Partial<Record<string, string>>) {
    super(Object.values(fields)[0] ?? 'The request was not accepted.');
    this.name = 'RequestRejectedError';
  }
}

export class DonorUnavailableError extends Error {
  constructor() {
    super('One of the selected donors was just committed to another request.');
    this.name = 'DonorUnavailableError';
  }
}

/** A request the verification rules refused. The flags say why, so the seeker can correct the details. */
export class RequestRefusedError extends Error {
  constructor(readonly flags: Flag[]) {
    super('BloodGrid could not verify this request.');
    this.name = 'RequestRefusedError';
  }
}
