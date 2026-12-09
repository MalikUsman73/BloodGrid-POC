import { BLOOD_GROUPS, type BloodGroup, type Urgency } from '../engine';
import { compareFields, mismatches, SCORED_FIELDS, sameName, type TypedFields } from '../fraud/compare';
import type { ExtractedFields } from '../fraud/extract';
import { findDoctor, findHospital } from './registry';

/**
 * Recipient verification. A request needs a patient record and the doctor's prescription before any
 * donor is contacted. Two kinds of check run on it:
 *
 * - validation errors block the request outright (a malformed PMDC number, a prescription for fewer
 *   units than requested, a blood group that disagrees with the patient record);
 * - flags are signs of misuse or fraud (a reused or near-identical document, a patient recorded with
 *   two blood groups, a burst of requests, a typed value the document contradicts). Each carries a
 *   weight and the weights add up to a risk score. A low score goes ahead, a middle score goes ahead
 *   marked unverified, a high score is held for a person to review, and a very high score or any
 *   serious flag is refused.
 *
 * The database runs the same rules on submission, so a modified browser cannot skip them.
 */

export const PMDC_PATTERN = /^\d{4,6}-[A-Z]$/;
export const MR_PATTERN = /^[A-Z0-9][A-Z0-9-]{3,19}$/;
/** A prescription older than this is refused. */
export const PRESCRIPTION_MAX_DAYS = 30;
/** A prescription older than this is accepted but flagged. */
export const PRESCRIPTION_FRESH_DAYS = 7;
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const ALLOWED_FILE_TYPES = ['application/pdf', 'image/jpeg', 'image/png'] as const;
/** Requests by one account in 24 hours before the account is flagged. */
export const BURST_LIMIT = 3;
/** This many earlier requests in 24 hours is no longer a nuisance but an attack: the request is held for review. */
export const BURST_REVIEW_LIMIT = 5;
/** One doctor's number used by this many other accounts within 24 hours is suspicious. */
export const DOCTOR_ACCOUNT_LIMIT = 8;
/**
 * A typed value the document contradicts. The blood group and the doctor's number are what a forger most
 * wants to change, so each alone holds the request for review; units and date go ahead as unverified.
 */
export const MISMATCH_WEIGHT: Record<string, number> = { bloodGroup: 60, pmdcNumber: 60, unitsPrescribed: 40, issuedOn: 30 };
/** A photo whose OCR was skipped could have been read, so skipping it costs more than a PDF, which is never read in the browser. */
export const OCR_SKIPPED_IMAGE_WEIGHT = 25;
export const MAX_UNITS = 4;
/** Donors who must report an account's requests for fraud or payment demands before the account is flagged. */
export const FRAUD_REPORT_LIMIT = 2;

export interface PatientInput {
  fullName: string;
  /** Hospital medical record number. */
  mrNumber: string;
  hospitalId: string;
  bloodGroup: BloodGroup | '';
  birthYear: number | null;
}

export interface DocumentInfo {
  name: string;
  type: string;
  size: number;
  /** SHA-256 of the file contents, hex. Identical files have identical hashes. */
  hash: string;
  /** Perceptual hash (16 hex digits) of an image file; null for a PDF or an image that could not be decoded. */
  pHash?: string | null;
}

/** What OCR read from the document, as sent with the request. Advisory: the client produced it. */
export interface DocumentReading {
  fields: ExtractedFields;
  /** Mean OCR word confidence, 0 to 100. */
  confidence: number;
  engine: string;
}

export interface PrescriptionInput {
  doctorName: string;
  pmdcNumber: string;
  hospitalId: string;
  /** yyyy-mm-dd */
  issuedOn: string;
  bloodGroup: BloodGroup | '';
  unitsPrescribed: number;
  diagnosis: string;
  document: DocumentInfo | null;
}

export interface RequestInput {
  patient: PatientInput;
  prescription: PrescriptionInput;
  units: number;
  urgency: Urgency;
  /** OCR result for the attached file, when it could be read. */
  reading?: DocumentReading | null;
}

/** What the system already knows that bears on this request. */
export interface RequestHistory {
  /**
   * Other requests that used a document with the same hash, from another account or for another
   * patient. The same account reusing a document for the same patient (a follow-up) does not count.
   */
  documentUses: number;
  /**
   * Other requests whose file looks the same as this one (perceptual hash a few bits apart) but is
   * not byte-identical: a photo, screenshot or re-save of the same page. Counted like documentUses.
   */
  nearDuplicateUses?: number;
  /**
   * Like nearDuplicateUses, but the earlier request has different details (doctor, date, group or units): a shared form
   * layout rather than the same prescription. It is noted, not refused.
   */
  nearTemplateUses?: number;
  /** Blood groups recorded earlier for the same medical record number at the same hospital, by anyone. */
  patientGroups: BloodGroup[];
  /** Requests this account raised in the last 24 hours. */
  requestsLast24h: number;
  /** Other accounts that used this PMDC number on a request in the last 24 hours. */
  doctorAccountsLast24h?: number;
  /** Open requests for the same patient. */
  openForPatient: number;
  /** The account was flagged after fraud reports from several donors. */
  accountFlagged: boolean;
}

