import type { BloodGroup } from '../engine';
import type { ExtractedFields, ExtractedKey } from './extract';

/** What the seeker typed, in the same shape as what the document says. */
export interface TypedFields {
  patientName: string;
  mrNumber: string;
  doctorName: string;
  pmdcNumber: string;
  hospitalId: string;
  issuedOn: string;
  bloodGroup: BloodGroup | '';
  unitsPrescribed: number;
}

export type FieldStatus = 'match' | 'mismatch' | 'unread';

export interface FieldComparison {
  field: ExtractedKey;
  label: string;
  typed: string;
  read: string | null;
  status: FieldStatus;
}

export const FIELD_LABEL: Record<ExtractedKey, string> = {
  patientName: 'Patient name',
  mrNumber: 'Record number',
  doctorName: 'Doctor',
  pmdcNumber: 'PMDC number',
  hospitalId: 'Hospital',
  issuedOn: 'Date',
  bloodGroup: 'Blood group',
  unitsPrescribed: 'Units',
};

/** Fields whose disagreement counts against the request. The rest are shown but never penalised. */
export const SCORED_FIELDS: ExtractedKey[] = ['bloodGroup', 'unitsPrescribed', 'pmdcNumber', 'issuedOn'];

const norm = (s: string) =>
  s.toLowerCase().replace(/\b(dr|mr|mrs|ms|prof)\b\.?/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();

function levenshtein(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}

/** Names match when they are close enough to forgive an OCR slip, or when one holds the other's words. */
export function sameName(a: string, b: string): boolean {
  const x = norm(a);
  const y = norm(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const longest = Math.max(x.length, y.length);
  if (1 - levenshtein(x, y) / longest >= 0.8) return true;
  const xs = x.split(' ');
  const ys = y.split(' ');
  const [few, many] = xs.length <= ys.length ? [xs, ys] : [ys, xs];
  return few.length >= 2 && few.every((w) => many.some((m) => m === w || (w.length > 3 && 1 - levenshtein(w, m) / Math.max(w.length, m.length) >= 0.8)));
}

const idLike = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * Compares typed fields with what OCR read. A field the document did not yield is "unread". It is
 * never a mismatch, because blurry photos and handwriting make some fields unreadable.
 */
export function compareFields(typed: TypedFields, read: ExtractedFields, hospitalLabel: (id: string) => string = (id) => id): FieldComparison[] {
  const rows: FieldComparison[] = [];
  const add = (field: ExtractedKey, typedText: string, readText: string | null, same: boolean) => {
    rows.push({
      field, label: FIELD_LABEL[field], typed: typedText, read: readText,
      status: readText === null ? 'unread' : same ? 'match' : 'mismatch',
    });
  };
  add('patientName', typed.patientName, read.patientName ?? null, read.patientName !== undefined && sameName(typed.patientName, read.patientName));
  add('mrNumber', typed.mrNumber, read.mrNumber ?? null, read.mrNumber !== undefined && idLike(typed.mrNumber) === idLike(read.mrNumber));
  add('doctorName', typed.doctorName, read.doctorName ?? null, read.doctorName !== undefined && sameName(typed.doctorName, read.doctorName));
  add('pmdcNumber', typed.pmdcNumber.toUpperCase(), read.pmdcNumber ?? null, read.pmdcNumber !== undefined && idLike(typed.pmdcNumber) === idLike(read.pmdcNumber));
  add('hospitalId', hospitalLabel(typed.hospitalId), read.hospitalId !== undefined ? hospitalLabel(read.hospitalId) : null, read.hospitalId !== undefined && read.hospitalId === typed.hospitalId);
  add('issuedOn', typed.issuedOn, read.issuedOn ?? null, read.issuedOn !== undefined && read.issuedOn === typed.issuedOn);
  add('bloodGroup', typed.bloodGroup, read.bloodGroup ?? null, read.bloodGroup !== undefined && read.bloodGroup === typed.bloodGroup);
  add('unitsPrescribed', String(typed.unitsPrescribed), read.unitsPrescribed !== undefined ? String(read.unitsPrescribed) : null, read.unitsPrescribed === typed.unitsPrescribed);
  return rows;
}

export const mismatches = (rows: readonly FieldComparison[]) => rows.filter((r) => r.status === 'mismatch');