export const NO_HISTORY: RequestHistory = {
  documentUses: 0, patientGroups: [], requestsLast24h: 0, openForPatient: 0, accountFlagged: false,
};

export type FieldKey =
  | 'patientName' | 'mrNumber' | 'hospitalId' | 'patientGroup' | 'birthYear'
  | 'doctorName' | 'pmdcNumber' | 'issuedOn' | 'prescriptionGroup' | 'unitsPrescribed' | 'units' | 'document' | 'duplicate';

export type RequestErrors = Partial<Record<FieldKey, string>>;

export type FlagCode =
  | 'document-reused'
  | 'document-lookalike'
  | 'ocr-mismatch'
  | 'ocr-unread'
  | 'ocr-skipped'
  | 'doctor-name-mismatch'
  | 'hash-unconfirmed'
  | 'patient-group-conflict'
  | 'account-flagged'
  | 'request-burst'
  | 'doctor-burst'
  | 'stale-prescription'
  | 'unregistered-doctor'
  | 'doctor-elsewhere'
  | 'hospital-mismatch'
  | 'many-units';

export type Severity = 'high' | 'medium' | 'low';

export interface Flag {
  code: FlagCode;
  severity: Severity;
  message: string;
  /** Contribution to the risk score. Flags saved before scoring existed have none; see weightOf. */
  weight?: number;
}

/** Verified and Unverified go to donors at once; Review waits for a person; Rejected is refused. */
export type Decision = 'Verified' | 'Unverified' | 'Review' | 'Rejected';

/** Weight of each signal in the risk score. A code not listed uses its severity: high 100, medium 25, low 10. */
export const FLAG_WEIGHT: Partial<Record<FlagCode, number>> = {
  'document-reused': 100,
  'document-lookalike': 100,
  'patient-group-conflict': 100,
  'account-flagged': 100,
  'ocr-mismatch': 40,
  'doctor-name-mismatch': 30,
  'unregistered-doctor': 30,
  'hospital-mismatch': 25,
  'request-burst': 25,
  'doctor-burst': 30,
  'hash-unconfirmed': 25,
  'ocr-unread': 25,
  'stale-prescription': 15,
  'ocr-skipped': 5,
  'many-units': 10,
  'doctor-elsewhere': 10,
};
const SEVERITY_WEIGHT: Record<Severity, number> = { high: 100, medium: 25, low: 10 };
export const weightOf = (f: Flag): number => f.weight ?? FLAG_WEIGHT[f.code] ?? SEVERITY_WEIGHT[f.severity];

/**
 * A rejection the seeker may appeal: the only serious flag is a look-alike file, which a picture hash can raise
 * for an honest photo of a page already on record. Any other serious flag is refused outright.
 */
export function isAppealable(flags: Flag[]): boolean {
  const high = flags.filter((f) => f.severity === 'high');
  return high.length > 0 && high.every((f) => f.code === 'document-lookalike');
}

/** Score at which a request is shown as unverified, held for review, and refused. */
export const UNVERIFIED_FROM = 25;
export const REVIEW_FROM = 60;
export const REJECT_FROM = 100;
/** OCR confidence below this means the read is too poor to judge the fields; the seeker is asked, not blamed. */
export const OCR_MIN_CONFIDENCE = 45;

export const riskScore = (flags: readonly Flag[]): number => flags.reduce((n, f) => n + weightOf(f), 0);

const DAY_MS = 86_400_000;
const today = (now: Date) => Date.parse(now.toISOString().slice(0, 10) + 'T00:00:00Z');
const ageDays = (iso: string, now: Date) => Math.floor((today(now) - Date.parse(`${iso}T00:00:00Z`)) / DAY_MS);
const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));

export function validatePatient(p: PatientInput, now = new Date()): RequestErrors {
  const e: RequestErrors = {};
  const name = p.fullName.trim();
  if (name.length < 2) e.patientName = 'Enter the patient’s full name.';
  else if (name.length > 80) e.patientName = 'Use 80 characters or fewer.';
  if (!MR_PATTERN.test(p.mrNumber.trim().toUpperCase())) e.mrNumber = 'Enter the hospital record number, 4 to 20 letters, digits or dashes.';
  if (!findHospital(p.hospitalId)) e.hospitalId = 'Choose the hospital treating the patient.';
  if (!(BLOOD_GROUPS as readonly string[]).includes(p.bloodGroup)) e.patientGroup = 'Choose the patient’s blood group.';
  const year = now.getUTCFullYear();
  if (p.birthYear === null || !Number.isInteger(p.birthYear) || p.birthYear < year - 120 || p.birthYear > year) {
    e.birthYear = 'Enter a valid year of birth.';
  }
  return e;
}

export function validateRequest(input: RequestInput, history: RequestHistory = NO_HISTORY, now = new Date()): RequestErrors {
  const { patient: p, prescription: rx } = input;
  const e: RequestErrors = validatePatient(p, now);

  if (rx.doctorName.trim().length < 3) e.doctorName = 'Enter the prescribing doctor’s name.';
  if (!PMDC_PATTERN.test(rx.pmdcNumber.trim().toUpperCase())) e.pmdcNumber = 'Enter the PMDC registration number, like 12345-P.';
  if (!isDate(rx.issuedOn)) e.issuedOn = 'Enter the date on the prescription.';
  else if (ageDays(rx.issuedOn, now) < 0) e.issuedOn = 'The prescription date cannot be in the future.';
  else if (ageDays(rx.issuedOn, now) > PRESCRIPTION_MAX_DAYS) e.issuedOn = `The prescription is older than ${PRESCRIPTION_MAX_DAYS} days. Ask the doctor for a current one.`;
  if (!(BLOOD_GROUPS as readonly string[]).includes(rx.bloodGroup)) e.prescriptionGroup = 'Choose the blood group written on the prescription.';
  else if (p.bloodGroup && rx.bloodGroup !== p.bloodGroup) {
    e.prescriptionGroup = `The prescription says ${rx.bloodGroup} but the patient record says ${p.bloodGroup}. Check both before continuing.`;
  }
  if (!Number.isInteger(rx.unitsPrescribed) || rx.unitsPrescribed < 1 || rx.unitsPrescribed > 10) {
    e.unitsPrescribed = 'Enter the units prescribed, 1 to 10.';
  }
  if (!Number.isInteger(input.units) || input.units < 1 || input.units > MAX_UNITS) e.units = `Request 1 to ${MAX_UNITS} units.`;
  else if (Number.isInteger(rx.unitsPrescribed) && input.units > rx.unitsPrescribed) {
    e.units = `The prescription allows ${rx.unitsPrescribed} ${rx.unitsPrescribed === 1 ? 'unit' : 'units'}. You cannot request more.`;
  }

  const doc = rx.document;
  if (!doc) e.document = 'Attach the doctor’s prescription or requisition form.';
  else if (!(ALLOWED_FILE_TYPES as readonly string[]).includes(doc.type)) e.document = 'Attach a PDF, JPG or PNG file.';
  else if (doc.size <= 0) e.document = 'The file is empty.';
  else if (doc.size > MAX_FILE_BYTES) e.document = 'The file is larger than 5 MB.';
  else if (!/^[0-9a-f]{64}$/.test(doc.hash)) e.document = 'The file could not be read. Attach it again.';

  if (history.openForPatient > 0) {
    e.duplicate = 'This patient already has an open request. Follow that one, or cancel it before raising another.';
  }
  return e;
}

const flag = (code: FlagCode, severity: Severity, message: string, weight?: number): Flag => ({
  code, severity, message, weight: weight ?? FLAG_WEIGHT[code] ?? SEVERITY_WEIGHT[severity],
});

/** Signs of misuse. They feed decide(). */
export function detectFlags(input: RequestInput, history: RequestHistory = NO_HISTORY, now = new Date()): Flag[] {
  const flags: Flag[] = [];
  const { patient: p, prescription: rx } = input;
  if (history.documentUses > 0) {
    flags.push(flag('document-reused', 'high',
      `The same prescription file was already used on ${history.documentUses} other ${history.documentUses === 1 ? 'request' : 'requests'}.`));
  }
  if ((history.nearDuplicateUses ?? 0) > 0) {
    flags.push(flag('document-lookalike', 'high',
      'This prescription looks like one already used on another request, though the file is not identical.'));
  } else if ((history.nearTemplateUses ?? 0) > 0) {
    flags.push(flag('document-lookalike', 'medium',
      'This prescription uses the same form layout as one on another request, but the details differ.', 30));
  }
  if (history.patientGroups.some((g) => g !== p.bloodGroup)) {
    // Deliberately says nothing about which group is on record, so it cannot be used to read another account's data.
    flags.push(flag('patient-group-conflict', 'high', 'This hospital record number conflicts with a record already on file.'));
  }
  if (history.accountFlagged) {
    flags.push(flag('account-flagged', 'high', 'This account was flagged after a review of earlier requests.'));
  }
  if (history.requestsLast24h >= BURST_LIMIT) {
    flags.push(flag('request-burst', 'medium', `This account raised ${history.requestsLast24h} requests in the last 24 hours.`,
      history.requestsLast24h >= BURST_REVIEW_LIMIT ? REVIEW_FROM : undefined));
  }
  if ((history.doctorAccountsLast24h ?? 0) >= DOCTOR_ACCOUNT_LIMIT) {
    flags.push(flag('doctor-burst', 'medium', `PMDC number ${rx.pmdcNumber.trim().toUpperCase()} was used by ${history.doctorAccountsLast24h} other accounts in the last 24 hours.`));
  }
  if (isDate(rx.issuedOn) && ageDays(rx.issuedOn, now) > PRESCRIPTION_FRESH_DAYS) {
    flags.push(flag('stale-prescription', 'medium', `The prescription is ${ageDays(rx.issuedOn, now)} days old.`));
  }
  const doctor = findDoctor(rx.pmdcNumber);
  if (!doctor) {
    flags.push(flag('unregistered-doctor', 'medium', `PMDC number ${rx.pmdcNumber.trim().toUpperCase()} is not in the doctor registry.`));
  } else {
    if (!sameName(doctor.name, rx.doctorName)) {
      flags.push(flag('doctor-name-mismatch', 'medium', `PMDC number ${doctor.pmdc} is registered to a different doctor than the name entered.`));
    }
    if (doctor.hospitalId !== rx.hospitalId) {
      flags.push(flag('doctor-elsewhere', 'low', `${doctor.name} is registered at another hospital.`));
    }
  }
  if (rx.hospitalId !== p.hospitalId) {
    flags.push(flag('hospital-mismatch', 'medium', 'The prescription is from a different hospital than the patient record.'));
  }
  if (input.units >= 3 && input.urgency === 'Routine') {
    flags.push(flag('many-units', 'low', `${input.units} units for a routine request is unusual.`));
  }

  const reading = input.reading;
  if (!reading) {
    const isPhoto = rx.document?.type === 'image/png' || rx.document?.type === 'image/jpeg';
    flags.push(flag('ocr-skipped', 'low', 'The document could not be read automatically, so its contents were not cross-checked.',
      isPhoto ? OCR_SKIPPED_IMAGE_WEIGHT : undefined));
  } else {
    const typed: TypedFields = {
      patientName: p.fullName, mrNumber: p.mrNumber, doctorName: rx.doctorName, pmdcNumber: rx.pmdcNumber,
      hospitalId: rx.hospitalId, issuedOn: rx.issuedOn, bloodGroup: rx.bloodGroup, unitsPrescribed: rx.unitsPrescribed,
    };
    const rows = compareFields(typed, reading.fields);
    const scored = rows.filter((r) => SCORED_FIELDS.includes(r.field));
    const unread = scored.filter((r) => r.status === 'unread');
    if (reading.confidence < OCR_MIN_CONFIDENCE || unread.length >= 3) {
      // A poor read is never evidence of fraud: it asks for a clearer file and nothing more.
      flags.push(flag('ocr-unread', 'medium', 'The document was too unclear to check against the details entered. A clearer photo would help.'));
    } else {
      for (const m of mismatches(scored)) {
        flags.push(flag('ocr-mismatch', 'medium', `${m.label}: you entered ${m.typed}, the document appears to say ${m.read}.`, MISMATCH_WEIGHT[m.field]));
      }
    }
  }
  return flags;
}

/**
 * What happens to the request, by score; a person only sees it when it lands in Review.
 * - Rejected: any serious flag (a reused or look-alike document, a conflicting patient record, a flagged
 *   account), or a score of 100 or more. The seeker can correct the details and submit again.
 * - Review: 60 to 99. Held, donors not yet contacted, until a reviewer clears or refuses it.
 * - Unverified: 25 to 59. Donors are contacted at once and told BloodGrid could not verify every
 *   detail, so a legitimate request with one odd detail is never held up.
 * - Verified: under 25.
 * Urgency does not change the decision: an emergency is helped by showing nearby blood banks, not by
 * lowering the bar for fraud.
 */
export function decide(flags: readonly Flag[]): Decision {
  if (flags.some((f) => f.severity === 'high')) return 'Rejected';
  const score = riskScore(flags);
  if (score >= REJECT_FROM) return 'Rejected';
  if (score >= REVIEW_FROM) return 'Review';
  return score >= UNVERIFIED_FROM ? 'Unverified' : 'Verified';
}

/** SHA-256 of a file, hex, for duplicate-document detection. */
export async function hashFile(file: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
